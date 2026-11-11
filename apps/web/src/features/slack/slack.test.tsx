import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { describe, expect, it, vi } from 'vitest';
import { apiError, json, noContent, SLACK_NOT_CONNECTED, stubApi } from '../../test/fakeApi';
import { renderApp } from '../../test/renderApp';

const ME = {
  id: '6f1c2b8e-0000-4000-8000-000000000001',
  name: 'Ada Lovelace',
  email: 'ada@example.test',
  avatarUrl: null,
};

const CONNECTED = {
  configured: true,
  connected: true,
  teamName: 'Acme Workspace',
  channel: '#email-alerts',
  connectedAt: '2026-11-11T10:00:00.000Z',
};

const signedIn = { 'GET /api/auth/me': () => json(200, ME) };
const SLACK = 'GET /api/integrations/slack';

describe('the Slack control in the header', () => {
  it('shows a Connect Slack link that navigates to the install route', async () => {
    stubApi({ ...signedIn });
    renderApp('/scheduled');

    const link = await screen.findByRole('link', { name: /connect slack/i });
    // A real link (not fetch): the browser has to leave for Slack, and the Vite proxy forwards it.
    expect(link).toHaveAttribute('href', '/api/integrations/slack/install');
  });

  it('says "not configured" when the server has no Slack app, and offers no way to connect', async () => {
    stubApi({
      ...signedIn,
      [SLACK]: () => json(200, { ...SLACK_NOT_CONNECTED, configured: false }),
    });
    renderApp('/scheduled');

    const notice = await screen.findByText(/slack not configured/i);
    expect(notice).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('link', { name: /connect slack/i })).not.toBeInTheDocument();
  });

  it('shows a quiet fallback if the status cannot be loaded, without breaking the page', async () => {
    stubApi({ ...signedIn, [SLACK]: () => apiError(500, 'INTERNAL_ERROR', 'boom') });
    renderApp('/scheduled');

    expect(await screen.findByText(/slack unavailable/i)).toBeInTheDocument();
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();
  });

  it('when connected, shows the channel instead of a Connect link', async () => {
    stubApi({ ...signedIn, [SLACK]: () => json(200, CONNECTED) });
    renderApp('/scheduled');

    expect(
      await screen.findByRole('button', { name: /slack connected to #email-alerts/i }),
    ).toHaveTextContent('#email-alerts');
    expect(screen.queryByRole('link', { name: /connect slack/i })).not.toBeInTheDocument();
  });

  it('the menu names the workspace and closes on Escape', async () => {
    stubApi({ ...signedIn, [SLACK]: () => json(200, CONNECTED) });
    renderApp('/scheduled');

    await userEvent.click(await screen.findByRole('button', { name: /slack connected/i }));
    const menu = screen.getByRole('menu');
    expect(
      within(menu).getByText(/alerts go to #email-alerts in acme workspace/i),
    ).toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('"Send test message" calls the API and confirms with a toast', async () => {
    const api = stubApi({
      ...signedIn,
      [SLACK]: () => json(200, CONNECTED),
      'POST /api/integrations/slack/test': () => json(200, { ok: true }),
    });
    renderApp('/scheduled');

    await userEvent.click(await screen.findByRole('button', { name: /slack connected/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: /send test message/i }));

    expect(await screen.findByText(/test message sent/i)).toBeInTheDocument();
    expect(api.count('POST /api/integrations/slack/test')).toBe(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument(); // the menu closed
  });

  it("a failing test message shows the API's own explanation and refreshes the status", async () => {
    let connected = true;
    const api = stubApi({
      ...signedIn,
      [SLACK]: () => json(200, connected ? CONNECTED : SLACK_NOT_CONNECTED),
      'POST /api/integrations/slack/test': () => {
        connected = false; // the server found the webhook dead and revoked the connection
        return apiError(
          409,
          'SLACK_CONNECTION_REVOKED',
          'Slack no longer accepts this connection. Reconnect Slack to continue.',
        );
      },
    });
    renderApp('/scheduled');

    await userEvent.click(await screen.findByRole('button', { name: /slack connected/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: /send test message/i }));

    expect(await screen.findByText(/reconnect slack to continue/i)).toBeInTheDocument();
    // The status was re-read, so the header now offers Connect Slack again.
    expect(await screen.findByRole('link', { name: /connect slack/i })).toBeInTheDocument();
    expect(api.count(SLACK)).toBe(2);
  });

  it('"Disconnect" calls DELETE, then the header goes back to Connect Slack', async () => {
    let connected = true;
    const api = stubApi({
      ...signedIn,
      [SLACK]: () => json(200, connected ? CONNECTED : SLACK_NOT_CONNECTED),
      'DELETE /api/integrations/slack': () => {
        connected = false;
        return noContent();
      },
    });
    renderApp('/scheduled');

    await userEvent.click(await screen.findByRole('button', { name: /slack connected/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: /disconnect/i }));

    expect(await screen.findByRole('link', { name: /connect slack/i })).toBeInTheDocument();
    expect(await screen.findByText(/slack disconnected/i)).toBeInTheDocument();
    expect(api.count('DELETE /api/integrations/slack')).toBe(1);
    expect(api.calls.find((c) => c.key === 'DELETE /api/integrations/slack')?.init).toMatchObject({
      credentials: 'include',
    });
  });

  it('a failed disconnect says so and stays connected', async () => {
    stubApi({
      ...signedIn,
      [SLACK]: () => json(200, CONNECTED),
      'DELETE /api/integrations/slack': () =>
        apiError(500, 'INTERNAL_ERROR', 'Something went wrong'),
    });
    renderApp('/scheduled');

    await userEvent.click(await screen.findByRole('button', { name: /slack connected/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: /disconnect/i }));

    expect(await screen.findByText('Something went wrong')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /slack connected/i })).toBeInTheDocument();
  });
});

describe('?slack=… after Slack sends the browser back', () => {
  it.each([
    ['connected', /slack connected\. a confirmation was posted/i],
    ['denied', /slack connection was cancelled/i],
    ['error', /could not connect slack/i],
  ])('?slack=%s shows a toast and tidies the URL', async (flash, text) => {
    stubApi({ ...signedIn });
    const { router } = renderApp(`/scheduled?slack=${flash}`);

    expect(await screen.findByText(text)).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.search).toBe(''));
    expect(router.state.location.pathname).toBe('/scheduled');
  });

  it('?slack=connected also refreshes the status, so the header shows the new channel', async () => {
    let connected = false;
    const api = stubApi({
      ...signedIn,
      [SLACK]: () => json(200, connected ? CONNECTED : SLACK_NOT_CONNECTED),
    });
    // The first status read happens before the callback finished storing the connection.
    connected = true;
    renderApp('/scheduled?slack=connected');

    expect(
      await screen.findByRole('button', { name: /slack connected to #email-alerts/i }),
    ).toBeInTheDocument();
    expect(api.count(SLACK)).toBeGreaterThanOrEqual(1);
  });

  it('an error sent to /?slack=error survives the redirect to the dashboard', async () => {
    // The API sends failures to FRONTEND_URL/?slack=error. "/" must not drop the query string.
    stubApi({ ...signedIn });
    const { router } = renderApp('/?slack=error');

    expect(await screen.findByText(/could not connect slack/i)).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/scheduled'));
  });

  it('ignores an unknown ?slack value', async () => {
    const toastSpy = vi.spyOn(toast, 'success');
    const toastError = vi.spyOn(toast, 'error');
    stubApi({ ...signedIn });
    const { router } = renderApp('/scheduled?slack=<script>');

    await screen.findByRole('link', { name: /connect slack/i });
    expect(toastSpy).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
    expect(router.state.location.search).toBe('?slack=<script>'); // left exactly as it was
  });

  it('keeps other query parameters when it removes ?slack', async () => {
    stubApi({ ...signedIn });
    const { router } = renderApp('/scheduled?slack=denied&keep=1');
    await screen.findByText(/slack connection was cancelled/i);
    await waitFor(() => expect(router.state.location.search).toBe('?keep=1'));
  });
});
