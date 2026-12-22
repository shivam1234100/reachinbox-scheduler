import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiError, json, stubApi } from '../../test/fakeApi';
import {
  emailDetail,
  emailRow,
  page,
  searchHit,
  signedIn,
  signedInAdmin,
} from '../../test/fixtures';
import { renderApp } from '../../test/renderApp';

const LIST = 'GET /api/emails';
const SEARCH = 'GET /api/emails/search';

describe('the Scheduled list', () => {
  it('shows each email as the design does: recipient, time pill, subject and a body preview', async () => {
    const row = emailRow({
      recipient: 'john@example.test',
      subject: 'Meeting follow-up',
      bodyPreview: 'Hi John, just wanted to follow up on our meeting',
    });
    stubApi({ ...signedIn, [LIST]: () => json(200, page([row])) });
    renderApp('/scheduled');

    const item = (await screen.findByText(/to:/i)).closest('li')!;
    expect(within(item).getByText('To: john@example.test')).toBeInTheDocument();
    expect(within(item).getByText('Meeting follow-up')).toBeInTheDocument();
    expect(item).toHaveTextContent('Hi John, just wanted to follow up on our meeting');
    const pill = item.querySelector('[data-status]')!;
    expect(pill).toHaveAttribute('data-status', 'scheduled');
    expect(pill.textContent).toMatch(/\d{1,2}:\d{2}:\d{2} [AP]M/); // "Tue 9:15:12 AM" style
  });

  it('asks the API for the Scheduled tab', async () => {
    const api = stubApi({ ...signedIn, [LIST]: () => json(200, page([])) });
    renderApp('/scheduled');
    await screen.findByText('No scheduled emails yet');
    expect(api.calls.some((c) => c.key === 'GET /api/emails?tab=scheduled')).toBe(true);
  });

  it('explains a deferred email on hover: why, and from when to when', async () => {
    stubApi({
      ...signedIn,
      [LIST]: () =>
        json(
          200,
          page([
            emailRow({
              status: 'deferred',
              scheduledAt: '2031-01-01T11:00:00.000Z',
              originalScheduledAt: '2031-01-01T10:06:00.000Z',
            }),
          ]),
        ),
    });
    renderApp('/scheduled');
    const pill = (await screen.findByText(/to:/i)).closest('li')!.querySelector('[data-status]')!;
    expect(pill).toHaveAttribute('data-status', 'deferred');
    expect(pill.getAttribute('title')).toMatch(
      /^Hourly limit reached, moved from \d{1,2}:\d{2} [AP]M to \d{1,2}:\d{2} [AP]M$/,
    );
  });

  it('shows an email that is being sent right now', async () => {
    stubApi({ ...signedIn, [LIST]: () => json(200, page([emailRow({ status: 'sending' })])) });
    renderApp('/scheduled');
    expect(await screen.findByText('Sending')).toBeInTheDocument();
  });

  it('a row opens that email', async () => {
    const row = emailRow({ subject: 'Open me' });
    stubApi({
      ...signedIn,
      [LIST]: () => json(200, page([row])),
      [`GET /api/emails/${row.id}`]: () => json(200, emailDetail({ ...row, body: 'The body' })),
    });
    const { router } = renderApp('/scheduled');

    await userEvent.click(await screen.findByRole('link', { name: /open email to .*open me/i }));

    expect(router.state.location.pathname).toBe(`/emails/${row.id}`);
    expect(await screen.findByText('The body')).toBeInTheDocument();
  });
});

describe('the Sent list', () => {
  it('shows Sent and Failed rows, when they went out, and a link to the Ethereal preview', async () => {
    const sent = emailRow({
      recipient: 'a@example.test',
      status: 'sent',
      sentAt: '2031-01-01T10:00:00.000Z',
      previewUrl: 'https://ethereal.email/message/abc',
    });
    const failed = emailRow({
      recipient: 'b@example.test',
      status: 'failed',
      lastError: '550 mailbox full',
    });
    stubApi({ ...signedIn, [LIST]: () => json(200, page([sent, failed])) });
    const api = renderApp('/sent');

    const rows = await screen.findAllByText(/to:/i);
    expect(rows).toHaveLength(2);
    const sentPill = screen.getByText('Sent', { selector: '[data-status]' });
    expect(sentPill).toHaveAttribute('data-status', 'sent');
    const failedPill = screen.getByText('Failed');
    expect(failedPill).toHaveAttribute('title', '550 mailbox full'); // the tooltip is the SMTP error
    const preview = screen.getByRole('link', {
      name: /ethereal preview of the email to a@example\.test/i,
    });
    expect(preview).toHaveAttribute('href', 'https://ethereal.email/message/abc');
    expect(preview).toHaveAttribute('target', '_blank');
    expect(preview).toHaveAttribute('rel', expect.stringContaining('noreferrer'));
    expect(api.router.state.location.pathname).toBe('/sent');
  });

  it('has no preview link for a failed email', async () => {
    stubApi({ ...signedIn, [LIST]: () => json(200, page([emailRow({ status: 'failed' })])) });
    renderApp('/sent');
    await screen.findByText('Failed');
    expect(screen.queryByRole('link', { name: /ethereal preview/i })).not.toBeInTheDocument();
  });
});

describe('loading, empty and error states', () => {
  it('shows skeleton rows while the first page loads', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    stubApi({
      ...signedIn,
      [LIST]: async () => {
        await gate;
        return json(200, page([]));
      },
    });
    renderApp('/scheduled');

    expect(await screen.findByLabelText('Loading emails')).toHaveAttribute('aria-busy', 'true');
    release();
    expect(await screen.findByText('No scheduled emails yet')).toBeInTheDocument();
  });

  it.each([
    ['/scheduled', 'No scheduled emails yet'],
    ['/sent', 'No sent emails yet'],
  ])('%s shows an empty state with a Compose button on a fresh account', async (path, title) => {
    stubApi({ ...signedIn });
    renderApp(path);
    expect(await screen.findByText(title)).toBeInTheDocument();
    const compose = within(screen.getByRole('main')).getByRole('link', { name: 'Compose' });
    expect(compose).toHaveAttribute('href', '/compose');
  });

  it('shows an error with a retry button, and recovers when retried', async () => {
    let healthy = false;
    const api = stubApi({
      ...signedIn,
      [LIST]: () =>
        healthy
          ? json(200, page([emailRow({ recipient: 'back@example.test' })]))
          : apiError(500, 'INTERNAL_ERROR', 'Something went wrong'),
    });
    renderApp('/scheduled');

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    healthy = true;
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));

    expect(await screen.findByText('To: back@example.test')).toBeInTheDocument();
    expect(api.count('GET /api/emails?tab=scheduled')).toBe(2);
  });

  it('says the server is unavailable, in plain words, when it is down', async () => {
    stubApi({ ...signedIn, [LIST]: () => new Response('bad gateway', { status: 502 }) });
    renderApp('/scheduled');
    expect(await screen.findByRole('alert')).toHaveTextContent(/server is unavailable/i);
  });
});

describe('Load more (keyset paging)', () => {
  it('asks for the next page with the cursor, and appends it', async () => {
    const first = [
      emailRow({ recipient: 'one@example.test' }),
      emailRow({ recipient: 'two@example.test' }),
    ];
    const second = [emailRow({ recipient: 'three@example.test' })];
    const api = stubApi({
      ...signedIn,
      'GET /api/emails?tab=scheduled': () => json(200, page(first, 'CURSOR1')),
      'GET /api/emails?tab=scheduled&cursor=CURSOR1': () => json(200, page(second)),
    });
    renderApp('/scheduled');

    await screen.findByText('To: one@example.test');
    await userEvent.click(screen.getByRole('button', { name: /load more/i }));

    expect(await screen.findByText('To: three@example.test')).toBeInTheDocument();
    expect(screen.getByText('To: one@example.test')).toBeInTheDocument(); // still there
    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument(); // no more pages
    expect(api.count('GET /api/emails?tab=scheduled&cursor=CURSOR1')).toBe(1);
  });

  it('never shows the same email twice if two pages overlap', async () => {
    const shared = emailRow({ recipient: 'dup@example.test' });
    stubApi({
      ...signedIn,
      'GET /api/emails?tab=scheduled': () => json(200, page([shared], 'C')),
      'GET /api/emails?tab=scheduled&cursor=C': () =>
        json(200, page([shared, emailRow({ recipient: 'new@example.test' })])),
    });
    renderApp('/scheduled');
    await screen.findByText('To: dup@example.test');
    await userEvent.click(screen.getByRole('button', { name: /load more/i }));
    await screen.findByText('To: new@example.test');
    expect(screen.getAllByText('To: dup@example.test')).toHaveLength(1);
  });
});

describe('the sidebar', () => {
  it('shows the counts. Sent includes failed and unconfirmed, because the Sent tab lists them', async () => {
    stubApi({
      ...signedIn,
      'GET /api/emails/counts': () =>
        json(200, { scheduled: 12, sent: 780, failed: 5, uncertain: 2 }),
    });
    renderApp('/scheduled');

    const scheduled = await screen.findByRole('link', { name: /scheduled/i });
    await waitFor(() => expect(scheduled).toHaveTextContent('12'));
    expect(screen.getByRole('link', { name: /^sent/i })).toHaveTextContent('787');
  });

  it('highlights the tab you are on', async () => {
    stubApi({ ...signedIn });
    renderApp('/sent');
    const sent = await screen.findByRole('link', { name: /^sent/i });
    expect(sent).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /scheduled/i })).not.toHaveAttribute('aria-current');
  });

  it('shows an admin a Compose button and a Queue dashboard link that opens Bull Board in a new tab', async () => {
    stubApi({ ...signedInAdmin });
    renderApp('/scheduled');
    expect(await screen.findByRole('link', { name: 'Compose' })).toHaveAttribute(
      'href',
      '/compose',
    );
    const board = await screen.findByRole('link', { name: /queue dashboard/i });
    expect(board).toHaveAttribute('href', '/admin/queues');
    expect(board).toHaveAttribute('target', '_blank');
  });

  it('hides the Queue dashboard link from users who are not admins', async () => {
    stubApi({ ...signedIn });
    renderApp('/scheduled');
    await screen.findByRole('link', { name: 'Compose' });
    expect(screen.queryByRole('link', { name: /queue dashboard/i })).not.toBeInTheDocument();
  });

  it('Refresh reloads the lists and the counts', async () => {
    const api = stubApi({ ...signedIn });
    renderApp('/scheduled');
    await screen.findByText('No scheduled emails yet');
    const before = api.count('GET /api/emails?tab=scheduled');

    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(api.count('GET /api/emails?tab=scheduled')).toBe(before + 1));
    expect(api.count('GET /api/emails/counts')).toBeGreaterThanOrEqual(2);
  });
});

describe('live updates', () => {
  afterEach(() => vi.useRealTimers());

  it('asks for fresh data every 5 seconds while the page is visible, so statuses change on screen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let status: 'scheduled' | 'sent' = 'scheduled';
    const row = emailRow({ recipient: 'live@example.test' });
    const api = stubApi({
      ...signedIn,
      [LIST]: () => json(200, page([{ ...row, status }])),
    });
    renderApp('/scheduled');
    const item = (await screen.findByText('To: live@example.test')).closest('li')!;
    expect(item.querySelector('[data-status]')).toHaveAttribute('data-status', 'scheduled');
    const first = api.count('GET /api/emails?tab=scheduled');

    status = 'sent';
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_100);
    });

    await waitFor(() => expect(api.count('GET /api/emails?tab=scheduled')).toBeGreaterThan(first));
    await waitFor(() =>
      expect(item.querySelector('[data-status]')).toHaveAttribute('data-status', 'sent'),
    );
  });

  it('stops asking while the tab is hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const api = stubApi({ ...signedIn });
    renderApp('/scheduled');
    await screen.findByText('No scheduled emails yet');
    const first = api.count('GET /api/emails?tab=scheduled');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
    });

    expect(api.count('GET /api/emails?tab=scheduled')).toBe(first);
    hidden.mockRestore();
  });
});

describe('search', () => {
  const type = async (text: string) =>
    userEvent.type(await screen.findByRole('searchbox', { name: /search emails/i }), text);

  it('waits until you stop typing (300 ms) and sends one request, not one per key', async () => {
    const api = stubApi({
      ...signedIn,
      [SEARCH]: () => json(200, { items: [], total: 0, page: 1, size: 20, totalPages: 0 }),
    });
    renderApp('/scheduled');
    await type('ali');

    expect(api.calls.filter((c) => c.key.startsWith(SEARCH))).toHaveLength(0); // still inside the 300 ms
    await waitFor(() => expect(api.calls.filter((c) => c.key.startsWith(SEARCH))).toHaveLength(1), {
      timeout: 2000,
    });
    expect(api.calls.find((c) => c.key.startsWith(SEARCH))?.key).toBe(
      `${SEARCH}?q=ali&tab=scheduled&page=1`,
    );
  });

  it('switches the list to the search results, with the matches marked', async () => {
    stubApi({
      ...signedIn,
      [LIST]: () => json(200, page([emailRow({ recipient: 'other@example.test' })])),
      [SEARCH]: () =>
        json(200, {
          items: [
            searchHit({
              recipient: 'alice.johnson@acme.test',
              subject: 'Quick <b>hiring</b> question',
              highlights: {
                recipient: '<mark>alice</mark>.johnson@acme.test',
                subject: 'Quick &lt;b&gt;<mark>hir</mark>ing&lt;/b&gt; question',
              },
            }),
          ],
          total: 1,
          page: 1,
          size: 20,
          totalPages: 1,
        }),
    });
    renderApp('/scheduled');
    await screen.findByText('To: other@example.test');
    await type('alice');

    const mark = await screen.findByText('alice', { selector: 'mark' });
    expect(mark).toBeInTheDocument();
    expect(screen.queryByText('To: other@example.test')).not.toBeInTheDocument(); // the plain list is replaced
    const item = mark.closest('li')!;
    expect(item).toHaveTextContent('alice.johnson@acme.test');
    expect(item).toHaveTextContent('Quick <b>hiring</b> question'); // shown as text, never as markup
    expect(item.querySelector('b')).toBeNull();
  });

  it('says so when nothing matches, and returns to the full list when the box is cleared', async () => {
    stubApi({
      ...signedIn,
      [LIST]: () => json(200, page([emailRow({ recipient: 'everyone@example.test' })])),
      [SEARCH]: () => json(200, { items: [], total: 0, page: 1, size: 20, totalPages: 0 }),
    });
    renderApp('/scheduled');
    await screen.findByText('To: everyone@example.test');
    await type('zebra');

    expect(await screen.findByText('No emails match "zebra"')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /clear search/i }));
    expect(await screen.findByText('To: everyone@example.test')).toBeInTheDocument();
  });

  it('searches only the tab you are on', async () => {
    const api = stubApi({
      ...signedIn,
      [SEARCH]: () => json(200, { items: [], total: 0, page: 1, size: 20, totalPages: 0 }),
    });
    renderApp('/sent');
    await type('abc');
    await waitFor(
      () => expect(api.calls.some((c) => c.key === `${SEARCH}?q=abc&tab=sent&page=1`)).toBe(true),
      { timeout: 2000 },
    );
  });

  it('loads more results page by page', async () => {
    stubApi({
      ...signedIn,
      [`${SEARCH}?q=lead&tab=scheduled&page=1`]: () =>
        json(200, {
          items: [searchHit({ recipient: 'p1@example.test' })],
          total: 2,
          page: 1,
          size: 1,
          totalPages: 2,
        }),
      [`${SEARCH}?q=lead&tab=scheduled&page=2`]: () =>
        json(200, {
          items: [searchHit({ recipient: 'p2@example.test' })],
          total: 2,
          page: 2,
          size: 1,
          totalPages: 2,
        }),
    });
    renderApp('/scheduled');
    await type('lead');
    await screen.findByText('To: p1@example.test');
    await userEvent.click(screen.getByRole('button', { name: /load more/i }));
    expect(await screen.findByText('To: p2@example.test')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /load more/i })).not.toBeInTheDocument();
  });

  it("shows the API's own message when search is unavailable, and the list still works afterwards", async () => {
    stubApi({
      ...signedIn,
      [LIST]: () => json(200, page([emailRow({ recipient: 'still@example.test' })])),
      [SEARCH]: () =>
        apiError(
          503,
          'SEARCH_UNAVAILABLE',
          'Search is temporarily unavailable. Your emails are not affected.',
        ),
    });
    renderApp('/scheduled');
    await screen.findByText('To: still@example.test');
    await type('abc');

    expect(await screen.findByRole('alert')).toHaveTextContent('Search is temporarily unavailable');
    await userEvent.click(screen.getByRole('button', { name: /clear search/i }));
    expect(await screen.findByText('To: still@example.test')).toBeInTheDocument();
  });

  it('ignores a search that is only spaces', async () => {
    const api = stubApi({ ...signedIn });
    renderApp('/scheduled');
    await type('   ');
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(api.calls.some((c) => c.key.startsWith(SEARCH))).toBe(false);
  });
});
