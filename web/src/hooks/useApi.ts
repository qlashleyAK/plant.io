import type {
  ActuatorSchedule,
  AiConversation,
  AiConversationDetail,
  AiProposal,
  AiStatus,
  AnalyticsGrowResponse,
  AnalyticsHistoryResponse,
  Automation,
  Camera,
  CaptureSchedule,
  ExportJob,
  Grow,
  GrowDetail,
  Media,
  Notification,
  ProtocolPhase,
  Sensor,
  TelemetryPoint,
  Timepoint,
  TimepointData,
  TimepointDetail,
  TimepointTemplate,
} from '../types';

export const API_BASE = import.meta.env.VITE_API_URL || '/api';

let redirectingToLogin = false;

export function redirectToLoginOnce(): void {
  if (redirectingToLogin) return;
  redirectingToLogin = true;
  window.location.assign('/login.html');
}

function formatHttpError(status: number, statusText: string, rawBody: string): string {
  if (rawBody) {
    try {
      const parsed: unknown = JSON.parse(rawBody);
      if (parsed && typeof parsed === 'object' && 'error' in parsed) {
        const errField = (parsed as { error?: unknown }).error;
        if (typeof errField === 'string' && errField.trim()) {
          return errField.trim();
        }
      }
    } catch {
      const trimmed = rawBody.trim();
      if (trimmed && !trimmed.startsWith('<')) {
        return trimmed.slice(0, 200);
      }
    }
  }

  switch (status) {
    case 413:
      return 'Upload or request payload is too large';
    case 429:
      return 'Too many requests — please try again shortly';
    case 502:
      return 'API server is unavailable (502)';
    case 503:
      return 'Service temporarily unavailable (503)';
    case 504:
      return 'Request timed out (504)';
    default:
      return statusText || `Request failed (${status})`;
  }
}

export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const headers = new Headers(options?.headers);
  const body = options?.body;
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;

  if (body !== undefined && body !== null && !isFormData && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    credentials: 'include',
    headers,
  });

  if (res.status === 401) {
    redirectToLoginOnce();
    throw new Error('Not authenticated');
  }

  if (!res.ok) {
    const rawBody = await res.text().catch(() => '');
    throw new Error(formatHttpError(res.status, res.statusText, rawBody));
  }

  if (res.status === 204 || res.status === 205) {
    return undefined as T;
  }

  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

const enc = (segment: string): string => encodeURIComponent(segment);

function toQueryString(params?: Record<string, string>): string {
  if (!params) return '';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) {
      search.set(key, value);
    }
  }
  const serialized = search.toString();
  return serialized ? `?${serialized}` : '';
}

export interface AiGenerateResponse {
  response: string;
  model: string;
  duration_ms: number;
  ollama_duration_ns?: number;
  conversation_id: string;
}

export interface AiChatResponse {
  response: string;
  raw_response?: string;
  model: string;
  duration_ms: number;
  conversation_id: string;
  proposals?: AiProposal[];
  context?: Record<string, unknown>;
}

export interface AiApplyProposalResponse {
  ok: boolean;
  applied_at: string;
  audit?: Record<string, unknown>;
  proposal?: AiProposal;
}

export const api = {
  sensors: {
    list: (signal?: AbortSignal) => request<Sensor[]>('/sensors', { signal }),
    get: (id: string, signal?: AbortSignal) => request<Sensor>(`/sensors/${enc(id)}`, { signal }),
    command: (id: string, state: boolean) =>
      request<{ ok: boolean; actuator: string; command_topic: string; payload: string }>(
        `/actuators/${enc(id)}/command`,
        { method: 'POST', body: JSON.stringify({ state }) },
      ),
    telemetry: (id: string, params?: Record<string, string>, signal?: AbortSignal) =>
      request<TelemetryPoint[]>(`/sensors/${enc(id)}/telemetry${toQueryString(params)}`, { signal }),
  },
  grows: {
    list: (signal?: AbortSignal) => request<Grow[]>('/grows', { signal }),
    get: (id: string, signal?: AbortSignal) => request<GrowDetail>(`/grows/${enc(id)}`, { signal }),
    create: (data: object) =>
      request<Grow>('/grows', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: object) =>
      request<Grow>(`/grows/${enc(id)}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request<void>(`/grows/${enc(id)}`, { method: 'DELETE' }),
    addPhase: (growId: string, data: object) =>
      request<ProtocolPhase>(`/grows/${enc(growId)}/phases`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    updatePhase: (growId: string, phaseId: string, data: object) =>
      request<ProtocolPhase>(`/grows/${enc(growId)}/phases/${enc(phaseId)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    deletePhase: (growId: string, phaseId: string) =>
      request<void>(`/grows/${enc(growId)}/phases/${enc(phaseId)}`, { method: 'DELETE' }),
    addTemplate: (growId: string, phaseId: string, data: object) =>
      request<TimepointTemplate>(`/grows/${enc(growId)}/phases/${enc(phaseId)}/templates`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    updateTemplate: (growId: string, templateId: string, data: object) =>
      request<TimepointTemplate>(`/grows/${enc(growId)}/templates/${enc(templateId)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    deleteTemplate: (growId: string, templateId: string) =>
      request<void>(`/grows/${enc(growId)}/templates/${enc(templateId)}`, { method: 'DELETE' }),
    generateTimepoints: (growId: string, opts?: object) =>
      request<{ generated: number; timepoints?: Timepoint[] }>(
        `/grows/${enc(growId)}/generate-timepoints`,
        { method: 'POST', body: JSON.stringify(opts || {}) },
      ),
    defaultProtocol: (growId: string, opts?: { force?: boolean }) =>
      request<{ phases?: ProtocolPhase[]; templates?: TimepointTemplate[]; ok?: boolean }>(
        `/grows/${enc(growId)}/default-protocol`,
        { method: 'POST', body: JSON.stringify(opts || {}) },
      ),
  },
  timepoints: {
    list: (params?: Record<string, string>, signal?: AbortSignal) =>
      request<Timepoint[]>(`/timepoints${toQueryString(params)}`, { signal }),
    get: (id: string, signal?: AbortSignal) =>
      request<TimepointDetail>(`/timepoints/${enc(id)}`, { signal }),
    create: (data: object) =>
      request<Timepoint>('/timepoints', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: object) =>
      request<Timepoint>(`/timepoints/${enc(id)}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request<void>(`/timepoints/${enc(id)}`, { method: 'DELETE' }),
    addData: (id: string, data: object) =>
      request<TimepointData[]>(`/timepoints/${enc(id)}/data`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
  },
  media: {
    list: (params?: Record<string, string>, signal?: AbortSignal) =>
      request<Media[]>(`/media${toQueryString(params)}`, { signal }),
    upload: (
      files: FileList | File[],
      meta?: Record<string, string | undefined>,
      signal?: AbortSignal,
    ) => {
      const form = new FormData();
      Array.from(files).forEach((file) => form.append('files', file));
      if (meta) {
        Object.entries(meta).forEach(([key, value]) => {
          if (value !== undefined && value !== null && value !== '') {
            form.append(key, value);
          }
        });
      }
      return request<Media[]>('/media/upload', { method: 'POST', body: form, signal });
    },
    delete: (id: string) => request<void>(`/media/${enc(id)}`, { method: 'DELETE' }),
    fileUrl: (id: string) => `${API_BASE}/media/${enc(id)}/file`,
    presignedUrl: (id: string) => request<{ url: string }>(`/media/${enc(id)}/url`),
  },
  cameras: {
    list: (signal?: AbortSignal) => request<Camera[]>('/cameras', { signal }),
    create: (data: object) =>
      request<Camera>('/cameras', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: object) =>
      request<Camera>(`/cameras/${enc(id)}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request<void>(`/cameras/${enc(id)}`, { method: 'DELETE' }),
    schedules: (cameraId: string, signal?: AbortSignal) =>
      request<CaptureSchedule[]>(`/cameras/${enc(cameraId)}/schedules`, { signal }),
    createSchedule: (cameraId: string, data: object) =>
      request<CaptureSchedule>(`/cameras/${enc(cameraId)}/schedules`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    updateSchedule: (scheduleId: string, data: object) =>
      request<CaptureSchedule>(`/cameras/schedules/${enc(scheduleId)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    deleteSchedule: (scheduleId: string) =>
      request<void>(`/cameras/schedules/${enc(scheduleId)}`, { method: 'DELETE' }),
  },
  analytics: {
    grow: (growId: string, params?: Record<string, string>, signal?: AbortSignal) =>
      request<AnalyticsGrowResponse>(
        `/analytics/grow/${enc(growId)}${toQueryString(params)}`,
        { signal },
      ),
    history: (params?: Record<string, string>, signal?: AbortSignal) =>
      request<AnalyticsHistoryResponse>(`/analytics/history${toQueryString(params)}`, { signal }),
  },
  exports: {
    list: (signal?: AbortSignal) => request<ExportJob[]>('/exports', { signal }),
    create: (data: object) =>
      request<ExportJob>('/exports', { method: 'POST', body: JSON.stringify(data) }),
    downloadUrl: (id: string) => request<{ url: string }>(`/exports/${enc(id)}/download`),
    fileUrl: (id: string) => `${API_BASE}/exports/${enc(id)}/file`,
  },
  automations: {
    list: (signal?: AbortSignal) => request<Automation[]>('/automations', { signal }),
    get: (id: string, signal?: AbortSignal) =>
      request<Automation>(`/automations/${enc(id)}`, { signal }),
    create: (data: object) =>
      request<Automation>('/automations', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: object) =>
      request<Automation>(`/automations/${enc(id)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    delete: (id: string) => request<void>(`/automations/${enc(id)}`, { method: 'DELETE' }),
  },
  schedules: {
    list: (params?: Record<string, string>, signal?: AbortSignal) =>
      request<ActuatorSchedule[]>(`/schedules${toQueryString(params)}`, { signal }),
    get: (id: string, signal?: AbortSignal) =>
      request<ActuatorSchedule>(`/schedules/${enc(id)}`, { signal }),
    create: (data: object) =>
      request<ActuatorSchedule>('/schedules', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: object) =>
      request<ActuatorSchedule>(`/schedules/${enc(id)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    delete: (id: string) => request<void>(`/schedules/${enc(id)}`, { method: 'DELETE' }),
    toggle: (id: string) =>
      request<{ id: string; enabled: number }>(`/schedules/${enc(id)}/toggle`, { method: 'POST' }),
  },
  ai: {
    status: (signal?: AbortSignal) => request<AiStatus>('/ai/status', { signal }),
    analyze: (mediaId: string, prompt: string, model?: string, conversation_id?: string) =>
      request<AiGenerateResponse>('/ai/analyze', {
        method: 'POST',
        body: JSON.stringify({
          mediaId,
          prompt,
          ...(model ? { model } : {}),
          ...(conversation_id ? { conversation_id } : {}),
        }),
      }),
    notebook: (
      growId: string,
      prompt: string,
      mode: 'analyze' | 'generate' | 'chat' = 'chat',
      model?: string,
      conversation_id?: string,
    ) =>
      request<AiGenerateResponse>('/ai/notebook', {
        method: 'POST',
        body: JSON.stringify({
          growId,
          prompt,
          mode,
          ...(model ? { model } : {}),
          ...(conversation_id ? { conversation_id } : {}),
        }),
      }),
    chat: (body: {
      message: string;
      conversation_id?: string;
      grow_id?: string;
      attachments?: { type: 'media'; id: string }[];
      model?: string;
    }) =>
      request<AiChatResponse>('/ai/chat', { method: 'POST', body: JSON.stringify(body) }),
    applyProposal: (message_id: string, proposal_index: number) =>
      request<AiApplyProposalResponse>('/ai/proposals/apply', {
        method: 'POST',
        body: JSON.stringify({ message_id, proposal_index }),
      }),
    conversations: (params?: Record<string, string>, signal?: AbortSignal) =>
      request<AiConversation[]>(`/ai/conversations${toQueryString(params)}`, { signal }),
    conversation: (id: string, signal?: AbortSignal) =>
      request<AiConversationDetail>(`/ai/conversations/${enc(id)}`, { signal }),
    deleteConversation: (id: string) =>
      request<void>(`/ai/conversations/${enc(id)}`, { method: 'DELETE' }),
    review: (timepointId: string) =>
      request<Record<string, unknown>>(`/ai/review/${enc(timepointId)}`, { method: 'POST' }),
  },
  notifications: {
    list: (params?: Record<string, string>, signal?: AbortSignal) =>
      request<Notification[]>(`/notifications${toQueryString(params)}`, { signal }),
    count: (signal?: AbortSignal) =>
      request<{ count: number }>('/notifications/count', { signal }),
    markRead: (id: string) =>
      request<{ ok: boolean }>(`/notifications/${enc(id)}/read`, { method: 'PUT' }),
    markAllRead: () => request<{ ok: boolean }>('/notifications/read-all', { method: 'PUT' }),
    dismiss: (id: string) =>
      request<{ ok: boolean }>(`/notifications/${enc(id)}/dismiss`, { method: 'PUT' }),
    dismissAll: () => request<{ ok: boolean }>('/notifications/dismiss-all', { method: 'PUT' }),
  },
  push: {
    vapidPublicKey: (signal?: AbortSignal) =>
      request<{ publicKey: string }>('/push/vapid-public-key', { signal }),
    register: (subscription: PushSubscriptionJSON) =>
      request<{ ok: boolean }>('/push/register', {
        method: 'POST',
        body: JSON.stringify({ subscription }),
      }),
    unregister: (endpoint: string) =>
      request<{ ok: boolean }>('/push/unregister', {
        method: 'DELETE',
        body: JSON.stringify({ endpoint }),
      }),
  },
};
