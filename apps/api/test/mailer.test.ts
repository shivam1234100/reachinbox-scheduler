import type { SentMessageInfo } from 'nodemailer';
import { describe, expect, it, vi } from 'vitest';
import { encrypt } from '../src/lib/crypto.js';
import {
  buildMessage,
  createMailer,
  classifySmtpError,
  isPermanentSmtpError,
  toHtml,
  type MailMessage,
  type MailTransport,
  type SmtpSender,
} from '../src/lib/mailer.js';

const sender = (over: Partial<SmtpSender> = {}): SmtpSender => ({
  id: 's1',
  label: 'Ethereal 1',
  email: 'one@ethereal.test',
  smtpHost: 'smtp.invalid',
  smtpPort: 587,
  smtpSecure: false,
  smtpUser: 'one@ethereal.test',
  smtpPassEnc: encrypt('pw'),
  ...over,
});

const message = buildMessage({
  id: 'abc',
  recipient: 'to@example.test',
  subject: 'Hi',
  body: 'Body',
});

function fakeTransport(info: Partial<SentMessageInfo> = { messageId: '<m@x>' }) {
  const sent: MailMessage[] = [];
  const close = vi.fn();
  const transport: MailTransport = {
    sendMail: async (m) => {
      sent.push(m);
      return info as SentMessageInfo;
    },
    close,
  };
  return { transport, sent, close };
}

describe('toHtml', () => {
  it('escapes markup so a body can never inject HTML', () => {
    expect(toHtml(`<script>alert("x")</script> & 'q'`)).toBe(
      '<div>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;q&#39;</div>',
    );
  });

  it('keeps line breaks', () => {
    expect(toHtml('a\nb\r\nc')).toBe('<div>a<br>\nb<br>\nc</div>');
  });
});

describe('buildMessage', () => {
  it('derives a deterministic Message-ID and tags the email id', () => {
    expect(message).toMatchObject({
      to: 'to@example.test',
      subject: 'Hi',
      text: 'Body',
      html: '<div>Body</div>',
      messageId: '<abc@reachinbox.local>',
      headers: { 'X-Email-Id': 'abc' },
    });
  });
});

describe('isPermanentSmtpError', () => {
  it.each([
    [{ responseCode: 550 }, true],
    [{ responseCode: 553 }, true],
    [{ responseCode: 599 }, true],
    [{ code: 'EAUTH' }, true],
    [{ code: 'EENVELOPE' }, true],
    [{ responseCode: 421 }, false],
    [{ responseCode: 450 }, false],
    [{ code: 'ECONNECTION' }, false],
    [{ code: 'ETIMEDOUT' }, false],
    [{ code: 'ESOCKET' }, false],
    [new Error('boom'), false],
    [null, false],
    ['string', false],
  ])('%j -> %s', (err, expected) => {
    expect(isPermanentSmtpError(err)).toBe(expected);
  });
});

describe('classifySmtpError', () => {
  it.each([
    // The server answered: we know exactly what happened.
    [{ responseCode: 550 }, 'permanent'],
    [{ responseCode: 451 }, 'transient'],
    [{ code: 'EAUTH' }, 'permanent'],
    [{ code: 'EENVELOPE' }, 'permanent'],
    // The message could not have reached the server.
    [{ code: 'ETIMEDOUT', timeoutType: 'CONNECTION_TIMEOUT' }, 'transient'],
    [{ code: 'ETIMEDOUT', timeoutType: 'GREETING_TIMEOUT' }, 'transient'],
    [{ code: 'ESOCKET', originalCode: 'ECONNREFUSED' }, 'transient'],
    [{ code: 'ECONNECTION', originalCode: 'ENOTFOUND' }, 'transient'],
    [{ code: 'EDNS' }, 'transient'],
    // The conversation broke with no answer: the server may already have the message.
    [{ code: 'ETIMEDOUT', timeoutType: 'SOCKET_TIMEOUT' }, 'uncertain'],
    [{ code: 'ETIMEDOUT' }, 'uncertain'],
    [{ code: 'ECONNECTION' }, 'uncertain'],
    [{ code: 'ESOCKET', originalCode: 'ECONNRESET' }, 'uncertain'],
    // Not an SMTP outcome at all.
    [new Error('boom'), 'transient'],
    [null, 'transient'],
  ])('%j -> %s', (err, expected) => {
    expect(classifySmtpError(err)).toBe(expected);
  });
});

describe('createMailer', () => {
  it('sends from the sender and returns the message id', async () => {
    const { transport, sent } = fakeTransport({ messageId: '<abc@reachinbox.local>' });
    const mailer = createMailer(() => transport);
    const result = await mailer.send(sender(), message);

    expect(sent[0]).toMatchObject({
      from: { name: 'Ethereal 1', address: 'one@ethereal.test' },
      to: 'to@example.test',
    });
    expect(result).toEqual({
      messageId: '<abc@reachinbox.local>',
      previewUrl: null,
      response: null,
    });
  });

  it('turns an Ethereal acceptance into a preview URL and keeps the SMTP response', async () => {
    // The shape of the line Ethereal's SMTP server answers with when it accepts a message.
    const response = '250 Accepted [STATUS=accepted MSGID=abc123XYZ]';
    const { transport } = fakeTransport({ messageId: '<m@x>', response });
    const result = await createMailer(() => transport).send(sender(), message);
    expect(result.response).toBe(response);
    expect(result.previewUrl).toBe('https://ethereal.email/message/abc123XYZ');
  });

  it('builds one transport per sender and reuses it', async () => {
    const factory = vi.fn(() => fakeTransport().transport);
    const mailer = createMailer(factory);
    const one = sender(); // a real row has the same ciphertext every time it is loaded
    await mailer.send(one, message);
    await mailer.send(one, message);
    await mailer.send(sender({ id: 's2' }), message);
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('rebuilds the transport when the sender credentials change, closing the old one', async () => {
    const transports: ReturnType<typeof fakeTransport>[] = [];
    const mailer = createMailer(() => {
      const t = fakeTransport();
      transports.push(t);
      return t.transport;
    });
    const one = sender();
    await mailer.send(one, message);
    await mailer.send({ ...one, smtpPassEnc: encrypt('new password') }, message);
    expect(transports).toHaveLength(2);
    expect(transports[0]!.close).toHaveBeenCalledTimes(1);
  });

  it('closes every pooled transport', async () => {
    const transports: ReturnType<typeof fakeTransport>[] = [];
    const mailer = createMailer(() => {
      const t = fakeTransport();
      transports.push(t);
      return t.transport;
    });
    await mailer.send(sender({ id: 'a' }), message);
    await mailer.send(sender({ id: 'b' }), message);
    mailer.close();
    for (const t of transports) expect(t.close).toHaveBeenCalledTimes(1);
  });

  it('does not swallow transport errors', async () => {
    const mailer = createMailer(() => ({
      sendMail: async () => {
        throw Object.assign(new Error('mailbox unavailable'), { responseCode: 550 });
      },
      close: () => {},
    }));
    await expect(mailer.send(sender(), message)).rejects.toMatchObject({ responseCode: 550 });
  });
});
