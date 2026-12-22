import type {
  EmailDetail,
  EmailRow,
  MeResponse,
  SearchHit,
  SenderSummary,
} from '@reachinbox/shared';
import { json } from './fakeApi';

export const ME: MeResponse = {
  id: '6f1c2b8e-0000-4000-8000-000000000001',
  name: 'Ada Lovelace',
  email: 'ada@example.test',
  avatarUrl: null,
  role: 'user',
};

/** Stubs for a signed-in user. Spread into stubApi({ ...signedIn, ... }). */
export const signedIn = { 'GET /api/auth/me': () => json(200, ME) };

/** Stubs for a signed-in admin (sees the queue dashboard link). */
export const signedInAdmin = { 'GET /api/auth/me': () => json(200, { ...ME, role: 'admin' }) };

let counter = 0;

/** An email row as the list endpoint returns it. Every call gets a new id. */
export function emailRow(over: Partial<EmailRow> = {}): EmailRow {
  counter += 1;
  const id = `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
  return {
    id,
    campaignId: '11111111-1111-4111-8111-111111111111',
    recipient: `lead${counter}@example.test`,
    subject: `Subject ${counter}`,
    senderEmail: 'sender@ethereal.test',
    status: 'scheduled',
    scheduledAt: '2031-01-01T09:15:12.000Z',
    originalScheduledAt: '2031-01-01T09:15:12.000Z',
    sentAt: null,
    lastError: null,
    previewUrl: null,
    updatedAt: '2031-01-01T09:00:00.000Z',
    bodyPreview: 'Hi there, just wanted to follow up.',
    ...over,
  };
}

export const searchHit = (over: Partial<SearchHit> = {}): SearchHit => ({
  ...emailRow(),
  highlights: {},
  ...over,
});

export const page = (items: EmailRow[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
});

export function emailDetail(over: Partial<EmailDetail> = {}): EmailDetail {
  return {
    ...emailRow(),
    body: 'Hello Ada,\n\nSecond paragraph.',
    attempts: 1,
    senderLabel: 'Ethereal 1',
    createdAt: '2031-01-01T08:00:00.000Z',
    timeline: [{ kind: 'scheduled', at: '2031-01-01T09:15:12.000Z' }],
    ...over,
  };
}

export const SENDERS: SenderSummary[] = [
  { id: '22222222-2222-4222-8222-222222222222', label: 'Ethereal 1', email: 'one@ethereal.test' },
  { id: '33333333-3333-4333-8333-333333333333', label: 'Ethereal 2', email: 'two@ethereal.test' },
];
