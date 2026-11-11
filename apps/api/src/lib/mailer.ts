import nodemailer, { type SentMessageInfo } from 'nodemailer';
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

/** One pooled SMTP transport per sender (spec 8.4: pool: true, maxConnections: 2). */
export const smtpTransportFactory: TransportFactory = (sender) =>
  nodemailer.createTransport({
    host: sender.smtpHost,
    port: sender.smtpPort,
    secure: sender.smtpSecure,
    auth: { user: sender.smtpUser, pass: decrypt(sender.smtpPassEnc) },
    pool: true,
    maxConnections: 2,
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
  if (typeof err !== 'object' || err === null) return false;
  const { responseCode, code } = err as { responseCode?: unknown; code?: unknown };
  if (typeof responseCode === 'number' && responseCode >= 500 && responseCode < 600) return true;
  return code === 'EAUTH' || code === 'EENVELOPE';
}
