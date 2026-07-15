import { Request, Response, Router } from 'express';
import {
  compactDatabase,
  executePrune,
  getDataPolicy,
  getStorageStatus,
  PruneOptions,
  updateDataPolicy,
} from '../storage';

const router = Router();

router.get('/storage', (_req: Request, res: Response) => {
  try {
    res.json(getStorageStatus());
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

router.get('/data-policy', (_req: Request, res: Response) => {
  res.json(getDataPolicy());
});

router.put('/data-policy', (req: Request, res: Response) => {
  try {
    const allowed = [
      'telemetry_retention_days',
      'media_retention_days',
      'disk_warning_percent',
      'disk_critical_percent',
      'auto_prune_enabled',
      'preserve_active_grow_media',
    ];
    const unknown = Object.keys(req.body || {}).filter((key) => !allowed.includes(key));
    if (unknown.length > 0) {
      res.status(400).json({ error: `Unknown settings: ${unknown.join(', ')}` });
      return;
    }
    res.json(updateDataPolicy(req.body || {}));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

router.post('/prune', async (req: Request, res: Response) => {
  try {
    const options: PruneOptions = {
      older_than_days: Number(req.body?.older_than_days),
      telemetry: req.body?.telemetry === true,
      media: req.body?.media === true,
      preserve_active_grow_media: req.body?.preserve_active_grow_media !== false,
      dry_run: req.body?.dry_run !== false,
    };
    if (!options.dry_run && req.body?.confirm !== 'PRUNE') {
      res.status(400).json({ error: 'Set confirm to PRUNE before deleting data' });
      return;
    }
    const result = await executePrune(options);
    res.json(result);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

router.post('/compact', (_req: Request, res: Response) => {
  try {
    if (_req.body?.confirm !== 'COMPACT') {
      res.status(400).json({ error: 'Set confirm to COMPACT before compacting the database' });
      return;
    }
    res.json(compactDatabase());
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

export default router;
