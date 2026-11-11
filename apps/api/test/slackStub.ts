import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { upsertConnection } from '../src/modules/slack/repo.js';

/**
 * A local stand-in for Slack's incoming-webhook ENDPOINT only (POST a JSON message, get "ok" or an
 * error text back). It records what was posted. Slack's OAuth is never faked: that is verified
 * live against the real Slack app.
 */
export interface Reply {
  status: number;
  body: string;
}

export interface WebhookStub {
  /** Looks like a Slack webhook URL, including a secret-looking path. */
  url: string;
  requests: Array<{ path: string; body: Record<string, unknown> }>;
  reply: (next: Reply | (() => Reply)) => void;
  close: () => Promise<void>;
}

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => resolve(data));
  });

export async function startWebhookStub(
  initial: Reply = { status: 200, body: 'ok' },
): Promise<WebhookStub> {
  let reply: Reply | (() => Reply) = initial;
  const requests: WebhookStub['requests'] = [];

  const server: Server = createServer(async (req, res) => {
    const text = await readBody(req);
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* leave empty */
    }
    requests.push({ path: req.url ?? '', body });
    const answer = typeof reply === 'function' ? reply() : reply;
    res.writeHead(answer.status, { 'Content-Type': 'text/plain' });
    res.end(answer.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}/services/T0000/B0000/stub-secret-path`,
    requests,
    reply: (next) => {
      reply = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** A connection row as it looks after a successful connect, with the stub as its webhook. */
export function connectSlack(
  userId: string,
  webhookUrl: string,
  over: Partial<Parameters<typeof upsertConnection>[0]> = {},
) {
  return upsertConnection({
    userId,
    teamId: 'T0000',
    teamName: 'Acme Workspace',
    channel: '#email-alerts',
    channelId: 'C0000',
    webhookUrl,
    accessToken: 'xoxb-test-access-token-not-real',
    scope: 'incoming-webhook',
    ...over,
  });
}

/** A TCP port that nothing listens on, to simulate Slack being unreachable. */
export async function closedPortUrl(): Promise<string> {
  const stub = await startWebhookStub();
  const url = stub.url;
  await stub.close();
  return url;
}
