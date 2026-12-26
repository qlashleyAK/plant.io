import { Request, Response, NextFunction, ErrorRequestHandler } from 'express';
import multer from 'multer';

export class HttpError extends Error {
  public readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

interface SqliteLikeError extends Error {
  code?: string;
}

interface BodyParserSyntaxError extends SyntaxError {
  status?: number;
  statusCode?: number;
  body?: unknown;
}

function isMalformedJsonError(err: unknown): err is BodyParserSyntaxError {
  if (!(err instanceof SyntaxError)) return false;
  const candidate = err as BodyParserSyntaxError;
  return (candidate.status === 400 || candidate.statusCode === 400) && 'body' in candidate;
}

function isSqliteError(err: unknown): err is SqliteLikeError {
  if (!(err instanceof Error)) return false;
  const code = (err as SqliteLikeError).code;
  return err.name === 'SqliteError' || (typeof code === 'string' && code.startsWith('SQLITE_'));
}

/**
 * Centralized Express 4 error middleware returning sanitized JSON errors without leaking stack traces.
 */
export const errorHandler: ErrorRequestHandler = (
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof HttpError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }

  if (isMalformedJsonError(err)) {
    res.status(400).json({ error: 'Malformed JSON in request body' });
    return;
  }

  if (err instanceof multer.MulterError || (err instanceof Error && err.name === 'MulterError')) {
    const multerCode = (err as multer.MulterError).code;
    if (multerCode === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: 'Uploaded file exceeds maximum allowed size' });
      return;
    }
    res.status(400).json({ error: err.message || 'Invalid file upload' });
    return;
  }

  if (isSqliteError(err)) {
    const code = err.code || '';
    if (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
      res.status(409).json({ error: 'Resource already exists' });
      return;
    }
    if (code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
      res.status(400).json({ error: 'Referenced resource does not exist' });
      return;
    }
    if (code.startsWith('SQLITE_CONSTRAINT')) {
      res.status(400).json({ error: 'Request violates a data constraint' });
      return;
    }
    if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED') {
      res.status(503).json({ error: 'Database is temporarily busy; please retry' });
      return;
    }
  }

  console.error('[API] Unhandled error:', err);
  const isProd = process.env.NODE_ENV === 'production';
  const message =
    !isProd && err instanceof Error && err.message
      ? err.message
      : 'Internal server error';
  res.status(500).json({ error: message });
};
