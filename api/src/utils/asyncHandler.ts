import { Request, Response, NextFunction, RequestHandler } from 'express';

/**
 * Wraps an async or sync Express route handler so rejected promises and thrown errors
 * are forwarded cleanly to Express error-handling middleware.
 */
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    try {
      Promise.resolve(fn(req, res, next)).catch(next);
    } catch (err) {
      next(err);
    }
  };
}
