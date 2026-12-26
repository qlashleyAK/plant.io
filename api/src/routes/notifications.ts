import { Router, Request, Response } from 'express';
import { getDb } from '../database';
import { parseLimit } from '../utils/validation';

const router = Router();

interface CountRow {
  count: number;
}

router.get('/', (req: Request, res: Response) => {
  const db = getDb();
  const { unread_only, limit } = req.query;

  let query = 'SELECT * FROM notifications WHERE dismissed = 0';
  if (unread_only === 'true' || unread_only === '1') {
    query += ' AND read = 0';
  }
  query += ' ORDER BY created_at DESC LIMIT ?';

  const parsedLimit = parseLimit(limit, 50, 500);
  const rows = db.prepare(query).all(parsedLimit);
  res.json(rows);
});

router.get('/count', (_req: Request, res: Response) => {
  const db = getDb();
  const result = db
    .prepare('SELECT COUNT(*) as count FROM notifications WHERE read = 0 AND dismissed = 0')
    .get() as CountRow | undefined;
  res.json({ count: result?.count ?? 0 });
});

router.put('/read-all', (_req: Request, res: Response) => {
  const db = getDb();
  db.prepare('UPDATE notifications SET read = 1 WHERE read = 0').run();
  res.json({ ok: true });
});

router.put('/dismiss-all', (_req: Request, res: Response) => {
  const db = getDb();
  db.prepare('UPDATE notifications SET dismissed = 1, read = 1 WHERE dismissed = 0').run();
  res.json({ ok: true });
});

router.put('/:id/read', (req: Request, res: Response) => {
  const db = getDb();
  const result = db.prepare('UPDATE notifications SET read = 1 WHERE id = ?').run(req.params.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Notification not found' });
    return;
  }
  res.json({ ok: true });
});

router.put('/:id/dismiss', (req: Request, res: Response) => {
  const db = getDb();
  const result = db
    .prepare('UPDATE notifications SET dismissed = 1, read = 1 WHERE id = ?')
    .run(req.params.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Notification not found' });
    return;
  }
  res.json({ ok: true });
});

router.delete('/:id', (req: Request, res: Response) => {
  const db = getDb();
  const result = db.prepare('DELETE FROM notifications WHERE id = ?').run(req.params.id);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Notification not found' });
    return;
  }
  res.status(204).send();
});

export default router;
