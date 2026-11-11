import { createCampaignSchema, isValidEmail, normaliseRecipients } from '@reachinbox/shared';
import { describe, expect, it } from 'vitest';

const schema = createCampaignSchema({ maxRecipients: 5, maxHourlyLimit: 200 });

const valid = {
  subject: 'Quick question about Q1 hiring',
  body: 'Hi there,\n\nI noticed…',
  senderMode: 'rotate' as const,
  senderId: null,
  recipients: ['a@x.com', 'b@y.com'],
  startAt: '2026-11-12T04:30:00.000Z',
  delayBetweenSeconds: 2,
  hourlyLimit: 200,
};

const issuePaths = (input: unknown): string[] => {
  const result = schema.safeParse(input);
  return result.success ? [] : result.error.issues.map((i) => i.path.join('.'));
};

describe('normaliseRecipients', () => {
  it('trims, lowercases and dedupes, keeping first-seen order', () => {
    expect(normaliseRecipients(['  A@X.com ', 'b@y.com', 'a@x.COM', 'B@Y.com'])).toEqual({
      valid: ['a@x.com', 'b@y.com'],
      duplicates: 2,
      invalid: [],
    });
  });

  it('reports invalid entries as originally written', () => {
    const result = normaliseRecipients(['ok@x.com', 'nope', '@x.com', 'a@b', 'sp ace@x.com', '']);
    expect(result.valid).toEqual(['ok@x.com']);
    expect(result.invalid).toEqual(['nope', '@x.com', 'a@b', 'sp ace@x.com', '']);
  });

  it('accepts plus addressing and subdomains', () => {
    expect(isValidEmail('lead+1@mail.example.co.uk')).toBe(true);
  });

  it('rejects addresses longer than 254 characters', () => {
    expect(isValidEmail(`${'a'.repeat(250)}@x.com`)).toBe(false);
  });
});

describe('createCampaignSchema', () => {
  it('accepts the documented request and normalises it', () => {
    const parsed = schema.parse({ ...valid, recipients: ['A@x.com', ' a@x.com', 'b@y.com'] });
    expect(parsed.recipients).toEqual(['a@x.com', 'b@y.com']);
    expect(parsed.duplicatesRemoved).toBe(1);
    expect(parsed.startAt).toEqual(new Date('2026-11-12T04:30:00.000Z'));
  });

  it('requires a subject of 1 to 255 characters', () => {
    expect(issuePaths({ ...valid, subject: '' })).toContain('subject');
    expect(issuePaths({ ...valid, subject: '   ' })).toContain('subject');
    expect(issuePaths({ ...valid, subject: 'x'.repeat(256) })).toContain('subject');
    expect(issuePaths({ ...valid, subject: 'x'.repeat(255) })).toEqual([]);
  });

  it('requires a non-blank body of at most 50,000 characters', () => {
    expect(issuePaths({ ...valid, body: '' })).toContain('body');
    expect(issuePaths({ ...valid, body: '  \n ' })).toContain('body');
    expect(issuePaths({ ...valid, body: 'x'.repeat(50_001) })).toContain('body');
    expect(issuePaths({ ...valid, body: 'x'.repeat(50_000) })).toEqual([]);
  });

  it('requires at least one recipient', () => {
    expect(issuePaths({ ...valid, recipients: [] })).toContain('recipients');
  });

  it('rejects invalid addresses and names them', () => {
    const result = schema.safeParse({ ...valid, recipients: ['a@x.com', 'not-an-email'] });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain('not-an-email');
  });

  it('enforces the recipient cap on UNIQUE addresses, not raw rows', () => {
    const six = Array.from({ length: 6 }, (_, i) => `u${i}@x.com`);
    expect(issuePaths({ ...valid, recipients: six })).toContain('recipients');
    // Six rows but only five unique addresses: allowed.
    expect(issuePaths({ ...valid, recipients: [...six.slice(0, 5), 'U0@x.com'] })).toEqual([]);
  });

  it('bounds the hourly limit between 1 and the server maximum', () => {
    expect(issuePaths({ ...valid, hourlyLimit: 0 })).toContain('hourlyLimit');
    expect(issuePaths({ ...valid, hourlyLimit: 201 })).toContain('hourlyLimit');
    expect(issuePaths({ ...valid, hourlyLimit: 1.5 })).toContain('hourlyLimit');
    expect(issuePaths({ ...valid, hourlyLimit: 1 })).toEqual([]);
    expect(issuePaths({ ...valid, hourlyLimit: 200 })).toEqual([]);
  });

  it('allows a delay of 0 or more and rejects negatives', () => {
    expect(issuePaths({ ...valid, delayBetweenSeconds: 0 })).toEqual([]);
    expect(issuePaths({ ...valid, delayBetweenSeconds: -1 })).toContain('delayBetweenSeconds');
  });

  it('needs startAt to be an ISO date with a UTC offset', () => {
    expect(issuePaths({ ...valid, startAt: '2026-11-12T10:00:00+05:30' })).toEqual([]);
    expect(issuePaths({ ...valid, startAt: '2026-11-12T10:00:00' })).toContain('startAt');
    expect(issuePaths({ ...valid, startAt: 'tomorrow' })).toContain('startAt');
  });

  it('single mode requires a sender id, rotate does not', () => {
    expect(issuePaths({ ...valid, senderMode: 'single', senderId: null })).toContain('senderId');
    expect(
      issuePaths({
        ...valid,
        senderMode: 'single',
        senderId: '6f1c2b8e-0000-4000-8000-000000000001',
      }),
    ).toEqual([]);
    expect(issuePaths({ ...valid, senderMode: 'rotate', senderId: null })).toEqual([]);
  });

  it('rotate ignores a sender id that was sent along', () => {
    const parsed = schema.parse({
      ...valid,
      senderMode: 'rotate',
      senderId: '6f1c2b8e-0000-4000-8000-000000000001',
    });
    expect(parsed.senderId).toBeNull();
  });

  it('rejects an unknown sender mode and non-object input', () => {
    expect(issuePaths({ ...valid, senderMode: 'random' })).toContain('senderMode');
    expect(schema.safeParse(undefined).success).toBe(false);
    expect(schema.safeParse('x').success).toBe(false);
  });
});
