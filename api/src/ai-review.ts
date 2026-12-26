import crypto from 'crypto';
import { Readable } from 'stream';
import { getDb } from './database';
import { getS3Object } from './s3';
import { getMqttClient } from './mqtt';
import { sendPushNotifications } from './push';
import { nowSqlite, parseUtcTimestamp } from './utils/time';
import { safeJsonParse, validateTelemetryHours } from './utils/validation';

const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'llava';
const OLLAMA_TEXT_MODEL = process.env.OLLAMA_TEXT_MODEL || 'gpt-oss:20b-heretic-ara-v3';
const OLLAMA_TIMEOUT_MS = 120_000;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB

const inFlightReviews = new Set<string>();

interface AiConfig {
  enabled: boolean;
  prompt?: string;
  temperature?: number;
  include_visual?: boolean;
  telemetry_hours?: number[];
  notify?: boolean;
}

interface TimepointWithGrow {
  id: string;
  grow_id: string;
  title: string;
  ai_config: string | null;
  grow_name: string;
  start_date: string;
  strain: string | null;
  grow_medium: string | null;
  grow_status: string;
  grow_description: string | null;
}

interface PhaseRow {
  name: string;
  start_day: number;
  end_day: number | null;
}

interface SensorRow {
  id: string;
  name: string;
  unit: string | null;
  type: string;
}

interface TelemetryWindowRow {
  sensor_id: string;
  avg_val: number | null;
  min_val: number | null;
  max_val: number | null;
  readings: number;
}

interface CompletedCheckRow {
  scheduled_at: string;
  title: string;
  data_summary: string | null;
}

interface TodayScheduledRow {
  total: number;
  completed: number | null;
}

interface MediaRow {
  id: string;
  s3_key: string;
  s3_bucket: string;
  captured_at: string;
}

interface PendingAiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  model: string;
  duration_ms: number | null;
  context: string | null;
  created_at: string;
}

function getNormalizedOllamaHost(): string {
  return (process.env.OLLAMA_HOST || '').trim().replace(/\/+$/, '');
}

async function streamToBuffer(stream: Readable, maxBytes = MAX_IMAGE_BYTES): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      stream.destroy();
      throw new Error(`Image exceeds maximum allowed size of ${Math.round(maxBytes / (1024 * 1024))} MB`);
    }
    chunks.push(buf);
  }

  return Buffer.concat(chunks, totalBytes);
}

function getTelemetryForWindow(
  db: ReturnType<typeof getDb>,
  sensorIds: string[],
  hours: number,
): TelemetryWindowRow[] {
  if (sensorIds.length === 0) return [];
  const placeholders = sensorIds.map(() => '?').join(',');
  return db
    .prepare(`
      SELECT sensor_id, AVG(value) as avg_val, MIN(value) as min_val, MAX(value) as max_val,
        COUNT(*) as readings
      FROM telemetry
      WHERE sensor_id IN (${placeholders})
        AND value IS NOT NULL
        AND timestamp >= datetime('now', ?)
      GROUP BY sensor_id
    `)
    .all(...sensorIds, `-${hours} hours`) as TelemetryWindowRow[];
}

export async function performAiReview(
  timepointId: string,
): Promise<{ success: boolean; error?: string }> {
  const ollamaHost = getNormalizedOllamaHost();
  if (!ollamaHost) {
    return { success: false, error: 'OLLAMA_HOST not configured' };
  }

  if (inFlightReviews.has(timepointId)) {
    return { success: false, error: 'AI review already in progress for this timepoint' };
  }

  inFlightReviews.add(timepointId);
  try {
    return await executeAiReview(timepointId, ollamaHost);
  } finally {
    inFlightReviews.delete(timepointId);
  }
}

async function executeAiReview(
  timepointId: string,
  ollamaHost: string,
): Promise<{ success: boolean; error?: string }> {
  const db = getDb();
  const tp = db
    .prepare(`
      SELECT tp.id, tp.grow_id, tp.title, tp.ai_config,
        g.name as grow_name, g.start_date, g.strain, g.grow_medium,
        g.status as grow_status, g.description as grow_description
      FROM timepoints tp
      JOIN grows g ON tp.grow_id = g.id
      WHERE tp.id = ?
    `)
    .get(timepointId) as TimepointWithGrow | undefined;

  if (!tp) return { success: false, error: 'Timepoint not found' };

  const existingReview = db
    .prepare("SELECT id FROM timepoint_data WHERE timepoint_id = ? AND field_name = 'AI Review'")
    .get(timepointId);
  if (existingReview) {
    return { success: true, error: 'AI review already exists for this timepoint' };
  }

  const parsedConfig = safeJsonParse<Partial<AiConfig>>(tp.ai_config, {});
  const config: AiConfig = {
    enabled: true,
    temperature: 0.7,
    include_visual: true,
    telemetry_hours: [1, 6, 24],
    notify: true,
    ...parsedConfig,
  };

  const telemetryWindows = validateTelemetryHours(config.telemetry_hours);
  const rawTemp = config.temperature;
  const temperature =
    typeof rawTemp === 'number' && Number.isFinite(rawTemp) && rawTemp >= 0 && rawTemp <= 2
      ? rawTemp
      : 0.7;

  console.log(`[AI-REVIEW] Starting review for timepoint "${tp.title}" (${timepointId})`);

  const phases = db
    .prepare('SELECT name, start_day, end_day FROM protocol_phases WHERE grow_id = ? ORDER BY order_index')
    .all(tp.grow_id) as PhaseRow[];

  const startMs = parseUtcTimestamp(tp.start_date);
  const daysSinceStart = Number.isFinite(startMs)
    ? Math.floor((Date.now() - startMs) / 86_400_000)
    : 0;
  const currentPhase = phases.find(
    (p) => daysSinceStart >= p.start_day && (p.end_day == null || daysSinceStart <= p.end_day),
  );

  const sensors = db
    .prepare("SELECT id, name, unit, type FROM sensors WHERE type = 'sensor'")
    .all() as SensorRow[];
  const sensorIds = sensors.map((s) => s.id);
  const sensorMap = new Map(sensors.map((s) => [s.id, s]));

  const dataGaps: string[] = [];
  const telemetryByWindow = new Map<number, TelemetryWindowRow[]>();
  const telemetrySections: string[] = [];

  for (const hours of telemetryWindows) {
    const rows = getTelemetryForWindow(db, sensorIds, hours);
    telemetryByWindow.set(hours, rows);

    if (rows.length === 0) {
      dataGaps.push(`Telemetry (${hours}h): NO DATA RECORDED`);
      telemetrySections.push(`SENSOR READINGS (last ${hours}h):\nNo telemetry data recorded`);
    } else {
      const totalReadings = rows.reduce((sum, r) => sum + r.readings, 0);
      const summary = rows
        .map((t) => {
          const s = sensorMap.get(t.sensor_id);
          if (!s) return null;
          const unit = s.unit || '';
          const avg = t.avg_val !== null ? t.avg_val.toFixed(2) : 'N/A';
          const min = t.min_val !== null ? t.min_val.toFixed(2) : 'N/A';
          const max = t.max_val !== null ? t.max_val.toFixed(2) : 'N/A';
          return `  ${s.name}: avg=${avg} ${unit}, range [${min}–${max}], ${t.readings} readings`;
        })
        .filter((line): line is string => line !== null)
        .join('\n');
      telemetrySections.push(
        `SENSOR READINGS (last ${hours}h) — ${totalReadings} readings across ${rows.length} sensors:\n${summary}`,
      );
    }
  }

  const recentCompleted = db
    .prepare(`
      SELECT tp.scheduled_at, tp.title,
        (SELECT GROUP_CONCAT(td.field_name || '=' || COALESCE(td.value_number, td.value_text) || COALESCE(' ' || td.unit, ''), '; ')
         FROM timepoint_data td WHERE td.timepoint_id = tp.id) as data_summary
      FROM timepoints tp
      WHERE tp.grow_id = ? AND tp.status = 'completed'
        AND tp.scheduled_at >= datetime('now', '-24 hours')
      ORDER BY tp.scheduled_at DESC LIMIT 10
    `)
    .all(tp.grow_id) as CompletedCheckRow[];

  const todayScheduled = db
    .prepare(`
      SELECT COUNT(*) as total,
        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed
      FROM timepoints
      WHERE grow_id = ? AND date(scheduled_at) = date('now')
    `)
    .get(tp.grow_id) as TodayScheduledRow | undefined;

  if (recentCompleted.length === 0) {
    dataGaps.push('Recent checks (24h): NO COMPLETED CHECKS');
  }
  const todayCompleted = todayScheduled?.completed ?? 0;
  if (todayScheduled && todayScheduled.total > 0 && todayCompleted < todayScheduled.total) {
    dataGaps.push(
      `User timepoint checks: ${todayCompleted} of ${todayScheduled.total} scheduled checks completed today`,
    );
  }

  let latestPhoto: MediaRow | null = null;
  let base64Image: string | null = null;
  let visualAssessment: string | null = null;

  if (config.include_visual !== false) {
    latestPhoto =
      (db
        .prepare(`
          SELECT id, s3_key, s3_bucket, captured_at FROM media
          WHERE grow_id = ? AND mime_type LIKE 'image/%'
          ORDER BY captured_at DESC LIMIT 1
        `)
        .get(tp.grow_id) as MediaRow | undefined) || null;

    if (!latestPhoto) {
      dataGaps.push('Recent photos: NO PHOTOS RECORDED FOR THIS GROW');
    } else {
      const photoMs = parseUtcTimestamp(latestPhoto.captured_at);
      const photoAge = Number.isFinite(photoMs)
        ? Math.round((Date.now() - photoMs) / 3_600_000)
        : 0;
      if (photoAge > 48) {
        dataGaps.push(`Recent photos: latest photo is ${photoAge}h old (${latestPhoto.captured_at})`);
      }

      try {
        const s3Resp = await getS3Object(latestPhoto.s3_key, latestPhoto.s3_bucket || undefined);
        if (!s3Resp.Body) {
          throw new Error('Empty S3 response body');
        }
        const imageBuffer = await streamToBuffer(s3Resp.Body as Readable, MAX_IMAGE_BYTES);
        base64Image = imageBuffer.toString('base64');
      } catch (err) {
        console.error(
          '[AI-REVIEW] Failed to fetch image from S3:',
          err instanceof Error ? err.message : String(err),
        );
        dataGaps.push('Recent photos: failed to retrieve image from storage');
        base64Image = null;
      }
    }
  }

  const pendingMessages: PendingAiMessage[] = [];

  // -- Step 1: Vision assessment --
  if (base64Image && latestPhoto) {
    const visionPrompt = `You are an expert plant scientist examining a photo from an aeroponic growing system.
Analyze this plant image and provide a detailed visual health assessment covering:
- Overall plant appearance and vigor
- Leaf color, shape, and any discoloration or spotting
- Root condition (if visible)
- Signs of nutrient deficiency or toxicity
- Signs of pests or disease
- Growth stage assessment
- Any abnormalities or concerns

Photo captured: ${latestPhoto.captured_at}
Grow: "${tp.grow_name}" — Day ${daysSinceStart}${currentPhase ? `, Phase: ${currentPhase.name}` : ''}
${tp.strain ? `Strain: ${tp.strain}` : ''}

Be specific and concise. Reference what you actually see.`;

    pendingMessages.push({
      id: crypto.randomUUID(),
      role: 'user',
      content: visionPrompt,
      model: OLLAMA_MODEL,
      duration_ms: null,
      context: null,
      created_at: nowSqlite(),
    });

    try {
      console.log('[AI-REVIEW] Step 1: Vision analysis...');
      const vStart = Date.now();
      const vResp = await fetch(`${ollamaHost}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: OLLAMA_MODEL,
          prompt: visionPrompt,
          images: [base64Image],
          stream: false,
          options: { temperature },
        }),
        signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
      });

      if (vResp.ok) {
        const vResult = (await vResp.json()) as { response?: unknown };
        if (typeof vResult?.response === 'string' && vResult.response.trim().length > 0) {
          visualAssessment = vResult.response;
          const vDuration = Date.now() - vStart;
          console.log(`[AI-REVIEW] Vision analysis complete (${(vDuration / 1000).toFixed(1)}s)`);

          pendingMessages.push({
            id: crypto.randomUUID(),
            role: 'assistant',
            content: visualAssessment,
            model: OLLAMA_MODEL,
            duration_ms: vDuration,
            context: null,
            created_at: nowSqlite(),
          });
        } else {
          console.error('[AI-REVIEW] Vision model returned non-string or empty response');
          dataGaps.push('Visual analysis: vision model returned an invalid response');
        }
      } else {
        console.error('[AI-REVIEW] Vision model error:', vResp.status);
        dataGaps.push('Visual analysis: vision model returned an error');
      }
    } catch (err) {
      console.error(
        '[AI-REVIEW] Vision call failed:',
        err instanceof Error ? err.message : String(err),
      );
      dataGaps.push('Visual analysis: failed to reach vision model');
    }
  }

  // -- Step 2: Text analysis with recommendations --
  const notesSummary =
    recentCompleted.length > 0
      ? recentCompleted
          .map((c) => `[${c.scheduled_at}] ${c.title}: ${c.data_summary || 'no recorded data'}`)
          .join('\n')
      : 'No completed checks in the last 24 hours';

  const dataAvailability = [
    ...telemetryWindows.map((h) => {
      const rows = telemetryByWindow.get(h) || [];
      return rows.length > 0
        ? `- Telemetry (${h}h): ${rows.reduce((s, r) => s + r.readings, 0)} readings across ${rows.length} sensors OK`
        : `- Telemetry (${h}h): NO DATA RECORDED`;
    }),
    recentCompleted.length > 0
      ? `- Last completed check: "${recentCompleted[0].title}" at ${recentCompleted[0].scheduled_at} OK`
      : '- Recent checks (24h): NO COMPLETED CHECKS',
    latestPhoto
      ? `- Latest photo: ${latestPhoto.captured_at} OK`
      : '- Recent photos: NO PHOTOS AVAILABLE',
    todayScheduled
      ? `- Scheduled checks today: ${todayCompleted}/${todayScheduled.total} completed`
      : '- Scheduled checks: unable to determine',
  ].join('\n');

  const phaseLabel = currentPhase
    ? `${currentPhase.name} (Day ${currentPhase.start_day}${currentPhase.end_day != null ? '–' + currentPhase.end_day : '+'})`
    : 'Not determined';

  const textPrompt = `You are an expert plant scientist and automation advisor for an aeroponic growing system called "plant.io". You are performing an automated review of the current growing environment.

GROW: "${tp.grow_name}"
${tp.strain ? `Strain: ${tp.strain}` : ''}
Medium: ${tp.grow_medium || 'aeroponic'}
Started: ${tp.start_date} (Day ${daysSinceStart})
Status: ${tp.grow_status}
${tp.grow_description ? `Description: ${tp.grow_description}` : ''}

CURRENT PHASE: ${phaseLabel}

${telemetrySections.join('\n\n')}

RECENT COMPLETED CHECKS (last 24h):
${notesSummary}

VISUAL PLANT HEALTH ASSESSMENT:
${visualAssessment || 'No visual assessment available (no recent photo or visual analysis not configured)'}

DATA AVAILABILITY:
${dataAvailability}

${config.prompt ? `ADDITIONAL INSTRUCTIONS FROM GROWER:\n${config.prompt}\n` : ''}
Based on ALL the data above, provide a comprehensive review with:

1. **Environment Summary**: Current conditions and trends from telemetry data across the available time windows.
2. **Plant Health Status**: Synthesize visual assessment (if available) with environmental data.
3. **Concerns & Risks**: Identify any values out of optimal range, negative trends, or visual symptoms.
4. **Actionable Recommendations**: Provide SPECIFIC, CONCRETE actions the grower should take. Examples:
   - "Reduce misting cycle from 30s to 20s on/off"
   - "Add 1ml/gal pH Down — current pH 6.4 is above optimal 5.8"
   - "Increase nutrient concentration by 100ppm — EC is low at 800µS/cm"
   - "Check root zone — visual signs of browning may indicate pythium"
5. **Data Gaps**: Call out any missing data and how it limits this analysis.

If data is missing, note this explicitly and qualify any recommendations accordingly. Do not speculate about data you do not have.`;

  pendingMessages.push({
    id: crypto.randomUUID(),
    role: 'user',
    content: textPrompt,
    model: OLLAMA_TEXT_MODEL,
    duration_ms: null,
    context: null,
    created_at: nowSqlite(),
  });

  let reviewResponse: string;
  let reviewDuration: number;

  try {
    console.log('[AI-REVIEW] Step 2: Comprehensive analysis...');
    const tStart = Date.now();
    const tResp = await fetch(`${ollamaHost}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: OLLAMA_TEXT_MODEL,
        prompt: textPrompt,
        stream: false,
        options: { temperature },
      }),
      signal: AbortSignal.timeout(OLLAMA_TIMEOUT_MS),
    });

    if (!tResp.ok) {
      const errText = await tResp.text();
      console.error('[AI-REVIEW] Text model error:', tResp.status, errText);
      return { success: false, error: `Ollama text model error: ${tResp.status}` };
    }

    const tResult = (await tResp.json()) as { response?: unknown };
    if (typeof tResult?.response !== 'string' || tResult.response.trim().length === 0) {
      console.error('[AI-REVIEW] Text model returned invalid response payload');
      return { success: false, error: 'Ollama text model returned an invalid response' };
    }

    reviewResponse = tResult.response;
    reviewDuration = Date.now() - tStart;
    console.log(`[AI-REVIEW] Analysis complete (${(reviewDuration / 1000).toFixed(1)}s)`);

    pendingMessages.push({
      id: crypto.randomUUID(),
      role: 'assistant',
      content: reviewResponse,
      model: OLLAMA_TEXT_MODEL,
      duration_ms: reviewDuration,
      context: JSON.stringify({
        day: daysSinceStart,
        phase: currentPhase?.name || null,
        sensor_count: sensors.length,
        data_gaps: dataGaps.length,
        had_visual: Boolean(visualAssessment),
      }),
      created_at: nowSqlite(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[AI-REVIEW] Text call failed:', msg);
    return { success: false, error: `Failed to reach Ollama: ${msg}` };
  }

  // -- Persist conversation, timepoint results, completion, and notification atomically --
  const completedAt = nowSqlite();
  const convId = crypto.randomUUID();
  const shouldNotify = config.notify !== false;
  const notifId = shouldNotify ? crypto.randomUUID() : null;
  const summaryLine =
    reviewResponse
      .split('\n')
      .find((line) => line.trim().length > 10)
      ?.trim()
      .slice(0, 200) || 'AI review completed';
  const notifTitle = `AI Review: ${tp.title}`;
  const notifMessage = `AI review for "${tp.title}" (Day ${daysSinceStart}): ${summaryLine}`;

  const persistAll = db.transaction(() => {
    db.prepare(`
      INSERT INTO ai_conversations (id, grow_id, title, model, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(convId, tp.grow_id, notifTitle, OLLAMA_TEXT_MODEL, completedAt, completedAt);

    const insertMsg = db.prepare(`
      INSERT INTO ai_messages (id, conversation_id, role, content, model, duration_ms, context, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const msg of pendingMessages) {
      insertMsg.run(
        msg.id,
        convId,
        msg.role,
        msg.content,
        msg.model,
        msg.duration_ms,
        msg.context,
        msg.created_at,
      );
    }

    const insertData = db.prepare(`
      INSERT INTO timepoint_data (id, timepoint_id, field_name, field_type, value_text, created_at)
      VALUES (?, ?, ?, 'text', ?, ?)
    `);

    insertData.run(crypto.randomUUID(), timepointId, 'AI Review', reviewResponse, completedAt);

    if (visualAssessment) {
      insertData.run(
        crypto.randomUUID(),
        timepointId,
        'AI Visual Assessment',
        visualAssessment,
        completedAt,
      );
    }

    if (dataGaps.length > 0) {
      insertData.run(
        crypto.randomUUID(),
        timepointId,
        'AI Data Gaps',
        dataGaps.join('\n'),
        completedAt,
      );
    }

    db.prepare("UPDATE timepoints SET status = 'completed', completed_at = ? WHERE id = ?").run(
      completedAt,
      timepointId,
    );

    if (shouldNotify && notifId) {
      db.prepare(`
        INSERT INTO notifications (id, type, severity, title, message, timepoint_id)
        VALUES (?, 'ai_review', 'info', ?, ?, ?)
      `).run(notifId, notifTitle, notifMessage, timepointId);
    }
  });

  persistAll();

  if (shouldNotify && notifId) {
    const client = getMqttClient();
    if (client?.connected) {
      client.publish(
        'pio/notifications',
        JSON.stringify({
          id: notifId,
          type: 'ai_review',
          severity: 'info',
          title: notifTitle,
          message: notifMessage,
        }),
        { qos: 1 },
      );
    }

    sendPushNotifications(notifTitle, notifMessage, {
      type: 'ai_review',
      notificationId: notifId,
      timepointId,
    }).catch((err: unknown) =>
      console.error(
        '[AI-REVIEW] Push failed:',
        err instanceof Error ? err.message : String(err),
      ),
    );
  }

  console.log(
    `[AI-REVIEW] Completed review for "${tp.title}" — ${dataGaps.length} data gaps, visual=${Boolean(visualAssessment)}`,
  );
  return { success: true };
}
