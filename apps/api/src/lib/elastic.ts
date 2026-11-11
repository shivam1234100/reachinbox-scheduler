import { Client } from '@elastic/elasticsearch';
import { env } from '../config/env.js';

// The client major (9) must match the server major. The client opens no connection until used.
export const es = new Client({ node: env.ELASTICSEARCH_URL });
