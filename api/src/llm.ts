export type LlmProvider = 'openai' | 'ollama';
export type ConfiguredAiProvider = LlmProvider | 'auto';

export interface AiEnvConfig {
  baseUrl: string;
  apiKey: string | null;
  configuredProvider: ConfiguredAiProvider;
  configuredVisionModel: string;
  configuredTextModel: string;
}

export interface LlmModelInfo {
  name: string;
  size: number;
  size_gb: number;
  modified: string;
  vision?: boolean;
  context_length?: number;
}

export interface AiStatus {
  configured: boolean;
  connected: boolean;
  provider: LlmProvider | null;
  models: LlmModelInfo[];
  vision_model: string;
  default_model: string;
  text_model: string;
  message: string;
}

export interface LlmImageInput {
  base64: string;
  mimeType?: string;
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: LlmImageInput[];
}

export interface RunLlmChatOptions {
  messages: LlmMessage[];
  model?: string;
  purpose?: 'text' | 'vision';
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface RunLlmVisionOptions {
  prompt: string;
  images: LlmImageInput[];
  systemPrompt?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface LlmChatResult {
  content: string;
  model: string;
  duration_ms: number;
  provider: LlmProvider;
}

export class LlmError extends Error {
  public readonly statusCode: 502 | 503 | 504;

  constructor(statusCode: 502 | 503 | 504, message: string) {
    super(message);
    this.name = 'LlmError';
    this.statusCode = statusCode;
  }
}

const DEFAULT_STATUS_TIMEOUT_MS = 5_000;
const DEFAULT_CHAT_TIMEOUT_MS = 120_000;
const DISCOVERY_CACHE_TTL_MS = 30_000;

const VISION_MODEL_HINT_RE =
  /(?:^|[-_/:.\s])(llava|bakllava|moondream|minicpm-?v|cogvlm|internvl|pixtral|vision|vlm|vl|multimodal|qwen[0-9.]*vl|qwen3\.5|gpt-?4o|gpt-?4\.1|gpt-?5|claude-?[34]|gemini|gemma-?[34]|llama-?4)(?:$|[-_/:.\s0-9])/i;

interface DiscoveryCacheEntry {
  baseUrl: string;
  configuredProvider: ConfiguredAiProvider;
  apiKey: string | null;
  provider: LlmProvider;
  models: LlmModelInfo[];
  fetchedAt: number;
}

type ProbeOutcome =
  | {
      ok: true;
      provider: LlmProvider;
      models: LlmModelInfo[];
    }
  | {
      ok: false;
      httpStatus?: number;
      timedOut: boolean;
      reason: string;
    };

interface OpenAiModelItem {
  id?: unknown;
  created?: unknown;
  context_length?: unknown;
  architecture?: {
    input_modalities?: unknown;
  };
}

interface OllamaModelItem {
  name?: unknown;
  size?: unknown;
  modified_at?: unknown;
}

type OpenAiContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

interface OpenAiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | OpenAiContentPart[];
}

interface OpenAiChatResponse {
  choices?: Array<{
    message?: {
      content?: unknown;
      reasoning_content?: unknown;
    };
  }>;
}

interface OllamaChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  images?: string[];
}

interface OllamaChatResponse {
  message?: {
    content?: unknown;
  };
  response?: unknown;
}

let discoveryCache: DiscoveryCacheEntry | null = null;

function firstNonEmptyEnv(...values: Array<string | undefined>): string {
  for (const val of values) {
    const trimmed = (val || '').trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }
  return '';
}

function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

function buildHeaders(
  apiKey: string | null,
  includeJsonContentType = false,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

export function getAiConfig(): AiEnvConfig {
  const baseUrl = firstNonEmptyEnv(
    process.env.AI_BASE_URL,
    process.env.OPENAI_BASE_URL,
    process.env.OLLAMA_HOST,
  ).replace(/\/+$/, '');

  const apiKey = firstNonEmptyEnv(process.env.AI_API_KEY, process.env.OPENAI_API_KEY) || null;

  const rawProvider = (process.env.AI_PROVIDER || '').trim().toLowerCase();
  let configuredProvider: ConfiguredAiProvider;
  if (rawProvider === 'openai' || rawProvider === 'ollama' || rawProvider === 'auto') {
    configuredProvider = rawProvider;
  } else if (!firstNonEmptyEnv(process.env.AI_BASE_URL) && firstNonEmptyEnv(process.env.OPENAI_BASE_URL)) {
    configuredProvider = 'openai';
  } else {
    configuredProvider = 'auto';
  }

  const configuredVisionModel = firstNonEmptyEnv(process.env.AI_MODEL, process.env.OLLAMA_MODEL);
  const configuredTextModel = firstNonEmptyEnv(
    process.env.AI_TEXT_MODEL,
    process.env.AI_MODEL,
    process.env.OLLAMA_TEXT_MODEL,
  );

  return {
    baseUrl,
    apiKey,
    configuredProvider,
    configuredVisionModel,
    configuredTextModel,
  };
}

export function getOpenAiBaseUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  return normalized.endsWith('/v1') ? normalized : `${normalized}/v1`;
}

export function getOllamaBaseUrl(baseUrl: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/, '');
  return normalized.endsWith('/v1') ? normalized.slice(0, -3) : normalized;
}

export function clearAiDiscoveryCache(): void {
  discoveryCache = null;
}

function findMatchingModel(models: LlmModelInfo[], configured: string): string | null {
  const target = configured.trim();
  if (!target) return null;

  const exact = models.find((m) => m.name === target);
  if (exact) return exact.name;

  if (!target.includes(':')) {
    const withLatest = models.find((m) => m.name === `${target}:latest`);
    if (withLatest) return withLatest.name;
  }

  return null;
}

function resolveModels(
  models: LlmModelInfo[],
  config: AiEnvConfig,
): { default_model: string; vision_model: string; text_model: string } {
  if (models.length === 1) {
    const only = models[0].name;
    return {
      default_model: only,
      vision_model: only,
      text_model: only,
    };
  }

  if (models.length > 1) {
    const vision = findMatchingModel(models, config.configuredVisionModel) || models[0].name;
    const text = findMatchingModel(models, config.configuredTextModel) || models[0].name;
    return {
      default_model: vision,
      vision_model: vision,
      text_model: text,
    };
  }

  const vision = config.configuredVisionModel || config.configuredTextModel || '';
  const text = config.configuredTextModel || config.configuredVisionModel || '';
  return {
    default_model: vision,
    vision_model: vision,
    text_model: text,
  };
}

async function probeOpenAi(config: AiEnvConfig, timeoutMs: number): Promise<ProbeOutcome> {
  try {
    const resp = await fetch(`${getOpenAiBaseUrl(config.baseUrl)}/models`, {
      headers: buildHeaders(config.apiKey),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!resp.ok) {
      return {
        ok: false,
        httpStatus: resp.status,
        timedOut: false,
        reason: `AI service returned HTTP ${resp.status}`,
      };
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      return {
        ok: false,
        timedOut: false,
        reason: 'OpenAI models endpoint returned HTML instead of JSON',
      };
    }

    const rawText = await resp.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return {
        ok: false,
        timedOut: false,
        reason: 'OpenAI models endpoint returned invalid JSON',
      };
    }

    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { data?: unknown }).data)) {
      return {
        ok: false,
        timedOut: false,
        reason: 'Response did not match OpenAI /v1/models schema',
      };
    }

    const rawItems = (parsed as { data: unknown[] }).data;
    const models: LlmModelInfo[] = [];

    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const m = item as OpenAiModelItem;
      if (typeof m.id !== 'string' || !m.id.trim()) continue;

      const modified =
        typeof m.created === 'number' && Number.isFinite(m.created) && m.created > 0
          ? new Date(m.created * 1000).toISOString()
          : '';
      const modalities = m.architecture?.input_modalities;
      const vision = Array.isArray(modalities) ? modalities.includes('image') : undefined;
      const contextLength =
        typeof m.context_length === 'number' && Number.isFinite(m.context_length)
          ? m.context_length
          : undefined;

      const info: LlmModelInfo = {
        name: m.id,
        size: 0,
        size_gb: 0,
        modified,
      };
      if (vision !== undefined) {
        info.vision = vision;
      }
      if (contextLength !== undefined) {
        info.context_length = contextLength;
      }
      models.push(info);
    }

    return { ok: true, provider: 'openai', models };
  } catch (err) {
    return {
      ok: false,
      timedOut: isTimeoutError(err),
      reason: isTimeoutError(err) ? 'AI status check timed out' : 'Unable to reach AI service',
    };
  }
}

async function probeOllama(config: AiEnvConfig, timeoutMs: number): Promise<ProbeOutcome> {
  try {
    const resp = await fetch(`${getOllamaBaseUrl(config.baseUrl)}/api/tags`, {
      headers: buildHeaders(config.apiKey),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!resp.ok) {
      return {
        ok: false,
        httpStatus: resp.status,
        timedOut: false,
        reason: `AI service returned HTTP ${resp.status}`,
      };
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      return {
        ok: false,
        timedOut: false,
        reason: 'Ollama tags endpoint returned HTML instead of JSON',
      };
    }

    const rawText = await resp.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return {
        ok: false,
        timedOut: false,
        reason: 'Ollama tags endpoint returned invalid JSON',
      };
    }

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      !Array.isArray((parsed as { models?: unknown }).models)
    ) {
      return {
        ok: false,
        timedOut: false,
        reason: 'Response did not match Ollama /api/tags schema',
      };
    }

    const rawItems = (parsed as { models: unknown[] }).models;
    const models: LlmModelInfo[] = [];

    for (const item of rawItems) {
      if (!item || typeof item !== 'object') continue;
      const m = item as OllamaModelItem;
      if (typeof m.name !== 'string' || !m.name.trim()) continue;

      const sizeBytes = typeof m.size === 'number' && Number.isFinite(m.size) ? m.size : 0;
      models.push({
        name: m.name,
        size: sizeBytes,
        size_gb: +(sizeBytes / 1e9).toFixed(1),
        modified: typeof m.modified_at === 'string' ? m.modified_at : '',
      });
    }

    return { ok: true, provider: 'ollama', models };
  } catch (err) {
    return {
      ok: false,
      timedOut: isTimeoutError(err),
      reason: isTimeoutError(err) ? 'AI status check timed out' : 'Unable to reach AI service',
    };
  }
}

function buildStatusFromEntry(
  provider: LlmProvider,
  models: LlmModelInfo[],
  config: AiEnvConfig,
): AiStatus {
  const resolved = resolveModels(models, config);
  return {
    configured: true,
    connected: true,
    provider,
    models,
    vision_model: resolved.vision_model,
    default_model: resolved.default_model,
    text_model: resolved.text_model,
    message: 'Connected',
  };
}

export async function probeAiStatus(timeoutMs = DEFAULT_STATUS_TIMEOUT_MS): Promise<AiStatus> {
  const config = getAiConfig();

  if (!config.baseUrl) {
    clearAiDiscoveryCache();
    const fallbackVision = config.configuredVisionModel || config.configuredTextModel || '';
    const fallbackText = config.configuredTextModel || config.configuredVisionModel || '';
    return {
      configured: false,
      connected: false,
      provider: null,
      models: [],
      vision_model: fallbackVision,
      default_model: fallbackVision,
      text_model: fallbackText,
      message: 'AI_BASE_URL (or OLLAMA_HOST) not configured',
    };
  }

  let outcome: ProbeOutcome;

  if (config.configuredProvider === 'openai') {
    outcome = await probeOpenAi(config, timeoutMs);
  } else if (config.configuredProvider === 'ollama') {
    outcome = await probeOllama(config, timeoutMs);
  } else {
    const start = Date.now();
    const openAiOutcome = await probeOpenAi(config, timeoutMs);
    if (openAiOutcome.ok) {
      outcome = openAiOutcome;
    } else if (openAiOutcome.timedOut) {
      outcome = openAiOutcome;
    } else {
      const remainingMs = timeoutMs - (Date.now() - start);
      if (remainingMs <= 100) {
        outcome = openAiOutcome;
      } else {
        const ollamaOutcome = await probeOllama(config, remainingMs);
        outcome = ollamaOutcome.ok ? ollamaOutcome : ollamaOutcome.timedOut ? ollamaOutcome : openAiOutcome.httpStatus && !ollamaOutcome.httpStatus ? openAiOutcome : ollamaOutcome;
      }
    }
  }

  if (outcome.ok) {
    discoveryCache = {
      baseUrl: config.baseUrl,
      configuredProvider: config.configuredProvider,
      apiKey: config.apiKey,
      provider: outcome.provider,
      models: outcome.models,
      fetchedAt: Date.now(),
    };
    return buildStatusFromEntry(outcome.provider, outcome.models, config);
  }

  if (discoveryCache && discoveryCache.baseUrl === config.baseUrl) {
    discoveryCache = null;
  }

  const fallbackVision = config.configuredVisionModel || config.configuredTextModel || '';
  const fallbackText = config.configuredTextModel || config.configuredVisionModel || '';

  return {
    configured: true,
    connected: false,
    provider: null,
    models: [],
    vision_model: fallbackVision,
    default_model: fallbackVision,
    text_model: fallbackText,
    message: outcome.timedOut
      ? 'AI status check timed out'
      : outcome.httpStatus
        ? `AI service returned HTTP ${outcome.httpStatus}`
        : 'Unable to reach AI service',
  };
}

export async function getAiStatusCached(timeoutMs = DEFAULT_STATUS_TIMEOUT_MS): Promise<AiStatus> {
  const config = getAiConfig();
  if (!config.baseUrl) {
    clearAiDiscoveryCache();
    return probeAiStatus(timeoutMs);
  }

  if (
    discoveryCache &&
    discoveryCache.baseUrl === config.baseUrl &&
    discoveryCache.configuredProvider === config.configuredProvider &&
    discoveryCache.apiKey === config.apiKey &&
    Date.now() - discoveryCache.fetchedAt < DISCOVERY_CACHE_TTL_MS
  ) {
    return buildStatusFromEntry(discoveryCache.provider, discoveryCache.models, config);
  }

  return probeAiStatus(timeoutMs);
}

export function isModelVisionCapable(
  modelName: string,
  status?: Pick<AiStatus, 'models' | 'vision_model' | 'text_model'> | null,
): boolean {
  const normalized = modelName.trim();
  if (!normalized) return false;

  if (status?.models && status.models.length > 0) {
    const match =
      status.models.find((m) => m.name === normalized) ||
      (!normalized.includes(':')
        ? status.models.find((m) => m.name === `${normalized}:latest`)
        : undefined);
    if (match && typeof match.vision === 'boolean') {
      return match.vision;
    }
  }

  if (VISION_MODEL_HINT_RE.test(normalized)) {
    return true;
  }

  if (
    status?.vision_model &&
    status.vision_model === normalized &&
    status.text_model &&
    status.vision_model !== status.text_model
  ) {
    return true;
  }

  return false;
}

function extractOpenAiContent(data: OpenAiChatResponse, resolvedModel: string): string {
  const firstChoice = Array.isArray(data.choices) ? data.choices[0] : undefined;
  const messageObj = firstChoice?.message;
  const rawContent = messageObj?.content;

  if (typeof rawContent === 'string' && rawContent.trim().length > 0) {
    return rawContent;
  }

  if (Array.isArray(rawContent)) {
    const joined = rawContent
      .map((block: unknown) => {
        if (
          block &&
          typeof block === 'object' &&
          typeof (block as { text?: unknown }).text === 'string'
        ) {
          return (block as { text: string }).text;
        }
        return '';
      })
      .filter((part) => part.length > 0)
      .join('');
    if (joined.trim().length > 0) {
      return joined;
    }
  }

  const reasoning = messageObj?.reasoning_content;
  if (typeof reasoning === 'string' && reasoning.trim().length > 0) {
    console.warn(
      `[LLM] Model "${resolvedModel}" returned empty content with non-empty reasoning_content; using reasoning_content fallback`,
    );
    return reasoning.trim();
  }

  throw new LlmError(502, 'AI service returned an empty or malformed response');
}

function extractOllamaContent(data: OllamaChatResponse): string {
  if (typeof data.message?.content === 'string' && data.message.content.trim().length > 0) {
    return data.message.content;
  }
  if (typeof data.response === 'string' && data.response.trim().length > 0) {
    return data.response;
  }
  throw new LlmError(502, 'AI service returned an empty or malformed response');
}

export async function runLlmChat(opts: RunLlmChatOptions): Promise<LlmChatResult> {
  const config = getAiConfig();
  if (!config.baseUrl) {
    throw new LlmError(503, 'AI_BASE_URL (or OLLAMA_HOST) not configured');
  }

  const timeoutMs = opts.timeoutMs ?? DEFAULT_CHAT_TIMEOUT_MS;
  const status = await getAiStatusCached(Math.min(timeoutMs, DEFAULT_STATUS_TIMEOUT_MS));

  if (!status.connected || !status.provider) {
    const isTimeout = status.message.toLowerCase().includes('timed out');
    throw new LlmError(isTimeout ? 504 : 502, status.message || 'Unable to reach AI service');
  }

  const hasImages = opts.messages.some((m) => Array.isArray(m.images) && m.images.length > 0);
  const purpose = opts.purpose ?? (hasImages ? 'vision' : 'text');
  const explicitModel = opts.model?.trim() || '';
  const resolvedModel =
    explicitModel ||
    (purpose === 'vision'
      ? status.vision_model || status.default_model || status.text_model
      : status.text_model || status.default_model || status.vision_model);

  if (!resolvedModel) {
    throw new LlmError(502, 'No AI model available on server and no AI_MODEL configured');
  }

  const provider = status.provider;
  const start = Date.now();

  if (provider === 'openai') {
    const mappedMessages: OpenAiChatMessage[] = opts.messages.map((msg) => {
      if (msg.images && msg.images.length > 0) {
        const parts: OpenAiContentPart[] = [
          { type: 'text', text: msg.content },
          ...msg.images.map((img) => ({
            type: 'image_url' as const,
            image_url: {
              url: `data:${img.mimeType || 'image/jpeg'};base64,${img.base64}`,
            },
          })),
        ];
        return { role: msg.role, content: parts };
      }
      return { role: msg.role, content: msg.content };
    });

    const payload: Record<string, unknown> = {
      model: resolvedModel,
      messages: mappedMessages,
      stream: false,
    };
    if (opts.temperature !== undefined) {
      payload.temperature = opts.temperature;
    }
    if (opts.maxTokens !== undefined) {
      payload.max_tokens = opts.maxTokens;
    }

    let resp: Response;
    try {
      resp = await fetch(`${getOpenAiBaseUrl(config.baseUrl)}/chat/completions`, {
        method: 'POST',
        headers: buildHeaders(config.apiKey, true),
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (isTimeoutError(err)) {
        throw new LlmError(504, 'AI request timed out');
      }
      clearAiDiscoveryCache();
      throw new LlmError(502, 'Failed to reach AI service');
    }

    if (!resp.ok) {
      console.error(`[LLM] OpenAI chat/completions returned HTTP ${resp.status}`);
      throw new LlmError(502, `AI service error: HTTP ${resp.status}`);
    }

    let data: OpenAiChatResponse;
    try {
      data = (await resp.json()) as OpenAiChatResponse;
    } catch {
      throw new LlmError(502, 'AI service returned invalid JSON');
    }

    const content = extractOpenAiContent(data, resolvedModel);
    return {
      content,
      model: resolvedModel,
      duration_ms: Date.now() - start,
      provider: 'openai',
    };
  }

  // Ollama provider
  const mappedMessages: OllamaChatMessage[] = opts.messages.map((msg) => {
    const entry: OllamaChatMessage = {
      role: msg.role,
      content: msg.content,
    };
    if (msg.images && msg.images.length > 0) {
      entry.images = msg.images.map((img) => img.base64);
    }
    return entry;
  });

  const options: Record<string, unknown> = {};
  if (opts.temperature !== undefined) {
    options.temperature = opts.temperature;
  }
  if (opts.maxTokens !== undefined) {
    options.num_predict = opts.maxTokens;
  }

  const payload: Record<string, unknown> = {
    model: resolvedModel,
    messages: mappedMessages,
    stream: false,
  };
  if (Object.keys(options).length > 0) {
    payload.options = options;
  }

  let resp: Response;
  try {
    resp = await fetch(`${getOllamaBaseUrl(config.baseUrl)}/api/chat`, {
      method: 'POST',
      headers: buildHeaders(config.apiKey, true),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (isTimeoutError(err)) {
      throw new LlmError(504, 'AI request timed out');
    }
    clearAiDiscoveryCache();
    throw new LlmError(502, 'Failed to reach AI service');
  }

  if (!resp.ok) {
    console.error(`[LLM] Ollama /api/chat returned HTTP ${resp.status}`);
    throw new LlmError(502, `AI service error: HTTP ${resp.status}`);
  }

  let data: OllamaChatResponse;
  try {
    data = (await resp.json()) as OllamaChatResponse;
  } catch {
    throw new LlmError(502, 'AI service returned invalid JSON');
  }

  const content = extractOllamaContent(data);
  return {
    content,
    model: resolvedModel,
    duration_ms: Date.now() - start,
    provider: 'ollama',
  };
}

export async function runLlmVision(opts: RunLlmVisionOptions): Promise<LlmChatResult> {
  const messages: LlmMessage[] = [];
  if (opts.systemPrompt && opts.systemPrompt.trim()) {
    messages.push({ role: 'system', content: opts.systemPrompt });
  }
  messages.push({
    role: 'user',
    content: opts.prompt,
    images: opts.images,
  });

  return runLlmChat({
    messages,
    model: opts.model,
    purpose: 'vision',
    temperature: opts.temperature,
    maxTokens: opts.maxTokens,
    timeoutMs: opts.timeoutMs,
  });
}
