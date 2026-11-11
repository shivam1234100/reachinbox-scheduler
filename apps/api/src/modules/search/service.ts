import { errors, type Client } from '@elastic/elasticsearch';
import type { SearchHighlights, SearchHit, SearchResponse } from '@reachinbox/shared';
import { TAB_STATUSES } from '@reachinbox/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { Tab } from '@reachinbox/shared';
import { env } from '../../config/env.js';
import { db } from '../../db/client.js';
import { campaigns, emails, senders } from '../../db/schema.js';
import { es } from '../../lib/elastic.js';
import { AppError, describeError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { toEmailRow } from '../emails/mapper.js';
import { emailRowColumns } from '../emails/queries.js';
import { ensureEmailsIndex } from './indexAdmin.js';

export interface SearchParams {
  userId: string;
  q: string;
  tab: Tab;
  /** Starts at 1. */
  page: number;
  size: number;
}

/** Spec section 13: partial words match on recipient and subject; the body is full-text. */
const SEARCH_FIELDS = [
  'recipient',
  'recipient._2gram',
  'recipient._3gram',
  'subject^2',
  'subject._2gram',
  'subject._3gram',
  'body',
];

export function buildSearchBody(params: SearchParams) {
  return {
    from: (params.page - 1) * params.size,
    size: params.size,
    track_total_hits: true,
    // The ids are enough: the rows themselves come from Postgres (see searchEmails).
    _source: false,
    query: {
      bool: {
        // Filters do not affect the score and are cached. userId is what keeps users apart.
        filter: [
          { term: { userId: params.userId } },
          { terms: { status: [...TAB_STATUSES[params.tab]] } },
        ],
        must: [
          {
            multi_match: {
              query: params.q,
              type: 'bool_prefix' as const,
              fields: SEARCH_FIELDS,
              // Every word must be found (the last one may still be half typed), so adding a
              // word narrows the list instead of widening it.
              operator: 'and' as const,
            },
          },
        ],
      },
    },
    // Best match first, then by time (soonest first on Scheduled, latest first on Sent). The id
    // is a final tie-breaker so pages never repeat or skip a row.
    sort: [
      '_score',
      { scheduledAt: params.tab === 'scheduled' ? 'asc' : 'desc' },
      { id: 'asc' },
    ] as Array<'_score' | Record<string, 'asc' | 'desc'>>,
    highlight: {
      pre_tags: ['<mark>'],
      post_tags: ['</mark>'],
      // Escapes the text itself, so only our <mark> tags are markup.
      encoder: 'html' as const,
      // The half-typed last word is matched on a hidden sub-field (recipient._index_prefix), so
      // without this the visible field would never show it as a match.
      require_field_match: false,
      fields: {
        recipient: { number_of_fragments: 0 },
        subject: { number_of_fragments: 0 },
        body: { number_of_fragments: 1, fragment_size: 160 },
      },
    },
  };
}

/** Transport problems and overloaded/failing nodes become a clear 503. */
function isUnavailable(err: unknown): boolean {
  if (err instanceof errors.ResponseError) {
    const status = err.statusCode ?? 0;
    return status === 429 || status >= 500;
  }
  return err instanceof errors.ConnectionError || err instanceof errors.TimeoutError;
}

const isIndexMissing = (err: unknown): boolean =>
  err instanceof errors.ResponseError && err.statusCode === 404;

async function runSearch(client: Client, params: SearchParams) {
  return client.search({ index: env.ES_EMAILS_INDEX, ...buildSearchBody(params) });
}

/**
 * GET /api/emails/search. Elasticsearch decides WHICH emails match and in what order; Postgres
 * (the source of truth) supplies what each row looks like right now. So a status that changed a
 * second ago is already correct on screen, even if the index has not caught up yet.
 */
export async function searchEmails(
  params: SearchParams,
  client: Client = es,
): Promise<SearchResponse> {
  if (params.page * params.size > env.SEARCH_MAX_RESULTS) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `Search only reaches the first ${env.SEARCH_MAX_RESULTS} results. Narrow the search instead of paging further.`,
    );
  }

  let result;
  try {
    try {
      result = await runSearch(client, params);
    } catch (err) {
      // No index yet (never created, or `es:reindex` is between its delete and its create).
      if (!isIndexMissing(err)) throw err;
      await ensureEmailsIndex(client);
      result = await runSearch(client, params);
    }
  } catch (err) {
    if (!isUnavailable(err)) throw err;
    logger.warn({ err: describeError(err) }, 'search unavailable');
    throw new AppError(
      503,
      'SEARCH_UNAVAILABLE',
      'Search is temporarily unavailable. Your emails are not affected.',
    );
  }

  const hits = result.hits.hits;
  const total =
    typeof result.hits.total === 'number' ? result.hits.total : (result.hits.total?.value ?? 0);
  const ids = hits.map((h) => h._id).filter((id): id is string => typeof id === 'string');

  // userId is checked again here as defence in depth: an index entry can never leak a row.
  const rows =
    ids.length === 0
      ? []
      : await db
          .select(emailRowColumns)
          .from(emails)
          .innerJoin(senders, eq(emails.senderId, senders.id))
          .innerJoin(campaigns, eq(emails.campaignId, campaigns.id))
          .where(and(inArray(emails.id, ids), eq(emails.userId, params.userId)));
  const byId = new Map(rows.map((r) => [r.email.id, r]));

  const items: SearchHit[] = [];
  for (const hit of hits) {
    const row = hit._id ? byId.get(hit._id) : undefined;
    if (!row) continue; // deleted since it was indexed
    items.push({
      ...toEmailRow(row),
      highlights: toHighlights(hit.highlight),
    });
  }

  return {
    items,
    total,
    page: params.page,
    size: params.size,
    totalPages: Math.ceil(total / params.size),
  };
}

function toHighlights(raw: Record<string, string[]> | undefined): SearchHighlights {
  const out: SearchHighlights = {};
  for (const field of ['recipient', 'subject', 'body'] as const) {
    const fragment = raw?.[field]?.[0];
    if (fragment) out[field] = fragment;
  }
  return out;
}
