import { Client } from '@elastic/elasticsearch';
import { env } from '../config/env.js';

// The client major (9) must match the server major. The client opens no connection until used.
// The timeout keeps a hung Elasticsearch from holding a search-index job or an API request open.
export const es = new Client({
  node: env.ELASTICSEARCH_URL,
  requestTimeout: env.ES_REQUEST_TIMEOUT_MS,
});
