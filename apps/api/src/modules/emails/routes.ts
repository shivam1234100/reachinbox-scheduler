import { tabSchema } from '@reachinbox/shared';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { notFound } from '../../lib/errors.js';
import { currentUser } from '../auth/requireAuth.js';
import { searchRouter } from '../search/routes.js';
import { countEmails, getEmailDetail, listEmails } from './queries.js';

const listQuerySchema = z.object({
  tab: tabSchema.default('scheduled'),
  cursor: z.string().min(1).max(512).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(env.LIST_MAX_PAGE_SIZE)
    .default(env.LIST_DEFAULT_PAGE_SIZE),
});

/** Mounted at /api/emails. The fixed paths come before `/:id`, so "search" is never read as an id. */
export const emailsRouter = Router();

emailsRouter.use(searchRouter); // GET /search

emailsRouter.get('/counts', async (req, res) => {
  res.json(await countEmails(currentUser(req).id));
});

emailsRouter.get('/', async (req, res) => {
  const query = listQuerySchema.parse(req.query);
  res.json(await listEmails({ ...query, userId: currentUser(req).id }));
});

emailsRouter.get('/:id', async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  if (!id.success) throw notFound('Email not found');
  res.json(await getEmailDetail(currentUser(req).id, id.data));
});
