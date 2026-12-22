import nodemailer, { type SentMessageInfo } from 'nodemailer';
import { env } from '../config/env.js';
import { decrypt } from './crypto.js';

/** The part of a sender row the mailer needs. */
export interface SmtpSender {
  id: string;
  label: string;
  email: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  /** AES-256-GCM ciphertext. Decrypted only when a transport is built. */
  smtpPassEnc: string;
}

export interface MailMessage {
  from: { name: string; address: string };
  to: string;
  subject: string;
  text: string;
  html: string;
  messageId: string;
  headers: Record<string, string>;
}

/** What nodemailer's Transporter offers that we use. Tests supply a no-network transport. */
export interface MailTransport {
  sendMail(message: MailMessage): Promise<SentMessageInfo>;
  close(): void;
}

export interface SendResult {
  messageId: string;
  /** Ethereal's web preview of the message, or null for transports that have none. */
  previewUrl: string | null;
  /** The SMTP server's acceptance line, kept in send_log as proof. */
  response: string | null;
}

export interface Mailer {
  send(sender: SmtpSender, message: Omit<MailMessage, 'from'>): Promise<SendResult>;
  /** Closes every pooled connection. */
  close(): void;
}

export type TransportFactory = (sender: SmtpSender) => MailTransport;

/** Setting up a connection (TCP, greeting) should take seconds; past this it is a failure. */
const SMTP_SETUP_TIMEOUT_MS = 10_000;

/**
 * One pooled SMTP transport per sender (spec 8.4: pool: true, maxConnections: 2). The timeouts
 * are explicit (nodemailer's socket default is 10 minutes) so a hung server cannot hold the
 * sender's send turn for long.
 */
export const smtpTransportFactory: TransportFactory = (sender) =>
  nodemailer.createTransport({
    host: sender.smtpHost,
    port: sender.smtpPort,
    secure: sender.smtpSecure,
    auth: { user: sender.smtpUser, pass: decrypt(sender.smtpPassEnc) },
    pool: true,
    maxConnections: 2,
    connectionTimeout: SMTP_SETUP_TIMEOUT_MS,
    greetingTimeout: SMTP_SETUP_TIMEOUT_MS,
    socketTimeout: env.SMTP_SOCKET_TIMEOUT_MS,
  });

export function createMailer(factory: TransportFactory = smtpTransportFactory): Mailer {
  // Cached transporters are the only in-memory state that is allowed (spec 8.4).
  const cache = new Map<string, { fingerprint: string; transport: MailTransport }>();

  function transportFor(sender: SmtpSender): MailTransport {
    // A changed host, port or password builds a fresh transport instead of reusing a stale one.
    const fingerprint = [
      sender.smtpHost,
      sender.smtpPort,
      sender.smtpSecure,
      sender.smtpUser,
      sender.smtpPassEnc,
    ].join('|');
    const cached = cache.get(sender.id);
    if (cached?.fingerprint === fingerprint) return cached.transport;

    cached?.transport.close();
    const transport = factory(sender);
    cache.set(sender.id, { fingerprint, transport });
    return transport;
  }

  return {
    async send(sender, message) {
      const info = await transportFor(sender).sendMail({
        ...message,
        from: { name: sender.label, address: sender.email },
      });
      const previewUrl = nodemailer.getTestMessageUrl(info);
      return {
        messageId: info.messageId,
        previewUrl: previewUrl || null,
        response: typeof info.response === 'string' ? info.response : null,
      };
    },

    close() {
      for (const { transport } of cache.values()) transport.close();
      cache.clear();
    },
  };
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Plain text to safe HTML: everything escaped, line breaks kept. */
export function toHtml(body: string): string {
  const escaped = body.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
  return `<div>${escaped.replace(/\r?\n/g, '<br>\n')}</div>`;
}

export interface OutgoingEmail {
  id: string;
  recipient: string;
  subject: string;
  body: string;
}

/**
 * The message for one email row. The Message-ID is derived from the email id, so a retry
 * after a crash carries the same ID and real providers can deduplicate it.
 */
export function buildMessage(email: OutgoingEmail): Omit<MailMessage, 'from'> {
  return {
    to: email.recipient,
    subject: email.subject,
    text: email.body,
    html: toHtml(email.body),
    messageId: `<${email.id}@reachinbox.local>`,
    headers: { 'X-Email-Id': email.id },
  };
}

/**
 * SMTP failures that retrying cannot fix: a 5xx reply, rejected credentials or an invalid
 * envelope. Network errors and 4xx replies are transient and get retried with backoff.
 */
export function isPermanentSmtpError(err: unknown): boolean {
  return classifySmtpError(err) === 'permanent';
}

/** Codes of errors that happen before the server could have received the message. */
const NOT_DELIVERED_CODES = new Set(['EAUTH', 'EENVELOPE', 'EDNS', 'ESTREAM', 'EMESSAGE', 'ETLS']);
/** Setup timeouts: the connection never got far enough to carry the message. */
const SETUP_TIMEOUTS = new Set(['CONNECTION_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT']);
/** Socket errors that mean we never reached the server at all. */
const UNREACHABLE = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EADDRNOTAVAIL',
]);

/**
 * What an SMTP error says about delivery:
 *   permanent  the server answered 5xx, or the request was invalid (EAUTH, EENVELOPE): do not retry
 *   transient  certainly NOT delivered (a 4xx answer, or we never reached the server): retry
 *   uncertain  the conversation broke with no answer (socket timeout, connection reset or
 *              closed mid-session). The server may already have accepted the message, so a retry
 *              could send it twice. The worker holds these for an operator instead.
 * The rule leans safe: a reset that really happened before DATA is also held, which costs a
 * manual decision but can never cost a duplicate.
 */
export type SmtpErrorClass = 'permanent' | 'transient' | 'uncertain';

export function classifySmtpError(err: unknown): SmtpErrorClass {
  if (typeof err !== 'object' || err === null) return 'transient';
  const { responseCode, code, timeoutType, originalCode } = err as {
    responseCode?: unknown;
    code?: unknown;
    timeoutType?: unknown;
    originalCode?: unknown;
  };
  if (typeof responseCode === 'number') {
    return responseCode >= 500 && responseCode < 600 ? 'permanent' : 'transient';
  }
  if (code === 'EAUTH' || code === 'EENVELOPE') return 'permanent';
  if (typeof code === 'string' && NOT_DELIVERED_CODES.has(code)) return 'transient';
  if (code === 'ETIMEDOUT') {
    return typeof timeoutType === 'string' && SETUP_TIMEOUTS.has(timeoutType)
      ? 'transient'
      : 'uncertain';
  }
  if (code === 'ESOCKET' || code === 'ECONNECTION') {
    return typeof originalCode === 'string' && UNREACHABLE.has(originalCode)
      ? 'transient'
      : 'uncertain';
  }
  // Anything else (a bug, an unexpected throw) is not an SMTP outcome: retry as before.
  return 'transient';
}
