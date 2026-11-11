import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, {
  Router,
  type Express,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { ZodError } from 'zod';
import { env } from './config/env.js';
import { createBoardRouter } from './lib/bullBoard.js';
import { redis } from './lib/redis.js';
import { AppError, notFound, toErrorBody } from './lib/errors.js';
import { logger } from './lib/logger.js';
import { authRouter } from './modules/auth/routes.js';
import { requireAuth } from './modules/auth/requireAuth.js';
import { campaignsRouter } from './modules/campaigns/routes.js';
import { emailsRouter } from './modules/emails/routes.js';
import { configRouter } from './modules/config/routes.js';
import { healthRouter } from './modules/health/routes.js';
import { sendersRouter } from './modules/senders/routes.js';
import type { SlackApi } from './modules/slack/oauth.js';
import { createSlackRouters } from './modules/slack/routes.js';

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

/**
 * Bull Board is a page people open in a browser, so an unauthenticated visit goes to the login
 * page instead of showing a JSON error. API-style requests still get the 401 JSON.
 */
const boardAuth: RequestHandler = async (req, res, next) => {
  try {
    await requireAuth(req, res, next);
  } catch (err) {
    if (err instanceof AppError && err.status === 401 && req.accepts(['json', 'html']) === 'html') {
      res.redirect(new URL('/login', env.FRONTEND_URL).toString());
      return;
    }
    next(err);
  }
};

export interface AppOptions {
  /** Replaces the calls to Slack's API (only auth.revoke is ever replaced in tests). */
  slackApi?: SlackApi;
  /** Replaces fetch for Slack webhook posts. */
  slackFetch?: typeof fetch;
}

export function createApp(options: AppOptions = {}): Express {
  const app = express();
  const slack = createSlackRouters({ redis, api: options.slackApi, fetchImpl: options.slackFetch });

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
  app.use(cookieParser(env.SESSION_SECRET));

  // Bull Board, behind login. It ships its own scripts and styles, which helmet's default
  // Content-Security-Policy would block (its `upgrade-insecure-requests` also breaks plain
  // http://localhost in Safari), so the board gets helmet without the CSP.
  app.use(
    env.BULL_BOARD_PATH,
    helmet({ contentSecurityPolicy: false }),
    boardAuth,
    createBoardRouter(),
  );

  app.use(helmet());
  app.use(cors({ origin: new URL(env.FRONTEND_URL).origin, credentials: true }));
  app.use(express.json({ limit: env.REQUEST_BODY_LIMIT }));

  app.use(healthRouter);
  app.use('/api/auth', authRouter); // public: it starts and finishes the login itself
  // Slack redirects here through ngrok with no session cookie. The OAuth state identifies the user.
  app.use('/api/integrations/slack', slack.publicRouter);

  // Everything else under /api needs a session.
  const api = Router();
  api.use(requireAuth);
  api.use('/config', configRouter);
  api.use('/senders', sendersRouter);
  api.use('/campaigns', campaignsRouter);
  api.use('/emails', emailsRouter);
  api.use('/integrations/slack', slack.privateRouter);
  app.use('/api', api);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
