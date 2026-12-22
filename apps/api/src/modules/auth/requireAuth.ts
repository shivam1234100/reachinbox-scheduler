import type { MeResponse } from '@reachinbox/shared';
import type { Request, RequestHandler } from 'express';
import { forbidden, unauthorized } from '../../lib/errors.js';
import { SESSION_COOKIE, verifySession } from './session.js';
import { findSessionUser } from './sessions.repo.js';
import { toMe } from './users.repo.js';

declare global {
  // Declaration merging is the only way to add a field to Express's Request type.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by requireAuth. Read it through currentUser() so a missing user is a 401. */
      user?: MeResponse;
      /** The session row of this request, so logout can revoke exactly this one. */
      sessionId?: string;
    }
  }
}

/**
 * Verifies the session cookie, then checks the session row and loads the user in one query. Both
 * are read from Postgres on every request, so logging out, "log out everywhere", deleting a user
 * or changing a role all take effect on the very next request.
 */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  const claims = typeof token === 'string' ? await verifySession(token) : null;
  const user = claims ? await findSessionUser(claims.sessionId, claims.userId) : undefined;
  if (!claims || !user) throw unauthorized();

  req.user = toMe(user);
  req.sessionId = claims.sessionId;
  next();
};

/** Use after requireAuth. Only admins pass: the queue dashboard and the metrics. */
export const requireAdmin: RequestHandler = (req, _res, next) => {
  if (currentUser(req).role !== 'admin') throw forbidden('Only admins can open this');
  next();
};

export function currentUser(req: Request): MeResponse {
  if (!req.user) throw unauthorized();
  return req.user;
}
