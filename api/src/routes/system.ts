import { Request, Response, Router } from 'express';
import {
  compactDatabase,
  DataPolicy,
  executePrune,
  getDataPolicy,
  getStorageStatus,
  isMaintenanceRunning,
  previewPrune,
  PruneOptions,
  updateDataPolicy,
} from '../storage';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

const ALLOWED_POLICY_KEYS = new Set<keyof DataPolicy>([
  'telemetry_retention_days',
  'media_retention_days',
  'disk_warning_percent',
  'disk_critical_percent',
  'auto_prune_enabled',
  'preserve_active_grow_media',
]);

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  return raw as Record<string, unknown>;
}

function isMaintenanceLockError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return msg.includes('already in progress') || msg.includes('wal checkpoint is busy');
}

function isInsufficientSpaceError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOSPC') return true;
  return error.message.startsWith('Compaction requires at least');
}

router.get('/storage', (_req: Request, res: Response) => {
  res.json(getStorageStatus());
});

router.get('/data-policy', (_req: Request, res: Response) => {
  res.json(getDataPolicy());
});

router.put('/data-policy', (req: Request, res: Response) => {
  const body = asRecord(req.body);
  if (!body) {
    res.status(400).json({ error: 'Request body must be a JSON object' });
    return;
  }

  const unknown = Object.keys(body).filter(
    (key) => !ALLOWED_POLICY_KEYS.has(key as keyof DataPolicy),
  );
  if (unknown.length > 0) {
    res.status(400).json({ error: `Unknown settings: ${unknown.join(', ')}` });
    return;
  }

  const current = getDataPolicy();
  const next: Record<string, unknown> = { ...current, ...body };

  for (const key of ['telemetry_retention_days', 'media_retention_days'] as const) {
    const val = next[key];
    if (typeof val !== 'number' || !Number.isInteger(val) || val < 1 || val > 3650) {
      res.status(400).json({ error: `${key} must be an integer from 1 to 3650` });
      return;
    }
  }

  const warning = next.disk_warning_percent;
  if (typeof warning !== 'number' || !Number.isFinite(warning) || warning < 50 || warning > 95) {
    res.status(400).json({ error: 'disk_warning_percent must be from 50 to 95' });
    return;
  }

  const critical = next.disk_critical_percent;
  if (
    typeof critical !== 'number' ||
    !Number.isFinite(critical) ||
    critical <= warning ||
    critical > 99
  ) {
    res.status(400).json({
      error: 'disk_critical_percent must be greater than warning and at most 99',
    });
    return;
  }

  if (
    typeof next.auto_prune_enabled !== 'boolean' ||
    typeof next.preserve_active_grow_media !== 'boolean'
  ) {
    res.status(400).json({ error: 'auto-prune settings must be boolean' });
    return;
  }

  res.json(updateDataPolicy(body as Partial<DataPolicy>));
});

router.post(
  '/prune',
  asyncHandler(async (req: Request, res: Response) => {
    const body = asRecord(req.body);
    if (!body) {
      res.status(400).json({ error: 'Request body must be a JSON object' });
      return;
    }

    const olderThanDays = body.older_than_days;
    if (
      typeof olderThanDays !== 'number' ||
      !Number.isInteger(olderThanDays) ||
      olderThanDays < 1 ||
      olderThanDays > 3650
    ) {
      res.status(400).json({ error: 'older_than_days must be an integer from 1 to 3650' });
      return;
    }

    const options: PruneOptions = {
      older_than_days: olderThanDays,
      telemetry: body.telemetry === true,
      media: body.media === true,
      preserve_active_grow_media: body.preserve_active_grow_media !== false,
      dry_run: body.dry_run !== false,
    };

    if (!options.telemetry && !options.media) {
      res.status(400).json({ error: 'Select telemetry, media, or both' });
      return;
    }

    if (!options.dry_run && body.confirm !== 'PRUNE') {
      res.status(400).json({ error: 'Set confirm to PRUNE before deleting data' });
      return;
    }

    if (!options.dry_run && isMaintenanceRunning()) {
      res.status(409).json({
        error: 'Another storage maintenance operation is already in progress',
      });
      return;
    }

    try {
      const result = options.dry_run ? previewPrune(options) : await executePrune(options);
      res.json(result);
    } catch (error) {
      if (isMaintenanceLockError(error)) {
        res.status(409).json({
          error:
            error instanceof Error
              ? error.message
              : 'Another storage maintenance operation is already in progress',
        });
        return;
      }
      if (isInsufficientSpaceError(error)) {
        res.status(507).json({
          error: error instanceof Error ? error.message : 'Insufficient storage space',
        });
        return;
      }
      throw error;
    }
  }),
);

router.post('/compact', (req: Request, res: Response) => {
  const body = asRecord(req.body);
  if (!body || body.confirm !== 'COMPACT') {
    res.status(400).json({ error: 'Set confirm to COMPACT before compacting the database' });
    return;
  }

  if (isMaintenanceRunning()) {
    res.status(409).json({
      error: 'Another storage maintenance operation is already in progress',
    });
    return;
  }

  try {
    res.json(compactDatabase());
  } catch (error) {
    if (isMaintenanceLockError(error)) {
      res.status(409).json({
        error:
          error instanceof Error
            ? error.message
            : 'Another storage maintenance operation is already in progress',
      });
      return;
    }
    if (isInsufficientSpaceError(error)) {
      res.status(507).json({
        error:
          error instanceof Error
            ? error.message
            : 'Insufficient storage space for database compaction',
      });
      return;
    }
    throw error;
  }
});

export default router;
