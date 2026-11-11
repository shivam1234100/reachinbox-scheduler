import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { apiError, json, stubApi } from '../../test/fakeApi';
import { emailDetail, signedIn } from '../../test/fixtures';
import { renderApp } from '../../test/renderApp';

const ID = '99999999-9999-4999-8999-999999999999';
const url = `GET /api/emails/${ID}`;

describe('the email detail page', () => {
  it('shows the subject as the title, the sender, the recipient and the body as typed', async () => {
    stubApi({
      ...signedIn,
      [url]: () =>
        json(
          200,
          emailDetail({
            id: ID,
            subject: 'Quick question about Q1 hiring',
            recipient: 'grace@hopper.test',
            senderLabel: 'Ethereal 1',
            senderEmail: 'one@ethereal.test',
            body: 'Hi Grace,\n\n  Indented line\nBye',
          }),
        ),
    });
    renderApp(`/emails/${ID}`);

    expect(
      await screen.findByRole('heading', { name: 'Quick question about Q1 hiring' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Ethereal 1')).toBeInTheDocument();
    expect(screen.getByText('<one@ethereal.test>')).toBeInTheDocument();
    expect(screen.getByText('to grace@hopper.test')).toBeInTheDocument();
    // Line breaks and indentation are kept (plain text), and the body is text, not markup.
    const body = screen.getByText(/Hi Grace/);
    expect(body.textContent).toBe('Hi Grace,\n\n  Indented line\nBye');
    expect(body.className).toContain('whitespace-pre-wrap');
  });

  it('never renders HTML that is in a body', async () => {
    stubApi({
      ...signedIn,
      [url]: () =>
        json(200, emailDetail({ id: ID, body: '<img src=x onerror=alert(1)><b>bold?</b>' })),
    });
    const { container } = renderApp(`/emails/${ID}`).router && { container: document.body };
    await screen.findByText(/<img src=x/);
    expect(container.querySelector('img[src="x"]')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
  });

  it('shows the delivery status, the attempts, the timeline and a link to the Ethereal preview', async () => {
    stubApi({
      ...signedIn,
      [url]: () =>
        json(
          200,
          emailDetail({
            id: ID,
            status: 'sent',
            attempts: 2,
            sentAt: '2031-01-01T10:00:05.000Z',
            previewUrl: 'https://ethereal.email/message/xyz',
            timeline: [
              { kind: 'scheduled', at: '2031-01-01T09:00:00.000Z' },
              {
                kind: 'deferred',
                at: '2031-01-01T10:00:00.000Z',
                from: '2031-01-01T09:00:00.000Z',
              },
              { kind: 'sending', at: '2031-01-01T10:00:02.000Z' },
              { kind: 'sent', at: '2031-01-01T10:00:05.000Z' },
            ],
          }),
        ),
    });
    renderApp(`/emails/${ID}`);

    const delivery = await screen.findByRole('region', { name: /delivery/i });
    expect(within(delivery).getByText('Sent', { selector: '[data-status]' })).toBeInTheDocument();
    expect(within(delivery).getByText('2 attempts')).toBeInTheDocument();
    const steps = within(delivery)
      .getAllByRole('listitem')
      .map((li) => li.textContent);
    expect(steps).toEqual([
      expect.stringMatching(/^Scheduled for /),
      expect.stringMatching(/^Hourly limit reached: moved from .* to /),
      expect.stringMatching(/^Sending started /),
      expect.stringMatching(/^Sent /),
    ]);
    const preview = within(delivery).getByRole('link', { name: /open ethereal preview/i });
    expect(preview).toHaveAttribute('href', 'https://ethereal.email/message/xyz');
    expect(preview).toHaveAttribute('target', '_blank');
  });

  it('shows the SMTP error of a failed email', async () => {
    stubApi({
      ...signedIn,
      [url]: () =>
        json(
          200,
          emailDetail({
            id: ID,
            status: 'failed',
            lastError: '550 mailbox unavailable',
            timeline: [
              { kind: 'scheduled', at: '2031-01-01T09:00:00.000Z' },
              { kind: 'failed', at: '2031-01-01T09:00:03.000Z', detail: '550 mailbox unavailable' },
            ],
          }),
        ),
    });
    renderApp(`/emails/${ID}`);
    expect(await screen.findByText(/Failed .*: 550 mailbox unavailable/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /ethereal preview/i })).not.toBeInTheDocument();
  });

  it('says a retry is coming when an attempt failed but the email is still waiting', async () => {
    stubApi({
      ...signedIn,
      [url]: () =>
        json(
          200,
          emailDetail({ id: ID, status: 'scheduled', attempts: 1, lastError: 'ETIMEDOUT' }),
        ),
    });
    renderApp(`/emails/${ID}`);
    expect(await screen.findByText(/will be retried: ETIMEDOUT/)).toBeInTheDocument();
  });

  it('shows a friendly page for an email that does not exist or belongs to someone else', async () => {
    stubApi({ ...signedIn, [url]: () => apiError(404, 'NOT_FOUND', 'Email not found') });
    renderApp(`/emails/${ID}`);
    expect(await screen.findByRole('heading', { name: 'Email not found' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to the dashboard/i })).toHaveAttribute(
      'href',
      '/scheduled',
    );
  });

  it('shows an error with a retry for other failures', async () => {
    let healthy = false;
    stubApi({
      ...signedIn,
      [url]: () =>
        healthy
          ? json(200, emailDetail({ id: ID, subject: 'Back again' }))
          : apiError(500, 'INTERNAL_ERROR', 'Something went wrong'),
    });
    renderApp(`/emails/${ID}`);
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    healthy = true;
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByRole('heading', { name: 'Back again' })).toBeInTheDocument();
  });

  it('the back arrow goes to the dashboard when there is nowhere to go back to', async () => {
    stubApi({ ...signedIn, [url]: () => json(200, emailDetail({ id: ID })) });
    renderApp(`/emails/${ID}`);
    expect(await screen.findByRole('link', { name: 'Back' })).toHaveAttribute('href', '/scheduled');
  });
});
