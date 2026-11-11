import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { ZodError } from 'zod';
import { env } from './config/env.js';
import { AppError, notFound, toErrorBody } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { authRouter } from './modules/auth/routes.js';
import { healthRouter } from './modules/health/routes.js';

/** Errors raised by Express middleware such as the JSON body parser (http-errors style). */
interface HttpLikeError extends Error {
  status?: number;
  type?: string;
  expose?: boolean;
}

const isHttpLikeError = (err: unknown): err is HttpLikeError =>
  err instanceof Error &&
  typeof (err as HttpLikeError).status === 'number' &&
  (err as HttpLikeError).expose === true;

function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(notFound(`${req.method} ${req.path} does not exist`));
}

// Express recognises error middleware by its four-argument signature, so `_next` must stay.
function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ZodError) {
    res.status(400).json(toErrorBody('VALIDATION_ERROR', 'Invalid request', err.issues));
  } else if (err instanceof AppError) {
    res.status(err.status).json(toErrorBody(err.code, err.message, err.details));
  } else if (isHttpLikeError(err)) {
    const codes: Record<string, string> = {
      'entity.parse.failed': 'INVALID_JSON',
      'entity.too.large': 'PAYLOAD_TOO_LARGE',
    };
    res
      .status(err.status ?? 400)
      .json(toErrorBody(codes[err.type ?? ''] ?? 'BAD_REQUEST', err.message));
  } else {
    req.log.error({ err }, 'unhandled error');
    res.status(500).json(toErrorBody('INTERNAL_ERROR', 'Something went wrong'));
  }
}

export function createApp(): Express {
  const app = express();

  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === '/health' },
      // Lean request logs. The query string is dropped because OAuth callbacks carry
      // single-use `code` and `state` values there. Headers are never logged.
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: req.url?.split('?')[0] }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );
  app.use(helmet());
  app.use(cors({ origin: new URL(env.FRONTEND_URL).origin, credentials: true }));
  app.use(express.json());
  app.use(cookieParser(env.SESSION_SECRET));

  app.use(healthRouter);
  app.use('/api/auth', authRouter);
  // Later phases mount here: the rest of /api (behind requireAuth), Bull Board.

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
