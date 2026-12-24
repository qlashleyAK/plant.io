import { Router, Request, Response } from 'express';
import { getDb } from '../database';
import { getS3Object } from '../s3';
import { performAiReview } from '../ai-review';
import { Readable } from 'stream';
import { v4 as uuid } from 'uuid';

const router = Router();

const OLLAMA_HOST = process.env.OLLAMA_HOST || '';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'llava';
const OLLAMA_TEXT_MODEL = process.env.OLLAMA_TEXT_MODEL || 'gpt-oss:20b-heretic-ara-v3';

async function streamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function nowSqlite(): string {
  return new Date().toISOString().replace('T', ' ').replace('Z', '').replace(/\.\d+$/, '');
}

function ensureConversation(db: ReturnType<typeof getDb>, conversationId: string | undefined, opts: { grow_id?: string; media_id?: string; title?: string; model?: string }): string {
  if (conversationId) {
    const existing = db.prepare('SELECT id FROM ai_conversations WHERE id = ?').get(conversationId) as any;
    if (existing) return conversationId;
  }
  const id = uuid();
  const now = nowSqlite();
  db.prepare(`
    INSERT INTO ai_conversations (id, grow_id, media_id, title, model, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, opts.grow_id || null, opts.media_id || null, opts.title || 'New conversation', opts.model || null, now, now);
  return id;
}

function saveMessage(db: ReturnType<typeof getDb>, conversationId: string, role: 'user' | 'assistant', content: string, model?: string, duration_ms?: number, context?: any): void {
  db.prepare(`
    INSERT INTO ai_messages (id, conversation_id, role, content, model, duration_ms, context, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(uuid(), conversationId, role, content, model || null, duration_ms || null, context ? JSON.stringify(context) : null, nowSqlite());
  db.prepare('UPDATE ai_conversations SET updated_at = ? WHERE id = ?').run(nowSqlite(), conversationId);
}

/* ---------- Status ---------- */

router.get('/status', async (_req: Request, res: Response) => {
  if (!OLLAMA_HOST) {
    res.json({ configured: false, message: 'OLLAMA_HOST not set' });
    return;
  }

  try {
    const resp = await fetch(`${OLLAMA_HOST}/api/tags`, { signal: AbortSignal.timeout(5000) });
    if (!resp.ok) {
      res.json({ configured: true, connected: false, host: OLLAMA_HOST, error: `HTTP ${resp.status}` });
      return;
    }
    const data = await resp.json() as { models?: Array<{ name: string; size: number; modified_at: string }> };
    const models = (data.models || []).map((m) => ({
      name: m.name,
      size_gb: +(m.size / 1e9).toFixed(1),
      modified: m.modified_at,
    }));
    res.json({ configured: true, connected: true, host: OLLAMA_HOST, default_model: OLLAMA_MODEL, text_model: OLLAMA_TEXT_MODEL, models });
  } catch (err: any) {
    res.json({ configured: true, connected: false, host: OLLAMA_HOST, error: err.message });
  }
});

/* ---------- Conversations CRUD ---------- */

router.get('/conversations', (req: Request, res: Response) => {
  const db = getDb();
  const { grow_id, media_id } = req.query;
  let sql = `
    SELECT c.*, (SELECT COUNT(*) FROM ai_messages WHERE conversation_id = c.id) as message_count
    FROM ai_conversations c WHERE 1=1
  `;
  const params: any[] = [];
  if (grow_id) { sql += ' AND c.grow_id = ?'; params.push(grow_id); }
  if (media_id) { sql += ' AND c.media_id = ?'; params.push(media_id); }
  sql += ' ORDER BY c.updated_at DESC LIMIT 100';
  res.json(db.prepare(sql).all(...params));
});

router.get('/conversations/:id', (req: Request, res: Response) => {
  const db = getDb();
  const conv = db.prepare('SELECT * FROM ai_conversations WHERE id = ?').get(req.params.id) as any;
  if (!conv) { res.status(404).json({ error: 'Conversation not found' }); return; }
  const messages = db.prepare('SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY created_at ASC').all(req.params.id);
  res.json({ ...conv, messages });
});

router.delete('/conversations/:id', (req: Request, res: Response) => {
  const db = getDb();
  db.prepare('DELETE FROM ai_conversations WHERE id = ?').run(req.params.id);
  res.status(204).send();
});

/* ---------- Image Analysis ---------- */

router.post('/analyze', async (req: Request, res: Response) => {
  if (!OLLAMA_HOST) {
    res.status(400).json({ error: 'OLLAMA_HOST not configured' });
    return;
  }

  const { mediaId, prompt, model, conversation_id } = req.body;
  if (!mediaId || !prompt) {
    res.status(400).json({ error: 'mediaId and prompt are required' });
    return;
  }

  const db = getDb();
  const media = db.prepare('SELECT * FROM media WHERE id = ?').get(mediaId) as any;
  if (!media) { res.status(404).json({ error: 'Media not found' }); return; }
  if (!media.mime_type?.startsWith('image/')) {
    res.status(400).json({ error: 'Only image analysis is supported' });
    return;
  }

  const useModel = model || OLLAMA_MODEL;
  const convId = ensureConversation(db, conversation_id, {
    media_id: mediaId,
    title: prompt.slice(0, 80),
    model: useModel,
  });

  saveMessage(db, convId, 'user', prompt);

  try {
    const s3Resp = await getS3Object(media.s3_key);
    const imageBuffer = await streamToBuffer(s3Resp.Body as Readable);
    const base64Image = imageBuffer.toString('base64');

    const start = Date.now();
    const ollamaResp = await fetch(`${OLLAMA_HOST}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: useModel, prompt, images: [base64Image], stream: false }),
    });

    if (!ollamaResp.ok) {
      const errText = await ollamaResp.text();
      saveMessage(db, convId, 'assistant', `Error: Ollama ${ollamaResp.status}`, useModel);
      res.status(502).json({ error: `Ollama error: ${ollamaResp.status}`, detail: errText, conversation_id: convId });
      return;
    }

    const result = await ollamaResp.json() as { response: string; total_duration?: number };
    const duration_ms = Date.now() - start;

    saveMessage(db, convId, 'assistant', result.response, useModel, duration_ms);

    res.json({
      response: result.response,
      model: useModel,
      duration_ms,
      ollama_duration_ns: result.total_duration,
      conversation_id: convId,
    });
  } catch (err: any) {
    console.error('[AI] Analysis error:', err);
    saveMessage(db, convId, 'assistant', `Error: ${err.message}`, useModel);
    res.status(502).json({ error: `Failed to reach Ollama: ${err.message}`, conversation_id: convId });
  }
});

/* ---------- Notebook Chat ---------- */

router.post('/notebook', async (req: Request, res: Response) => {
  if (!OLLAMA_HOST) {
    res.status(400).json({ error: 'OLLAMA_HOST not configured' });
    return;
  }

  const { growId, prompt, model, mode, conversation_id } = req.body;
  if (!growId || !prompt) {
    res.status(400).json({ error: 'growId and prompt are required' });
    return;
  }

  const db = getDb();
  const grow = db.prepare('SELECT * FROM grows WHERE id = ?').get(growId) as any;
  if (!grow) { res.status(404).json({ error: 'Grow not found' }); return; }

  const useModel = model || OLLAMA_TEXT_MODEL;
  const convId = ensureConversation(db, conversation_id, {
    grow_id: growId,
    title: prompt.slice(0, 80),
    model: useModel,
  });

  saveMessage(db, convId, 'user', prompt);

  const phases = db.prepare('SELECT * FROM protocol_phases WHERE grow_id = ? ORDER BY order_index').all(growId) as any[];
  const timepoints = db.prepare('SELECT * FROM timepoints WHERE grow_id = ? ORDER BY scheduled_at DESC LIMIT 50').all(growId) as any[];

  const completedTps = timepoints.filter((t: any) => t.status === 'completed');
  const tpIds = completedTps.map((t: any) => t.id);
  let tpData: any[] = [];
  if (tpIds.length > 0) {
    const placeholders = tpIds.map(() => '?').join(',');
    tpData = db.prepare(`SELECT * FROM timepoint_data WHERE timepoint_id IN (${placeholders}) ORDER BY created_at DESC LIMIT 200`).all(...tpIds);
  }

  const sensors = db.prepare('SELECT id, name, unit, type FROM sensors').all() as any[];
  const sensorIds = sensors.map((s: any) => s.id);
  let recentTelemetry: any[] = [];
  if (sensorIds.length > 0) {
    const placeholders = sensorIds.map(() => '?').join(',');
    recentTelemetry = db.prepare(`
      SELECT sensor_id, AVG(value) as avg_val, MIN(value) as min_val, MAX(value) as max_val,
        COUNT(*) as readings
      FROM telemetry
      WHERE sensor_id IN (${placeholders})
        AND timestamp >= datetime('now', '-24 hours')
      GROUP BY sensor_id
    `).all(...sensorIds);
  }

  const daysSinceStart = Math.floor((Date.now() - new Date(grow.start_date).getTime()) / 86400000);
  const currentPhase = phases.find((p: any) =>
    daysSinceStart >= p.start_day && (!p.end_day || daysSinceStart <= p.end_day)
  );

  const sensorMap = new Map(sensors.map((s: any) => [s.id, s]));
  const telemetrySummary = recentTelemetry.map((t: any) => {
    const s = sensorMap.get(t.sensor_id);
    return s ? `${s.name}: avg=${t.avg_val?.toFixed(2)} ${s.unit}, range [${t.min_val?.toFixed(2)}\u2013${t.max_val?.toFixed(2)}], ${t.readings} readings (24h)` : null;
  }).filter(Boolean).join('\n');

  const tpSummary = completedTps.slice(0, 20).map((tp: any) => {
    const data = tpData.filter((d: any) => d.timepoint_id === tp.id);
    const dataStr = data.map((d: any) => `${d.field_name}=${d.value_number ?? d.value_text}${d.unit ? ' ' + d.unit : ''}`).join(', ');
    return `[${tp.scheduled_at}] ${tp.title} (${tp.status})${dataStr ? ': ' + dataStr : ''}`;
  }).join('\n');

  const pendingTps = timepoints.filter((t: any) => t.status === 'pending' || t.status === 'overdue');
  const pendingSummary = pendingTps.slice(0, 10).map((tp: any) =>
    `[${tp.scheduled_at}] ${tp.title} (${tp.status})`
  ).join('\n');

  const systemContext = `You are an expert plant scientist and lab notebook assistant for an aeroponic growing system called "plant.io".

GROW: "${grow.name}"
${grow.strain ? `Strain: ${grow.strain}` : ''}
Medium: ${grow.grow_medium}
Started: ${grow.start_date} (Day ${daysSinceStart})
Status: ${grow.status}
${grow.description ? `Description: ${grow.description}` : ''}

PROTOCOL PHASES (${phases.length}):
${phases.map((p: any, i: number) => `${i + 1}. ${p.name} (Day ${p.start_day}${p.end_day ? '\u2013' + p.end_day : '+'}): ${p.description || 'no description'}`).join('\n')}
${currentPhase ? `\nCURRENT PHASE: ${currentPhase.name} (Day ${currentPhase.start_day}${currentPhase.end_day ? '\u2013' + currentPhase.end_day : '+'})` : ''}

SENSOR READINGS (last 24h):
${telemetrySummary || 'No recent telemetry data'}

RECENT COMPLETED TIMEPOINTS:
${tpSummary || 'No completed timepoints yet'}

PENDING/OVERDUE TIMEPOINTS:
${pendingSummary || 'None'}
`;

  const modeInstructions: Record<string, string> = {
    analyze: 'Analyze the current state of this grow based on the data provided. Identify trends, concerns, and recommendations.',
    generate: 'Generate helpful content for the lab notebook. This could be protocol suggestions, observation templates, or analysis notes.',
    chat: 'Answer the user\'s question about this grow using the context provided. Be specific and reference actual data when possible.',
  };

  const fullPrompt = `${systemContext}\n\n${modeInstructions[mode] || modeInstructions.chat}\n\nUser: ${prompt}`;

  try {
    const start = Date.now();
    const ollamaResp = await fetch(`${OLLAMA_HOST}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: useModel, prompt: fullPrompt, stream: false }),
    });

    if (!ollamaResp.ok) {
      const errText = await ollamaResp.text();
      saveMessage(db, convId, 'assistant', `Error: Ollama ${ollamaResp.status}`, useModel);
      res.status(502).json({ error: `Ollama error: ${ollamaResp.status}`, detail: errText, conversation_id: convId });
      return;
    }

    const result = await ollamaResp.json() as { response: string; total_duration?: number };
    const duration_ms = Date.now() - start;
    const context = {
      day: daysSinceStart,
      phase: currentPhase?.name || null,
      sensor_count: sensors.length,
      completed_timepoints: completedTps.length,
      pending_timepoints: pendingTps.length,
    };

    saveMessage(db, convId, 'assistant', result.response, useModel, duration_ms, context);

    res.json({
      response: result.response,
      model: useModel,
      duration_ms,
      context,
      conversation_id: convId,
    });
  } catch (err: any) {
    console.error('[AI] Notebook error:', err);
    saveMessage(db, convId, 'assistant', `Error: ${err.message}`, useModel);
    res.status(502).json({ error: `Failed to reach Ollama: ${err.message}`, conversation_id: convId });
  }
});

/* ---------- AI Review (manual trigger) ---------- */

router.post('/review/:timepointId', async (req: Request, res: Response) => {
  const result = await performAiReview(req.params.timepointId as string);
  if (result.success) {
    res.json({ ok: true, message: result.error || 'AI review completed' });
  } else {
    res.status(result.error?.includes('not found') ? 404 : 502).json({ error: result.error });
  }
});

/* ---------- Multi-turn chat with attachments + proposals ---------- */

interface GrowContextBundle {
  grow: any;
  day: number;
  phase: any | null;
  sensors: any[];
  automations: any[];
  schedules: any[];
  completedCount: number;
  pendingCount: number;
  systemText: string;
}

function buildGrowContext(db: ReturnType<typeof getDb>, growId: string): GrowContextBundle | null {
  const grow = db.prepare('SELECT * FROM grows WHERE id = ?').get(growId) as any;
  if (!grow) return null;

  const phases = db.prepare('SELECT * FROM protocol_phases WHERE grow_id = ? ORDER BY order_index').all(growId) as any[];
  const timepoints = db.prepare('SELECT * FROM timepoints WHERE grow_id = ? ORDER BY scheduled_at DESC LIMIT 50').all(growId) as any[];

  const completedTps = timepoints.filter((t: any) => t.status === 'completed');
  const pendingTps = timepoints.filter((t: any) => t.status === 'pending' || t.status === 'overdue');

  const tpIds = completedTps.map((t: any) => t.id);
  let tpData: any[] = [];
  if (tpIds.length > 0) {
    const placeholders = tpIds.map(() => '?').join(',');
    tpData = db.prepare(`SELECT * FROM timepoint_data WHERE timepoint_id IN (${placeholders}) ORDER BY created_at DESC LIMIT 200`).all(...tpIds);
  }

  const sensors = db.prepare('SELECT id, name, unit, type FROM sensors').all() as any[];
  const sensorIds = sensors.map((s: any) => s.id);
  let recentTelemetry: any[] = [];
  if (sensorIds.length > 0) {
    const placeholders = sensorIds.map(() => '?').join(',');
    recentTelemetry = db.prepare(`
      SELECT sensor_id, AVG(value) as avg_val, MIN(value) as min_val, MAX(value) as max_val, COUNT(*) as readings
      FROM telemetry
      WHERE sensor_id IN (${placeholders}) AND timestamp >= datetime('now', '-24 hours')
      GROUP BY sensor_id
    `).all(...sensorIds);
  }

  const automations = db.prepare(`
    SELECT a.id, a.name, a.enabled, a.sensor_id, a.operator, a.threshold, a.sustained_seconds, a.cooldown_seconds, s.name as sensor_name, s.unit as sensor_unit
    FROM automations a LEFT JOIN sensors s ON a.sensor_id = s.id
    ORDER BY a.name
  `).all() as any[];

  const schedules = db.prepare(`
    SELECT sc.id, sc.name, sc.enabled, sc.mode, sc.interval_seconds, sc.on_seconds, sc.grow_id, sc.actuator_id, s.name as actuator_name
    FROM actuator_schedules sc LEFT JOIN sensors s ON sc.actuator_id = s.id
    WHERE sc.grow_id IS NULL OR sc.grow_id = ?
    ORDER BY sc.name
  `).all(growId) as any[];

  const daysSinceStart = Math.floor((Date.now() - new Date(grow.start_date).getTime()) / 86400000);
  const currentPhase = phases.find((p: any) => daysSinceStart >= p.start_day && (!p.end_day || daysSinceStart <= p.end_day)) || null;

  const sensorMap = new Map(sensors.map((s: any) => [s.id, s]));
  const telemetryLines = recentTelemetry.map((t: any) => {
    const s = sensorMap.get(t.sensor_id);
    return s ? `  - ${s.name}: avg=${t.avg_val?.toFixed(2)}${s.unit ? ' ' + s.unit : ''}, range [${t.min_val?.toFixed(2)}-${t.max_val?.toFixed(2)}], ${t.readings} readings` : null;
  }).filter(Boolean).join('\n');

  const tpLines = completedTps.slice(0, 15).map((tp: any) => {
    const data = tpData.filter((d: any) => d.timepoint_id === tp.id);
    const dataStr = data.map((d: any) => `${d.field_name}=${d.value_number ?? d.value_text}${d.unit ? ' ' + d.unit : ''}`).join(', ');
    return `  - [${tp.scheduled_at}] ${tp.title}${dataStr ? ': ' + dataStr : ''}`;
  }).join('\n');

  const pendingLines = pendingTps.slice(0, 8).map((tp: any) => `  - [${tp.scheduled_at}] ${tp.title} (${tp.status})`).join('\n');

  const automationLines = automations.map((a: any) =>
    `  - id=${a.id} name="${a.name}" ${a.enabled ? 'enabled' : 'disabled'} | ${a.sensor_name || a.sensor_id} ${a.operator} ${a.threshold}${a.sensor_unit || ''} (sustained ${a.sustained_seconds}s, cooldown ${a.cooldown_seconds}s)`
  ).join('\n') || '  (none)';

  const scheduleLines = schedules.map((sc: any) =>
    `  - id=${sc.id} name="${sc.name}" ${sc.enabled ? 'enabled' : 'disabled'} | ${sc.actuator_name || sc.actuator_id} ${sc.mode} on=${sc.on_seconds}s / interval=${sc.interval_seconds}s`
  ).join('\n') || '  (none)';

  const systemText = `CONTEXT: plant.io aeroponic grow "${grow.name}"
${grow.strain ? `Strain: ${grow.strain}` : ''}
Medium: ${grow.grow_medium || 'unknown'}
Started: ${grow.start_date} (Day ${daysSinceStart}, status=${grow.status})

PROTOCOL PHASES (${phases.length}):
${phases.map((p: any, i: number) => `  ${i + 1}. ${p.name} (Day ${p.start_day}${p.end_day ? '-' + p.end_day : '+'})${p.description ? ': ' + p.description : ''}`).join('\n')}
${currentPhase ? `\nCURRENT PHASE: ${currentPhase.name}` : ''}

SENSOR READINGS (last 24h):
${telemetryLines || '  (no recent telemetry)'}

RECENT COMPLETED TIMEPOINTS:
${tpLines || '  (none yet)'}

PENDING/OVERDUE TIMEPOINTS:
${pendingLines || '  (none)'}

AUTOMATIONS (IDs you may reference in proposals):
${automationLines}

ACTUATOR SCHEDULES (IDs you may reference in proposals):
${scheduleLines}`;

  return {
    grow,
    day: daysSinceStart,
    phase: currentPhase,
    sensors,
    automations,
    schedules,
    completedCount: completedTps.length,
    pendingCount: pendingTps.length,
    systemText,
  };
}

const PROPOSAL_INSTRUCTION = `When you recommend concrete parameter changes, after your prose reply emit EXACTLY ONE fenced json code block with this shape:
\`\`\`json
{
  "proposals": [
    { "type": "automation_update", "automation_id": "<uuid from CONTEXT>", "changes": { "threshold": number, "enabled": boolean, "sustained_seconds": number, "cooldown_seconds": number }, "rationale": "short why" },
    { "type": "actuator_schedule_update", "schedule_id": "<uuid from CONTEXT>", "changes": { "on_seconds": number, "interval_seconds": number, "enabled": boolean }, "rationale": "short why" },
    { "type": "protocol_note", "grow_id": "<uuid from CONTEXT>", "note": "text to add to the lab notebook", "rationale": "short why" }
  ]
}
\`\`\`
Rules:
- Only include the "changes" keys you actually want to modify. Omit the rest.
- Only reference IDs that appear in the CONTEXT. Never invent IDs.
- If you are not recommending any change, omit the JSON block entirely.
- Exactly one block per reply. Nothing after it.`;

function extractProposals(text: string): { proposals: any[] | null; stripped: string } {
  const fence = /```(?:json)?\s*(\{[\s\S]*?"proposals"[\s\S]*?\})\s*```/m;
  const match = text.match(fence);
  if (!match) return { proposals: null, stripped: text };
  try {
    const parsed = JSON.parse(match[1]);
    if (!parsed || !Array.isArray(parsed.proposals)) return { proposals: null, stripped: text };
    const stripped = text.replace(fence, '').trim();
    return { proposals: parsed.proposals, stripped };
  } catch {
    return { proposals: null, stripped: text };
  }
}

function validateProposal(p: any, ctx: GrowContextBundle | null): string | null {
  if (!p || typeof p !== 'object') return 'not an object';
  if (p.type === 'automation_update') {
    if (typeof p.automation_id !== 'string') return 'automation_id missing';
    if (!ctx) return 'automation_update requires grow context';
    if (!ctx.automations.find((a: any) => a.id === p.automation_id)) return 'unknown automation_id';
    if (!p.changes || typeof p.changes !== 'object') return 'changes missing';
    const allowed = ['threshold', 'enabled', 'sustained_seconds', 'cooldown_seconds'];
    for (const k of Object.keys(p.changes)) if (!allowed.includes(k)) return `unknown change key: ${k}`;
  } else if (p.type === 'actuator_schedule_update') {
    if (typeof p.schedule_id !== 'string') return 'schedule_id missing';
    if (!ctx) return 'actuator_schedule_update requires grow context';
    if (!ctx.schedules.find((s: any) => s.id === p.schedule_id)) return 'unknown schedule_id';
    if (!p.changes || typeof p.changes !== 'object') return 'changes missing';
    const allowed = ['on_seconds', 'interval_seconds', 'enabled'];
    for (const k of Object.keys(p.changes)) if (!allowed.includes(k)) return `unknown change key: ${k}`;
  } else if (p.type === 'protocol_note') {
    if (typeof p.grow_id !== 'string') return 'grow_id missing';
    if (!ctx || ctx.grow.id !== p.grow_id) return 'grow_id must match conversation grow';
    if (typeof p.note !== 'string' || !p.note.trim()) return 'note required';
  } else {
    return `unknown proposal type: ${p.type}`;
  }
  return null;
}

async function describeImage(host: string, model: string, base64: string): Promise<string> {
  const resp = await fetch(`${host}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      prompt: 'Briefly describe this plant image: visible plant parts, growth stage cues, leaf color and turgor, visible roots or substrate, any signs of stress, disease, pests, deficiency, or damage. 3-5 sentences.',
      images: [base64],
      stream: false,
    }),
  });
  if (!resp.ok) throw new Error(`vision ${resp.status}`);
  const j = await resp.json() as { response: string };
  return (j.response || '').trim();
}

router.post('/chat', async (req: Request, res: Response) => {
  if (!OLLAMA_HOST) {
    res.status(400).json({ error: 'OLLAMA_HOST not configured' });
    return;
  }

  const { conversation_id, message, attachments = [], grow_id, model } = req.body || {};
  if (!message || typeof message !== 'string' || !message.trim()) {
    res.status(400).json({ error: 'message is required' });
    return;
  }

  const db = getDb();
  const useModel = model || OLLAMA_TEXT_MODEL;
  const visionModel = OLLAMA_MODEL;

  const growCtx = grow_id ? buildGrowContext(db, grow_id) : null;
  if (grow_id && !growCtx) { res.status(404).json({ error: 'Grow not found' }); return; }

  const convId = ensureConversation(db, conversation_id, {
    grow_id: grow_id || undefined,
    title: message.slice(0, 80),
    model: useModel,
  });

  const attachmentMeta: Array<{ type: string; id: string; s3_key?: string; mime_type?: string; captured_at?: string }> = [];
  const imageBase64s: Array<{ id: string; base64: string }> = [];
  if (Array.isArray(attachments) && attachments.length > 0) {
    for (const a of attachments) {
      if (!a || a.type !== 'media' || typeof a.id !== 'string') continue;
      const row = db.prepare('SELECT * FROM media WHERE id = ?').get(a.id) as any;
      if (!row || !row.mime_type?.startsWith('image/')) continue;
      attachmentMeta.push({ type: 'media', id: row.id, s3_key: row.s3_key, mime_type: row.mime_type, captured_at: row.captured_at });
      try {
        const s3Resp = await getS3Object(row.s3_key);
        const buf = await streamToBuffer(s3Resp.Body as Readable);
        imageBase64s.push({ id: row.id, base64: buf.toString('base64') });
      } catch (err: any) {
        console.error(`[AI] Failed to load media ${row.id}:`, err.message);
      }
    }
  }

  saveMessage(db, convId, 'user', message, undefined, undefined, attachmentMeta.length ? { attachments: attachmentMeta } : undefined);

  const priorMsgs = db.prepare(`
    SELECT role, content FROM ai_messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 21
  `).all(convId) as Array<{ role: string; content: string }>;
  priorMsgs.reverse();
  const historyBeforeCurrent = priorMsgs.slice(0, -1);

  const systemMessages: string[] = [];
  systemMessages.push('You are an expert plant scientist assisting with an aeroponic grow system called plant.io. Be precise, cite observed data, and err on the side of safe, reversible changes.');
  if (growCtx) systemMessages.push(growCtx.systemText);
  systemMessages.push(PROPOSAL_INSTRUCTION);

  let visionDescriptions = '';
  if (imageBase64s.length > 0) {
    try {
      const descs = await Promise.all(imageBase64s.map(async (img, i) => {
        const d = await describeImage(OLLAMA_HOST, visionModel, img.base64);
        return `Image ${i + 1} (media id ${img.id}):\n${d}`;
      }));
      visionDescriptions = descs.join('\n\n');
      systemMessages.push(`ATTACHED IMAGE DESCRIPTIONS (from vision model ${visionModel}):\n${visionDescriptions}`);
    } catch (err: any) {
      console.error('[AI] vision pre-pass failed:', err.message);
      systemMessages.push(`ATTACHED IMAGES: ${imageBase64s.length} images could not be described (vision model error).`);
    }
  }

  const messages: Array<{ role: string; content: string }> = [];
  for (const s of systemMessages) messages.push({ role: 'system', content: s });
  for (const m of historyBeforeCurrent) messages.push({ role: m.role, content: m.content });
  messages.push({ role: 'user', content: message });

  try {
    const start = Date.now();
    const ollamaResp = await fetch(`${OLLAMA_HOST}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: useModel, messages, stream: false }),
    });

    if (!ollamaResp.ok) {
      const errText = await ollamaResp.text();
      saveMessage(db, convId, 'assistant', `Error: Ollama ${ollamaResp.status}`, useModel);
      res.status(502).json({ error: `Ollama error: ${ollamaResp.status}`, detail: errText, conversation_id: convId });
      return;
    }

    const result = await ollamaResp.json() as { message?: { role: string; content: string }; total_duration?: number };
    const duration_ms = Date.now() - start;
    const rawContent = result.message?.content || '';
    const { proposals, stripped } = extractProposals(rawContent);

    const validatedProposals = (proposals || [])
      .map((p: any, idx: number) => {
        const err = validateProposal(p, growCtx);
        return err ? { ...p, _index: idx, _invalid: err } : { ...p, _index: idx };
      })
      .filter((p: any) => !p._invalid);

    const messageContext: any = {
      grow_id: grow_id || null,
      day: growCtx?.day ?? null,
      phase: growCtx?.phase?.name ?? null,
      attachment_count: attachmentMeta.length,
      had_vision: imageBase64s.length > 0,
      proposals: validatedProposals,
    };

    saveMessage(db, convId, 'assistant', rawContent, useModel, duration_ms, messageContext);

    res.json({
      response: stripped,
      raw_response: rawContent,
      model: useModel,
      duration_ms,
      conversation_id: convId,
      proposals: validatedProposals,
      context: {
        grow_id: grow_id || null,
        day: growCtx?.day ?? null,
        phase: growCtx?.phase?.name ?? null,
        attachments: attachmentMeta,
      },
    });
  } catch (err: any) {
    console.error('[AI] Chat error:', err);
    saveMessage(db, convId, 'assistant', `Error: ${err.message}`, useModel);
    res.status(502).json({ error: `Failed to reach Ollama: ${err.message}`, conversation_id: convId });
  }
});

/* ---------- Apply a proposal from a saved assistant message ---------- */

router.post('/proposals/apply', (req: Request, res: Response) => {
  const { message_id, proposal_index } = req.body || {};
  if (typeof message_id !== 'string' || typeof proposal_index !== 'number') {
    res.status(400).json({ error: 'message_id (string) and proposal_index (number) are required' });
    return;
  }

  const db = getDb();
  const msg = db.prepare('SELECT id, conversation_id, role, context FROM ai_messages WHERE id = ?').get(message_id) as any;
  if (!msg) { res.status(404).json({ error: 'Message not found' }); return; }
  if (msg.role !== 'assistant') { res.status(400).json({ error: 'Only assistant messages carry proposals' }); return; }

  let ctx: any;
  try { ctx = JSON.parse(msg.context || '{}'); } catch { ctx = {}; }
  const proposals: any[] = Array.isArray(ctx.proposals) ? ctx.proposals : [];
  const proposal = proposals[proposal_index];
  if (!proposal) { res.status(404).json({ error: 'Proposal not found at that index' }); return; }
  if (proposal.applied_at) { res.status(409).json({ error: 'Proposal already applied', applied_at: proposal.applied_at }); return; }

  const now = nowSqlite();
  let audit: any;

  try {
    if (proposal.type === 'automation_update') {
      const existing = db.prepare('SELECT * FROM automations WHERE id = ?').get(proposal.automation_id) as any;
      if (!existing) { res.status(404).json({ error: 'Automation not found' }); return; }
      const changes = proposal.changes || {};
      const sets: string[] = [];
      const args: any[] = [];
      if (typeof changes.threshold === 'number') { sets.push('threshold = ?'); args.push(changes.threshold); }
      if (typeof changes.enabled === 'boolean') { sets.push('enabled = ?'); args.push(changes.enabled ? 1 : 0); }
      if (typeof changes.sustained_seconds === 'number') { sets.push('sustained_seconds = ?'); args.push(Math.max(0, Math.floor(changes.sustained_seconds))); }
      if (typeof changes.cooldown_seconds === 'number') { sets.push('cooldown_seconds = ?'); args.push(Math.max(0, Math.floor(changes.cooldown_seconds))); }
      if (sets.length === 0) { res.status(400).json({ error: 'No valid changes' }); return; }
      args.push(proposal.automation_id);
      db.prepare(`UPDATE automations SET ${sets.join(', ')} WHERE id = ?`).run(...args);
      const after = db.prepare('SELECT * FROM automations WHERE id = ?').get(proposal.automation_id);
      audit = { type: 'automation_update', target_id: proposal.automation_id, before: existing, after };
    } else if (proposal.type === 'actuator_schedule_update') {
      const existing = db.prepare('SELECT * FROM actuator_schedules WHERE id = ?').get(proposal.schedule_id) as any;
      if (!existing) { res.status(404).json({ error: 'Actuator schedule not found' }); return; }
      const changes = proposal.changes || {};
      const sets: string[] = [];
      const args: any[] = [];
      if (typeof changes.on_seconds === 'number') { sets.push('on_seconds = ?'); args.push(Math.max(0, Math.floor(changes.on_seconds))); }
      if (typeof changes.interval_seconds === 'number') { sets.push('interval_seconds = ?'); args.push(Math.max(1, Math.floor(changes.interval_seconds))); }
      if (typeof changes.enabled === 'boolean') { sets.push('enabled = ?'); args.push(changes.enabled ? 1 : 0); }
      if (sets.length === 0) { res.status(400).json({ error: 'No valid changes' }); return; }
      sets.push('updated_at = ?'); args.push(now);
      args.push(proposal.schedule_id);
      db.prepare(`UPDATE actuator_schedules SET ${sets.join(', ')} WHERE id = ?`).run(...args);
      const after = db.prepare('SELECT * FROM actuator_schedules WHERE id = ?').get(proposal.schedule_id);
      audit = { type: 'actuator_schedule_update', target_id: proposal.schedule_id, before: existing, after };
    } else if (proposal.type === 'protocol_note') {
      const activeTp = db.prepare(`
        SELECT * FROM timepoints
        WHERE grow_id = ? AND status IN ('pending', 'overdue')
        ORDER BY scheduled_at ASC LIMIT 1
      `).get(proposal.grow_id) as any;
      if (!activeTp) { res.status(400).json({ error: 'No pending or overdue timepoint on this grow to attach the note to' }); return; }
      const id = uuid();
      db.prepare(`
        INSERT INTO timepoint_data (id, timepoint_id, field_name, field_type, value_text, created_at)
        VALUES (?, ?, 'Assistant Note', 'text', ?, ?)
      `).run(id, activeTp.id, proposal.note, now);
      audit = { type: 'protocol_note', timepoint_id: activeTp.id, field_id: id, note: proposal.note };
    } else {
      res.status(400).json({ error: `Unknown proposal type: ${proposal.type}` });
      return;
    }

    proposals[proposal_index] = { ...proposal, applied_at: now, audit };
    ctx.proposals = proposals;
    db.prepare('UPDATE ai_messages SET context = ? WHERE id = ?').run(JSON.stringify(ctx), message_id);

    res.json({ ok: true, applied_at: now, audit, proposal: proposals[proposal_index] });
  } catch (err: any) {
    console.error('[AI] Proposal apply error:', err);
    res.status(500).json({ error: err.message });
  }
});

export default router;
