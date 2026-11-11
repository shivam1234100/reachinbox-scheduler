import { createCampaignSchema } from '@reachinbox/shared';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { notFound, validationError } from '../../lib/errors.js';
import { currentUser } from '../auth/requireAuth.js';
import { createCampaign, getCampaignSummary } from './service.js';

// Built once from the server's limits. GET /api/config hands the same numbers to the web form.
const campaignSchema = createCampaignSchema({
  maxRecipients: env.MAX_RECIPIENTS_PER_CAMPAIGN,
  maxHourlyLimit: env.MAX_EMAILS_PER_HOUR_PER_SENDER,
});

const idempotencyKeySchema = z.string().trim().min(1).max(255);

export const campaignsRouter = Router();

/**
 * Header: Idempotency-Key (the frontend sends a UUID generated once per compose submission).
 * 201 for a new campaign, 200 when the key matches one that already exists.
 */
campaignsRouter.post('/', async (req, res) => {
  const user = currentUser(req);
  const input = campaignSchema.parse(req.body);

  const header = req.get('Idempotency-Key');
  let key: string | null = null;
  if (header !== undefined) {
    const parsed = idempotencyKeySchema.safeParse(header);
    if (!parsed.success) {
      throw validationError(parsed.error.issues, 'Idempotency-Key must be 1 to 255 characters');
    }
    key = parsed.data;
  }

  const result = await createCampaign(user.id, input, key);
  res.status(result.replayed ? 200 : 201).json(result.body);
});

campaignsRouter.get('/:id', async (req, res) => {
  const id = z.uuid().safeParse(req.params.id);
  const summary = id.success ? await getCampaignSummary(currentUser(req).id, id.data) : undefined;
  if (!summary) throw notFound('Campaign not found');
  res.json(summary);
});
