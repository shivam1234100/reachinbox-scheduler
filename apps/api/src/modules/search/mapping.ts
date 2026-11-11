/**
 * The `emails` index (spec section 13): one document per email, one shard, no replica (a single
 * node). `recipient` and `subject` are search_as_you_type, so a partial word or address matches
 * while it is still being typed.
 *
 * One field is added to the spec's mapping: `updatedAt`. Every write carries it as the document's
 * external version, so a slow job holding an older copy of a row can never overwrite a newer one.
 */
export const EMAILS_INDEX_BODY = {
  settings: { number_of_shards: 1, number_of_replicas: 0 },
  mappings: {
    properties: {
      id: { type: 'keyword' },
      userId: { type: 'keyword' },
      campaignId: { type: 'keyword' },
      recipient: { type: 'search_as_you_type', fields: { raw: { type: 'keyword' } } },
      subject: {
        type: 'search_as_you_type',
        fields: { raw: { type: 'keyword', ignore_above: 256 } },
      },
      body: { type: 'text' },
      senderEmail: { type: 'keyword' },
      status: { type: 'keyword' },
      scheduledAt: { type: 'date' },
      sentAt: { type: 'date' },
      createdAt: { type: 'date' },
      updatedAt: { type: 'date' },
    },
  },
} as const;
