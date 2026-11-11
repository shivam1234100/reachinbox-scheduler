import type { MeResponse } from '@reachinbox/shared';
import type { Request, RequestHandler } from 'express';
import { unauthorized } from '../../lib/errors.js';
import { SESSION_COOKIE, verifySession } from './session.js';
import { findUserById, toMe } from './users.repo.js';

declare global {
  // Declaration merging is the only way to add a field to Express's Request type.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by requireAuth. Read it through currentUser() so a missing user is a 401. */
      user?: MeResponse;
    }
  }
}

/**
 * Verifies the session cookie and loads the user. The user is read from Postgres on every
 * request, so deleting a user ends their session immediately.
 */
export const requireAuth: RequestHandler = async (req, _res, next) => {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  const userId = typeof token === 'string' ? await verifySession(token) : null;
  const user = userId ? await findUserById(userId) : undefined;
  if (!user) throw unauthorized();

  req.user = toMe(user);
  next();
};

export function currentUser(req: Request): MeResponse {
  if (!req.user) throw unauthorized();
  return req.user;
}
