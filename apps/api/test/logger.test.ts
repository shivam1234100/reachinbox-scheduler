import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/lib/logger.js';

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  return { lines, stream };
}

describe('logger redaction', () => {
  it('never writes tokens, SMTP passwords, webhook URLs or cookies', () => {
    const { lines, stream } = capture();
    const log = createLogger({ level: 'info' }, stream);

    log.info(
      {
        token: 'tok-top-level',
        accessToken: 'xoxb-secret-access-token',
        smtp_pass: 'smtp-password-1',
        slack: { webhookUrl: 'https://hooks.slack.com/services/T000/B000/hookSecret' },
        deep: { inner: { client_secret: 'google-client-secret' } },
        req: { headers: { cookie: 'ri_session=jwt-value', authorization: 'Bearer jwt-value' } },
        res: { headers: { 'set-cookie': ['ri_session=new-jwt-value'] } },
      },
      'request handled',
    );

    const output = lines.join('');
    for (const secret of [
      'tok-top-level',
      'xoxb-secret-access-token',
      'smtp-password-1',
      'hookSecret',
      'google-client-secret',
      'jwt-value',
      'new-jwt-value',
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('[redacted]');
    expect(output).toContain('request handled');
  });

  it('keeps ordinary fields', () => {
    const { lines, stream } = capture();
    createLogger({ level: 'info' }, stream).info({ emailId: 'email-123', attempt: 2 }, 'sent');
    const entry = JSON.parse(lines.join('')) as Record<string, unknown>;
    expect(entry).toMatchObject({ emailId: 'email-123', attempt: 2, msg: 'sent' });
  });
});
