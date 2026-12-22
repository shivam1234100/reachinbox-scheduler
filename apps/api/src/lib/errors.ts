import type { ApiError } from '@reachinbox/shared';

/** An error that is safe to show to API clients. Anything else becomes a generic 500. */
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const notFound = (message = 'Not found'): AppError =>
  new AppError(404, 'NOT_FOUND', message);
export const unauthorized = (message = 'Authentication required'): AppError =>
  new AppError(401, 'UNAUTHORIZED', message);
export const forbidden = (message = 'You do not have access to this'): AppError =>
  new AppError(403, 'FORBIDDEN', message);
export const validationError = (details: unknown, message = 'Invalid request'): AppError =>
  new AppError(400, 'VALIDATION_ERROR', message, details);

/**
 * A readable one-line reason for logs. Some errors have an empty message, for example the
 * AggregateError Node raises when a connection is refused on both ::1 and 127.0.0.1.
 */
export function describeError(err: unknown): string {
  if (err instanceof AggregateError && err.errors.length > 0) return describeError(err.errors[0]);
  // drizzle wraps database errors as "Failed query: <sql> params: <values>" and puts the real
  // reason (for example a unique violation) in `cause`. The SQL and values are noise, or worse.
  if (err instanceof Error && err.message.startsWith('Failed query:') && err.cause) {
    return describeError(err.cause);
  }
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    if (!err.message) return code ?? err.name;
    return code && !err.message.includes(code) ? `${code}: ${err.message}` : err.message;
  }
  return String(err);
}

/** The one error body shape every endpoint uses. */
export function toErrorBody(code: string, message: string, details?: unknown): ApiError {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}
