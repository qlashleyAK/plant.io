import { useAuthStore } from './useAuth';
import { getServerUrl, resetBaseUrlCache } from '../config';
import type {
  ActuatorCommandResponse,
  ActuatorSchedule,
  AnalyticsHistoryResponse,
  Automation,
  Camera,
  ExportJob,
  GenerateTimepointsResponse,
  Grow,
  GrowDetail,
  HealthStatus,
  Media,
  Notification,
  OkResponse,
  Phase,
  ScheduleToggleResponse,
  Sensor,
  TelemetryPoint,
  Timepoint,
  TimepointDataEntry,
  TimepointDetail,
} from '../types';

export { resetBaseUrlCache };

const DEFAULT_TIMEOUT_MS = 15_000;

interface ReactNativeFormDataFile {
  uri: string;
  name: string;
  type: string;
}

interface RequestOptions extends RequestInit {
  timeoutMs?: number;
}

async function getBaseUrl(): Promise<string> {
  const serverUrl = await getServerUrl();
  if (!serverUrl) {
    throw new Error('Server URL is not configured');
  }
  return `${serverUrl}/api`;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const externalSignal = init.signal;
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) {
      throw new Error('Request timed out');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

async function parseErrorMessage(res: Response): Promise<string> {
  const fallback = res.statusText || `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { error?: unknown } | null;
    if (body && typeof body.error === 'string' && body.error.trim()) {
      return body.error;
    }
  } catch {
    // Response body is not valid JSON
  }
  return fallback;
}

async function request<T>(path: string, options?: RequestOptions): Promise<T> {
  const base = await getBaseUrl();
  const token = useAuthStore.getState().token;
  const { timeoutMs, headers: optionHeaders, ...restOptions } = options || {};

  const baseHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  const mergedHeaders: Record<string, string> = {
    ...baseHeaders,
    ...(optionHeaders && !(optionHeaders instanceof Headers) && !Array.isArray(optionHeaders)
      ? optionHeaders
      : {}),
  };

  const res = await fetchWithTimeout(
    `${base}${path}`,
    {
      ...restOptions,
      headers: mergedHeaders,
    },
    timeoutMs,
  );

  if (res.status === 401) {
    await useAuthStore.getState().logout();
    throw new Error('Not authenticated');
  }
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res));
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

async function uploadFiles(uri: string, meta?: Record<string, string>): Promise<Media[]> {
  const base = await getBaseUrl();
  const token = useAuthStore.getState().token;
  const form = new FormData();

  const filename = uri.split('/').pop() || 'photo.jpg';
  const ext = filename.split('.').pop()?.toLowerCase();
  const mimeType = ext === 'png' ? 'image/png' : ext === 'mp4' ? 'video/mp4' : 'image/jpeg';

  const filePart: ReactNativeFormDataFile = { uri, name: filename, type: mimeType };
  form.append('files', filePart as unknown as Blob);
  if (meta) {
    Object.entries(meta).forEach(([k, v]) => form.append(k, v));
  }

  const res = await fetchWithTimeout(
    `${base}/media/upload`,
    {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    },
    DEFAULT_TIMEOUT_MS,
  );

  if (res.status === 401) {
    await useAuthStore.getState().logout();
    throw new Error('Not authenticated');
  }
  if (!res.ok) {
    throw new Error(await parseErrorMessage(res));
  }

  return (await res.json()) as Media[];
}

function buildQuery(params?: Record<string, string>): string {
  if (!params) return '';
  const qs = new URLSearchParams(params).toString();
  return qs ? `?${qs}` : '';
}

function enc(segment: string): string {
  return encodeURIComponent(segment);
}

export const api = {
  sensors: {
    list: () => request<Sensor[]>('/sensors'),
    get: (id: string) => request<Sensor>(`/sensors/${enc(id)}`),
    command: (id: string, state: boolean) =>
      request<ActuatorCommandResponse>(`/actuators/${enc(id)}/command`, {
        method: 'POST',
        body: JSON.stringify({ state }),
      }),
    telemetry: (id: string, params?: Record<string, string>, signal?: AbortSignal) =>
      request<TelemetryPoint[]>(`/sensors/${enc(id)}/telemetry${buildQuery(params)}`, { signal }),
  },
  grows: {
    list: () => request<Grow[]>('/grows'),
    get: (id: string) => request<GrowDetail>(`/grows/${enc(id)}`),
    create: (data: Partial<Grow>) =>
      request<Grow>('/grows', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: Partial<Grow>) =>
      request<Grow>(`/grows/${enc(id)}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request<void>(`/grows/${enc(id)}`, { method: 'DELETE' }),
    addPhase: (growId: string, data: Partial<Phase>) =>
      request<Phase>(`/grows/${enc(growId)}/phases`, {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    updatePhase: (growId: string, phaseId: string, data: Partial<Phase>) =>
      request<Phase>(`/grows/${enc(growId)}/phases/${enc(phaseId)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    deletePhase: (growId: string, phaseId: string) =>
      request<void>(`/grows/${enc(growId)}/phases/${enc(phaseId)}`, { method: 'DELETE' }),
    generateTimepoints: (growId: string, opts?: { clear_pending?: boolean }) =>
      request<GenerateTimepointsResponse>(`/grows/${enc(growId)}/generate-timepoints`, {
        method: 'POST',
        body: JSON.stringify(opts || {}),
      }),
    defaultProtocol: (growId: string) =>
      request<GrowDetail>(`/grows/${enc(growId)}/default-protocol`, { method: 'POST' }),
  },
  timepoints: {
    list: (params?: Record<string, string>) =>
      request<Timepoint[]>(`/timepoints${buildQuery(params)}`),
    get: (id: string) => request<TimepointDetail>(`/timepoints/${enc(id)}`),
    create: (data: Partial<Timepoint>) =>
      request<Timepoint>('/timepoints', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: Partial<Timepoint>) =>
      request<Timepoint>(`/timepoints/${enc(id)}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request<void>(`/timepoints/${enc(id)}`, { method: 'DELETE' }),
    addData: (id: string, entries: TimepointDataEntry | TimepointDataEntry[]) =>
      request<TimepointDataEntry[]>(`/timepoints/${enc(id)}/data`, {
        method: 'POST',
        body: JSON.stringify(entries),
      }),
  },
  media: {
    list: (params?: Record<string, string>) => request<Media[]>(`/media${buildQuery(params)}`),
    upload: (uri: string, meta?: Record<string, string>) => uploadFiles(uri, meta),
    delete: (id: string) => request<void>(`/media/${enc(id)}`, { method: 'DELETE' }),
    fileUrl: async (id: string) => `${await getBaseUrl()}/media/${enc(id)}/file`,
    presignedUrl: (id: string) => request<{ url: string }>(`/media/${enc(id)}/url`),
  },
  cameras: {
    list: () => request<Camera[]>('/cameras'),
    create: (data: Partial<Camera>) =>
      request<Camera>('/cameras', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: Partial<Camera>) =>
      request<Camera>(`/cameras/${enc(id)}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request<void>(`/cameras/${enc(id)}`, { method: 'DELETE' }),
  },
  analytics: {
    history: (params?: Record<string, string>, signal?: AbortSignal) =>
      request<AnalyticsHistoryResponse>(`/analytics/history${buildQuery(params)}`, { signal }),
  },
  exports: {
    list: () => request<ExportJob[]>('/exports'),
    create: (data: { type: string; grow_id?: string; params?: Record<string, unknown> }) =>
      request<ExportJob>('/exports', { method: 'POST', body: JSON.stringify(data) }),
    downloadUrl: (id: string) => request<{ url: string }>(`/exports/${enc(id)}/download`),
    fileUrl: async (id: string) => `${await getBaseUrl()}/exports/${enc(id)}/file`,
  },
  automations: {
    list: () => request<Automation[]>('/automations'),
    get: (id: string) => request<Automation>(`/automations/${enc(id)}`),
    create: (data: Partial<Automation>) =>
      request<Automation>('/automations', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: Partial<Automation>) =>
      request<Automation>(`/automations/${enc(id)}`, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request<void>(`/automations/${enc(id)}`, { method: 'DELETE' }),
  },
  schedules: {
    list: (params?: Record<string, string>) =>
      request<ActuatorSchedule[]>(`/schedules${buildQuery(params)}`),
    get: (id: string) => request<ActuatorSchedule>(`/schedules/${enc(id)}`),
    create: (data: Partial<ActuatorSchedule>) =>
      request<ActuatorSchedule>('/schedules', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: Partial<ActuatorSchedule>) =>
      request<ActuatorSchedule>(`/schedules/${enc(id)}`, {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    delete: (id: string) => request<void>(`/schedules/${enc(id)}`, { method: 'DELETE' }),
    toggle: (id: string) =>
      request<ScheduleToggleResponse>(`/schedules/${enc(id)}/toggle`, { method: 'POST' }),
  },
  notifications: {
    list: (params?: Record<string, string>) =>
      request<Notification[]>(`/notifications${buildQuery(params)}`),
    count: () => request<{ count: number }>('/notifications/count'),
    markRead: (id: string) =>
      request<OkResponse>(`/notifications/${enc(id)}/read`, { method: 'PUT' }),
    markAllRead: () => request<OkResponse>('/notifications/read-all', { method: 'PUT' }),
    dismiss: (id: string) =>
      request<OkResponse>(`/notifications/${enc(id)}/dismiss`, { method: 'PUT' }),
    dismissAll: () => request<OkResponse>('/notifications/dismiss-all', { method: 'PUT' }),
  },
  push: {
    register: (token: string, platform: string) =>
      request<OkResponse>('/push/register', {
        method: 'POST',
        body: JSON.stringify({ token, platform }),
      }),
    unregister: (token: string) =>
      request<OkResponse>('/push/unregister', {
        method: 'DELETE',
        body: JSON.stringify({ token }),
      }),
  },
  health: () => request<HealthStatus>('/health'),
};
