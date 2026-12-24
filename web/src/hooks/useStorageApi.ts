const API_BASE = import.meta.env.VITE_API_URL || '/api';

export interface DataPolicy {
  telemetry_retention_days: number;
  media_retention_days: number;
  disk_warning_percent: number;
  disk_critical_percent: number;
  auto_prune_enabled: boolean;
  preserve_active_grow_media: boolean;
}

export interface StorageStatus {
  filesystem: {
    total_bytes: number;
    free_bytes: number;
    used_bytes: number;
    used_percent: number;
    level: 'ok' | 'warning' | 'critical';
  };
  database: {
    main_bytes: number;
    wal_bytes: number;
    shm_bytes: number;
    telemetry_high_water: number;
  };
  media: { count: number; bytes: number };
  policy: DataPolicy;
  timestamp: string;
}

export interface PruneRequest {
  older_than_days: number;
  telemetry: boolean;
  media: boolean;
  preserve_active_grow_media: boolean;
  dry_run: boolean;
  confirm?: 'PRUNE';
}

export interface PruneResult {
  dry_run: boolean;
  cutoff: string;
  telemetry_rows: number;
  media_rows: number;
  media_bytes: number;
  media_failures?: Array<{ id: string; error: string }>;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (response.status === 401) {
    window.location.href = '/login.html';
    throw new Error('Not authenticated');
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({ error: response.statusText }));
    throw new Error(body.error || response.statusText);
  }
  return response.json();
}

export const storageApi = {
  status: () => request<StorageStatus>('/system/storage'),
  policy: () => request<DataPolicy>('/system/data-policy'),
  updatePolicy: (policy: DataPolicy) => request<DataPolicy>('/system/data-policy', {
    method: 'PUT',
    body: JSON.stringify(policy),
  }),
  prune: (options: PruneRequest) => request<PruneResult>('/system/prune', {
    method: 'POST',
    body: JSON.stringify(options),
  }),
  compact: () => request<{ reclaimed_bytes: number }>('/system/compact', {
    method: 'POST',
    body: JSON.stringify({ confirm: 'COMPACT' }),
  }),
};
