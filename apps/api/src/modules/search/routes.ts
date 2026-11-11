import { tabSchema } from '@reachinbox/shared';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { currentUser } from '../auth/requireAuth.js';
import { searchEmails } from './service.js';

const querySchema = z.object({
  q: z
    .string()
    .trim()
    .min(1, 'q is required')
    .max(env.SEARCH_MAX_QUERY_LENGTH, `q may be at most ${env.SEARCH_MAX_QUERY_LENGTH} characters`),
  tab: tabSchema.default('scheduled'),
  page: z.coerce.number().int().min(1).default(1),
  size: z.coerce
    .number()
    .int()
    .min(1)
    .max(env.SEARCH_MAX_PAGE_SIZE)
    .default(env.SEARCH_DEFAULT_PAGE_SIZE),
});

/** Mounted at /api/emails, before the id routes, so "search" is never read as an email id. */
export const searchRouter = Router();

searchRouter.get('/search', async (req, res) => {
  const query = querySchema.parse(req.query);
  res.json(await searchEmails({ ...query, userId: currentUser(req).id }));
});
