import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { apiError, json, stubApi } from '../../test/fakeApi';
import { SENDERS, signedIn } from '../../test/fixtures';
import { renderApp } from '../../test/renderApp';

const CREATED = {
  campaignId: 'c1',
  totalScheduled: 3,
  duplicatesRemoved: 0,
  firstScheduledAt: '2031-01-01T10:30:00.000Z',
  lastScheduledAt: '2031-01-01T10:30:04.000Z',
};
const POST = 'POST /api/campaigns';
const base = { ...signedIn, 'GET /api/senders': () => json(200, SENDERS) };

const to = () => screen.findByRole('textbox', { name: 'To' });
const sendButton = () => screen.getByRole('button', { name: 'Send' });

/** The campaign body that was posted, parsed. */
function posted(api: ReturnType<typeof stubApi>, index = 0) {
  const call = api.calls.filter((c) => c.key === POST)[index]!;
  return {
    body: JSON.parse(String(call.init?.body)) as Record<string, unknown>,
    headers: call.init?.headers as Record<string, string>,
  };
}

async function fill(
  user: ReturnType<typeof userEvent.setup>,
  over: { to?: string; subject?: string; body?: string } = {},
) {
  await user.type(await to(), over.to ?? 'ada@x.com, grace@y.org ');
  await user.type(screen.getByLabelText('Subject'), over.subject ?? 'Hello there');
  await user.type(screen.getByRole('textbox', { name: 'Body' }), over.body ?? 'First line');
}

describe('Compose New Email: the form', () => {
  it('shows the fields from the design, with the server limits as defaults', async () => {
    stubApi({ ...base });
    renderApp('/compose');

    expect(await screen.findByRole('heading', { name: 'Compose New Email' })).toBeInTheDocument();
    expect(screen.getByLabelText('From')).toBeInTheDocument();
    expect(screen.getByLabelText('Subject')).toBeInTheDocument();
    expect(screen.getByLabelText('Delay between 2 emails')).toHaveValue('2');
    expect(screen.getByLabelText('Hourly Limit')).toHaveValue('200');
    expect(screen.getByRole('button', { name: /upload list/i })).toBeInTheDocument();
    expect(screen.getByText('Type Your Reply…')).toBeInTheDocument();
  });

  it('offers rotation across all senders, plus each sender', async () => {
    stubApi({ ...base });
    renderApp('/compose');
    const from = await screen.findByLabelText('From');
    const options = within(from)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual([
      'Rotate across all senders',
      'one@ethereal.test',
      'two@ethereal.test',
    ]);
    expect(from).toHaveValue('rotate');
  });

  it('with a single sender, that sender is selected and there is nothing to rotate', async () => {
    stubApi({ ...signedIn, 'GET /api/senders': () => json(200, [SENDERS[0]]) });
    renderApp('/compose');
    const from = await screen.findByLabelText('From');
    expect(within(from).getAllByRole('option')).toHaveLength(1);
    expect(from).toHaveValue(SENDERS[0]!.id);
  });

  it('keeps Send disabled until everything needed is filled in', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await to();
    expect(sendButton()).toBeDisabled();

    await user.type(await to(), 'ada@x.com ');
    expect(sendButton()).toBeDisabled(); // no subject, no body
    await user.type(screen.getByLabelText('Subject'), 'Hi');
    expect(sendButton()).toBeDisabled(); // no body
    await user.type(screen.getByRole('textbox', { name: 'Body' }), 'Text');
    expect(sendButton()).toBeEnabled();

    await user.clear(screen.getByLabelText('Subject'));
    expect(sendButton()).toBeDisabled();
  });

  it('refuses a delay below the server minimum and an hourly limit above its maximum', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await fill(user);
    expect(sendButton()).toBeEnabled();

    await user.clear(screen.getByLabelText('Delay between 2 emails'));
    await user.type(screen.getByLabelText('Delay between 2 emails'), '1');
    expect(sendButton()).toBeDisabled();
    expect(screen.getByText(/Delay: At least 2 s/)).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Delay between 2 emails'));
    await user.type(screen.getByLabelText('Delay between 2 emails'), '5');
    expect(sendButton()).toBeEnabled();

    await user.clear(screen.getByLabelText('Hourly Limit'));
    await user.type(screen.getByLabelText('Hourly Limit'), '201');
    expect(sendButton()).toBeDisabled();
    expect(screen.getByText(/Hourly limit: 1 to 200/)).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Hourly Limit'));
    await user.type(screen.getByLabelText('Hourly Limit'), '0');
    expect(sendButton()).toBeDisabled();
  });

  it('warns and blocks Send when the server has no active senders', async () => {
    stubApi({ ...signedIn, 'GET /api/senders': () => json(200, []) });
    renderApp('/compose');
    expect(await screen.findByRole('alert')).toHaveTextContent(/no active senders/i);
    expect(sendButton()).toBeDisabled();
  });

  it('shows an error with a retry if the limits cannot be loaded', async () => {
    stubApi({
      ...base,
      'GET /api/config': () => apiError(500, 'INTERNAL_ERROR', 'Something went wrong'),
    });
    renderApp('/compose');
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.getByRole('button', { name: /try again/i })).toBeInTheDocument();
  });

  it('Enter in the subject or delay field does not send the email', async () => {
    const user = userEvent.setup();
    const api = stubApi({ ...base, [POST]: () => json(201, CREATED) });
    renderApp('/compose');
    await fill(user);
    await user.type(screen.getByLabelText('Subject'), '{Enter}');
    await user.type(screen.getByLabelText('Hourly Limit'), '{Enter}');
    expect(api.count(POST)).toBe(0);
  });

  it('the back arrow goes to the Scheduled tab', async () => {
    stubApi({ ...base });
    renderApp('/compose');
    expect(await screen.findByRole('link', { name: 'Back' })).toHaveAttribute('href', '/scheduled');
  });
});

describe('Compose: recipients', () => {
  it('turns typed addresses into chips, lowercased and without repeats', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await user.type(await to(), 'Ada@X.com, grace@y.org; ada@x.com ');

    expect(screen.getByText('ada@x.com')).toBeInTheDocument();
    expect(screen.getByText('grace@y.org')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      '2 email addresses detected · 1 duplicate removed',
    );
  });

  it('only the first three show as chips, and "+N" reveals the rest', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await user.type(await to(), 'a@x.com b@x.com c@x.com d@x.com e@x.com ');

    expect(screen.queryByText('d@x.com')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /show 2 more recipients/i }));
    expect(screen.getByText('d@x.com')).toBeInTheDocument();
    expect(screen.getByText('e@x.com')).toBeInTheDocument();
  });

  it('a pasted list becomes chips straight away', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await user.click(await to());
    await user.paste('a@x.com\nb@y.org\nnot an address\nc@z.net');
    expect(screen.getByRole('status')).toHaveTextContent('3 email addresses detected');
  });

  it('text that is not an address stays in the box, spaces included', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    const input = await to();
    await user.type(input, 'John Smith');
    expect(input).toHaveValue('John Smith');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('counts a half-typed address as invalid instead of dropping it silently', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await user.type(await to(), 'good@x.com, bad@nodot ');
    expect(screen.getByRole('status')).toHaveTextContent(
      '1 email address detected · 1 invalid ignored',
    );
  });

  it('an address is picked up when you leave the field without pressing a key', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await user.type(await to(), 'late@x.com');
    await user.tab();
    expect(screen.getByText('late@x.com')).toBeInTheDocument();
  });

  it('removes a chip with its × button, and the last chip with Backspace', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await user.type(await to(), 'a@x.com b@x.com c@x.com ');

    await user.click(screen.getByRole('button', { name: 'Remove b@x.com' }));
    expect(screen.queryByText('b@x.com')).not.toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'To' }), '{Backspace}');
    expect(screen.queryByText('c@x.com')).not.toBeInTheDocument();
    expect(screen.getByText('a@x.com')).toBeInTheDocument();
  });

  it('Clear removes everything', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await user.type(await to(), 'a@x.com b@x.com ');
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByText('a@x.com')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('warns, and blocks Send, when there are more recipients than the server allows', async () => {
    const user = userEvent.setup();
    stubApi({
      ...base,
      'GET /api/config': () =>
        json(200, {
          maxEmailsPerHour: 200,
          minDelayBetweenSendsMs: 2000,
          maxRecipients: 2,
          bullBoardPath: '/admin/queues',
        }),
    });
    renderApp('/compose');
    await fill(user, { to: 'a@x.com b@x.com c@x.com ' });
    expect(screen.getByRole('status')).toHaveTextContent('at most 2 are allowed');
    expect(sendButton()).toBeDisabled();
  });
});

describe('Compose: uploading a list', () => {
  const upload = (file: File, applyAccept = true) => {
    const user = userEvent.setup({ applyAccept });
    return { user, done: user.upload(screen.getByLabelText(/upload a list/i), file) };
  };

  it('reads a CSV and shows how many addresses were found, how many repeats were dropped and how many were invalid', async () => {
    stubApi({ ...base });
    renderApp('/compose');
    await to();
    const csv =
      'name,email\nAda,ada@x.com\nGrace,grace@y.org\nAda again,ADA@x.com\nBad,bad@nodot\nAlan,alan@z.net\n';
    await upload(new File([csv], 'leads.csv', { type: 'text/csv' })).done;

    expect(await screen.findByRole('status')).toHaveTextContent(
      '3 email addresses detected · 1 duplicate removed · 1 invalid ignored',
    );
    expect(screen.getByText('ada@x.com')).toBeInTheDocument();
    expect(screen.getByText('grace@y.org')).toBeInTheDocument();
    expect(screen.getByText('alan@z.net')).toBeInTheDocument(); // three fit without a "+N"
  });

  it('reads a plain text list', async () => {
    stubApi({ ...base });
    renderApp('/compose');
    await to();
    await upload(
      new File(['a@x.com\nb@y.org, c@z.net;d@w.io'], 'leads.txt', { type: 'text/plain' }),
    ).done;
    expect(await screen.findByRole('status')).toHaveTextContent('4 email addresses detected');
  });

  it('adds to what is already there, and counts repeats across the two', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await user.type(await to(), 'a@x.com ');
    await user.upload(
      screen.getByLabelText(/upload a list/i),
      new File(['a@x.com\nb@y.org'], 'more.txt', { type: 'text/plain' }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      '2 email addresses detected · 1 duplicate removed',
    );
  });

  it('rejects a file that is not .csv or .txt', async () => {
    stubApi({ ...base });
    renderApp('/compose');
    await to();
    await upload(new File(['a@x.com'], 'leads.pdf', { type: 'application/pdf' }), false).done;
    expect(await screen.findByText('Upload a .csv or .txt file.')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('rejects a file over 5 MB', async () => {
    stubApi({ ...base });
    renderApp('/compose');
    await to();
    const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'big.csv', { type: 'text/csv' });
    await upload(big).done;
    expect(await screen.findByText('That file is larger than 5 MB.')).toBeInTheDocument();
  });

  it('says so when a file has no email addresses', async () => {
    stubApi({ ...base });
    renderApp('/compose');
    await to();
    await upload(new File(['name,city\nAda,London'], 'empty.csv', { type: 'text/csv' })).done;
    expect(await screen.findByText('No email addresses found in empty.csv.')).toBeInTheDocument();
  });
});

describe('Compose: sending', () => {
  it('posts the campaign, then shows a toast and goes to the Scheduled tab', async () => {
    const user = userEvent.setup();
    const api = stubApi({ ...base, [POST]: () => json(201, CREATED) });
    const { router } = renderApp('/compose');
    await fill(user);

    const before = Date.now();
    await user.click(sendButton());

    expect(
      await screen.findByText(/Scheduled 3 emails starting \d{1,2}:\d{2} [AP]M/),
    ).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/scheduled'));
    const { body, headers } = posted(api);
    expect(body).toMatchObject({
      subject: 'Hello there',
      body: 'First line',
      senderMode: 'rotate',
      senderId: null,
      recipients: ['ada@x.com', 'grace@y.org'],
      delayBetweenSeconds: 2,
      hourlyLimit: 200,
    });
    expect(Math.abs(new Date(String(body.startAt)).getTime() - before)).toBeLessThan(10_000); // "Send" means now
    expect(headers['Idempotency-Key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(api.calls.find((c) => c.key === POST)?.init).toMatchObject({ credentials: 'include' });
  });

  it('sends from the one chosen sender', async () => {
    const user = userEvent.setup();
    const api = stubApi({ ...base, [POST]: () => json(201, CREATED) });
    renderApp('/compose');
    await user.selectOptions(await screen.findByLabelText('From'), SENDERS[1]!.id);
    await fill(user);
    await user.click(sendButton());
    await waitFor(() => expect(api.count(POST)).toBe(1));
    expect(posted(api).body).toMatchObject({ senderMode: 'single', senderId: SENDERS[1]!.id });
  });

  it('trims the subject and sends the body exactly as typed', async () => {
    const user = userEvent.setup();
    const api = stubApi({ ...base, [POST]: () => json(201, CREATED) });
    renderApp('/compose');
    await fill(user, { subject: '  Padded subject  ', body: 'Line 1\n\nLine 3  ' });
    await user.click(sendButton());
    await waitFor(() => expect(api.count(POST)).toBe(1));
    expect(posted(api).body).toMatchObject({
      subject: 'Padded subject',
      body: 'Line 1\n\nLine 3  ',
    });
  });

  it('shows a spinner and blocks a second click while it is sending', async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const api = stubApi({
      ...base,
      [POST]: async () => {
        await gate;
        return json(201, CREATED);
      },
    });
    renderApp('/compose');
    await fill(user);

    await user.click(sendButton());
    const busy = await screen.findByRole('status', { name: 'Working' });
    expect(busy).toBeInTheDocument();
    expect(busy.closest('button')).toBeDisabled(); // the spinner sits inside the Send button
    await user.keyboard('{Enter}');
    expect(api.count(POST)).toBe(1);
    release();
    await screen.findByText(/Scheduled 3 emails/);
  });

  it("shows the API's own message when it refuses, and lets you try again with the same key", async () => {
    const user = userEvent.setup();
    let attempt = 0;
    const api = stubApi({
      ...base,
      [POST]: () =>
        ++attempt === 1
          ? apiError(409, 'NO_ACTIVE_SENDERS', 'There are no active senders.')
          : json(201, CREATED),
    });
    const { router } = renderApp('/compose');
    await fill(user);

    await user.click(sendButton());
    expect(await screen.findByText('There are no active senders.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/compose'); // stays, nothing is lost
    expect(sendButton()).toBeEnabled();

    await user.click(sendButton());
    await waitFor(() => expect(router.state.location.pathname).toBe('/scheduled'));
    // The same content is the same submission, so a retry after a dropped connection cannot double-schedule.
    expect(posted(api, 1).headers['Idempotency-Key']).toBe(
      posted(api, 0).headers['Idempotency-Key'],
    );
  });

  it('uses a NEW key when the content changed between attempts', async () => {
    const user = userEvent.setup();
    const api = stubApi({
      ...base,
      [POST]: () => apiError(500, 'INTERNAL_ERROR', 'Something went wrong'),
    });
    renderApp('/compose');
    await fill(user);
    await user.click(sendButton());
    await screen.findByText('Something went wrong');

    await user.type(screen.getByLabelText('Subject'), ' (edited)');
    await user.click(sendButton());
    await waitFor(() => expect(api.count(POST)).toBe(2));
    expect(posted(api, 1).headers['Idempotency-Key']).not.toBe(
      posted(api, 0).headers['Idempotency-Key'],
    );
  });

  it('refreshes the lists and counts after scheduling', async () => {
    const user = userEvent.setup();
    const api = stubApi({ ...base, [POST]: () => json(201, CREATED) });
    renderApp('/compose');
    await fill(user);
    await user.click(sendButton());
    await waitFor(() =>
      expect(api.count('GET /api/emails?tab=scheduled')).toBeGreaterThanOrEqual(1),
    );
    expect(api.count('GET /api/emails/counts')).toBeGreaterThanOrEqual(1);
  });

  it('says "1 email" for a single recipient', async () => {
    const user = userEvent.setup();
    stubApi({ ...base, [POST]: () => json(201, { ...CREATED, totalScheduled: 1 }) });
    renderApp('/compose');
    await fill(user, { to: 'solo@x.com ' });
    await user.click(sendButton());
    expect(await screen.findByText(/Scheduled 1 email starting/)).toBeInTheDocument();
  });
});

describe('Compose: Send Later', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Send later' }));
    return screen.findByRole('dialog', { name: 'Send Later' });
  };

  it('opens the popover with the presets from the design', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    const dialog = await open(user);
    for (const label of [
      'Tomorrow',
      'Tomorrow, 10:00 AM',
      'Tomorrow, 11:00 AM',
      'Tomorrow, 3:00 PM',
      'Cancel',
      'Done',
    ]) {
      expect(within(dialog).getByRole('button', { name: label })).toBeInTheDocument();
    }
    expect(within(dialog).getByLabelText('Pick date and time')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Done' })).toBeDisabled(); // nothing chosen yet
  });

  it('a chosen preset turns the button into "Send Later" and schedules for that time', async () => {
    const user = userEvent.setup();
    const api = stubApi({ ...base, [POST]: () => json(201, CREATED) });
    renderApp('/compose');
    await fill(user);

    const dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Tomorrow, 10:00 AM' }));
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Send Later' }));
    await waitFor(() => expect(api.count(POST)).toBe(1));

    const startAt = new Date(String(posted(api).body.startAt));
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    expect([
      startAt.getFullYear(),
      startAt.getMonth(),
      startAt.getDate(),
      startAt.getHours(),
      startAt.getMinutes(),
    ]).toEqual([tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 10, 0]);
  });

  it('Cancel and Escape leave the time unchanged', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    let dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Tomorrow, 3:00 PM' }));
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sendButton()).toBeInTheDocument(); // still plain "Send"

    dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Tomorrow, 3:00 PM' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sendButton()).toBeInTheDocument();
  });

  it('accepts a time typed into the date field, and refuses one in the past', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    const dialog = await open(user);
    const field = within(dialog).getByLabelText('Pick date and time');

    await user.type(field, '2000-01-01T09:00');
    expect(within(dialog).getByText('Pick a time in the future.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Done' })).toBeDisabled();

    await user.clear(field);
    await user.type(field, '2099-01-01T09:00');
    expect(within(dialog).queryByText('Pick a time in the future.')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Done' })).toBeEnabled();
  });

  it('"Send now instead" goes back to sending immediately', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    let dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Tomorrow' }));
    await user.click(within(dialog).getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'Send Later' })).toBeInTheDocument();

    dialog = await open(user);
    await user.click(within(dialog).getByRole('button', { name: 'Send now instead' }));
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
  });
});

describe('Compose: the editor toolbar', () => {
  const body = () => screen.getByRole('textbox', { name: 'Body' }) as HTMLTextAreaElement;

  it('shows the toolbar from the design; plain text cannot hold bold, italic and the rest, so those are greyed out with the reason', async () => {
    stubApi({ ...base });
    renderApp('/compose');
    await screen.findByRole('toolbar', { name: 'Formatting' });
    for (const name of [
      'Undo',
      'Redo',
      'Numbered list',
      'Bulleted list',
      'Indent',
      'Outdent',
      'Quote',
    ]) {
      expect(screen.getByRole('button', { name })).toBeEnabled();
    }
    for (const name of ['Bold', 'Italic', 'Underline', 'Strikethrough', 'Align', 'Text size']) {
      const button = screen.getByRole('button', { name });
      expect(button).toBeDisabled();
      expect(button.parentElement).toHaveAttribute('title', expect.stringContaining('plain text'));
    }
  });

  it('turns the selected lines into a bulleted list, and back', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await user.type(await screen.findByRole('textbox', { name: 'Body' }), 'one\ntwo');
    body().setSelectionRange(0, body().value.length);

    await user.click(screen.getByRole('button', { name: 'Bulleted list' }));
    expect(body().value).toBe('- one\n- two');

    body().setSelectionRange(0, body().value.length);
    await user.click(screen.getByRole('button', { name: 'Bulleted list' }));
    expect(body().value).toBe('one\ntwo');
  });

  it('numbers, quotes and indents', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await user.type(await screen.findByRole('textbox', { name: 'Body' }), 'a\nb');
    const selectAll = () => body().setSelectionRange(0, body().value.length);

    selectAll();
    await user.click(screen.getByRole('button', { name: 'Numbered list' }));
    expect(body().value).toBe('1. a\n2. b');
    selectAll();
    await user.click(screen.getByRole('button', { name: 'Quote' }));
    expect(body().value).toBe('> a\n> b');
    selectAll();
    await user.click(screen.getByRole('button', { name: 'Indent' }));
    expect(body().value).toBe('  > a\n  > b');
    selectAll();
    await user.click(screen.getByRole('button', { name: 'Outdent' }));
    expect(body().value).toBe('> a\n> b');
  });

  it('hides the hint once there is text', async () => {
    const user = userEvent.setup();
    stubApi({ ...base });
    renderApp('/compose');
    await user.type(await screen.findByRole('textbox', { name: 'Body' }), 'x');
    expect(screen.getByText('Type Your Reply…')).toHaveClass('invisible');
  });
});
