import { request } from './useApi';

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

export const storageApi = {
  status: (signal?: AbortSignal) => request<StorageStatus>('/system/storage', { signal }),
  policy: (signal?: AbortSignal) => request<DataPolicy>('/system/data-policy', { signal }),
  updatePolicy: (policy: DataPolicy) =>
    request<DataPolicy>('/system/data-policy', {
      method: 'PUT',
      body: JSON.stringify(policy),
    }),
  prune: (options: PruneRequest) =>
    request<PruneResult>('/system/prune', {
      method: 'POST',
      body: JSON.stringify(options),
    }),
  compact: () =>
    request<{ reclaimed_bytes: number }>('/system/compact', {
      method: 'POST',
      body: JSON.stringify({ confirm: 'COMPACT' }),
    }),
};
