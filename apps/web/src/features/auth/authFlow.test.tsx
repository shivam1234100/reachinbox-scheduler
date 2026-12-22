import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { describe, expect, it, vi } from 'vitest';
import { apiError, json, noContent, stubApi } from '../../test/fakeApi';
import { renderApp } from '../../test/renderApp';

const ME = {
  id: '6f1c2b8e-0000-4000-8000-000000000001',
  name: 'Ada Lovelace',
  email: 'ada@example.test',
  avatarUrl: 'https://example.test/ada.png',
};

describe('signed out', () => {
  it('redirects a protected page to /login, which links to Google', async () => {
    stubApi({ 'GET /api/auth/me': () => apiError(401, 'UNAUTHORIZED', 'Authentication required') });
    const { router } = renderApp('/scheduled');

    const link = await screen.findByRole('link', { name: /login with google/i });
    expect(router.state.location.pathname).toBe('/login');
    // A plain link, so the browser navigates and the Vite proxy forwards it to the API.
    expect(link).toHaveAttribute('href', '/api/auth/google');
  });

  it('redirects / to /login as well', async () => {
    stubApi({ 'GET /api/auth/me': () => apiError(401, 'UNAUTHORIZED', 'Authentication required') });
    const { router } = renderApp('/');
    await screen.findByRole('link', { name: /login with google/i });
    expect(router.state.location.pathname).toBe('/login');
  });

  it('shows a toast for ?error=access_denied and removes it from the URL', async () => {
    stubApi({ 'GET /api/auth/me': () => apiError(401, 'UNAUTHORIZED', 'Authentication required') });
    const { router } = renderApp('/login?error=access_denied');

    expect(await screen.findByText('Google sign-in was cancelled.')).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('ignores an unknown ?error value', async () => {
    stubApi({ 'GET /api/auth/me': () => apiError(401, 'UNAUTHORIZED', 'Authentication required') });
    // The toast store is module-global and keeps toasts from earlier tests, so assert on the
    // call itself rather than on what happens to be in the DOM.
    const toastError = vi.spyOn(toast, 'error');
    renderApp('/login?error=<script>');
    await screen.findByRole('link', { name: /login with google/i });
    expect(toastError).not.toHaveBeenCalled();
  });
});

describe('signed in', () => {
  it('sends / to /scheduled and shows avatar, name and email in the sidebar', async () => {
    stubApi({ 'GET /api/auth/me': () => json(200, ME) });
    const { router } = renderApp('/');

    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.getByText('ada@example.test')).toBeInTheDocument();
    const avatar = screen.getByRole('img', { name: 'Ada Lovelace' });
    expect(avatar).toHaveAttribute('src', 'https://example.test/ada.png');
    expect(avatar).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(
      screen.getByRole('button', { name: /account menu for ada lovelace/i }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/scheduled');
  });

  it('keeps a signed-in user off the login page', async () => {
    stubApi({ 'GET /api/auth/me': () => json(200, ME) });
    const { router } = renderApp('/login');
    await screen.findByText('Ada Lovelace');
    expect(router.state.location.pathname).toBe('/scheduled');
  });

  it('shows the name initials when the user has no avatar', async () => {
    stubApi({ 'GET /api/auth/me': () => json(200, { ...ME, avatarUrl: null }) });
    renderApp('/scheduled');
    expect(await screen.findByRole('img', { name: 'Ada Lovelace' })).toHaveTextContent('AL');
  });

  it('shows a 404 page for an unknown route', async () => {
    stubApi({ 'GET /api/auth/me': () => json(200, ME) });
    renderApp('/nope');
    expect(await screen.findByRole('heading', { name: /page not found/i })).toBeInTheDocument();
  });
});

describe('session check failures', () => {
  it('shows an error with Try again when the API is unreachable, then recovers', async () => {
    let healthy = false;
    const api = stubApi({
      'GET /api/auth/me': () => {
        if (!healthy) throw new TypeError('Failed to fetch');
        return json(200, ME);
      },
    });
    renderApp('/scheduled');

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reach the server/i);
    // It must NOT bounce to /login: the user may well be signed in.
    expect(screen.queryByRole('link', { name: /login with google/i })).not.toBeInTheDocument();

    healthy = true;
    await userEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(api.count('GET /api/auth/me')).toBe(2);
  });
});

/** Logout lives in the user card's menu: open the menu, then choose it. */
async function chooseLogout() {
  await userEvent.click(await screen.findByRole('button', { name: /account menu/i }));
  await userEvent.click(screen.getByRole('menuitem', { name: /logout/i }));
}

describe('logout', () => {
  it('posts to the API, goes to /login and does not re-ask who the user is', async () => {
    const api = stubApi({
      'GET /api/auth/me': () => json(200, ME),
      'POST /api/auth/logout': noContent,
    });
    const { router } = renderApp('/scheduled');

    await chooseLogout();

    await screen.findByRole('link', { name: /login with google/i });
    expect(router.state.location.pathname).toBe('/login');
    expect(api.count('POST /api/auth/logout')).toBe(1);
    expect(api.calls.find((c) => c.key === 'POST /api/auth/logout')?.init).toMatchObject({
      credentials: 'include',
    });
    expect(api.count('GET /api/auth/me')).toBe(1);
  });

  it('treats a 401 on logout as already signed out', async () => {
    stubApi({
      'GET /api/auth/me': () => json(200, ME),
      'POST /api/auth/logout': () => apiError(401, 'UNAUTHORIZED', 'Authentication required'),
    });
    const { router } = renderApp('/scheduled');
    await chooseLogout();
    await screen.findByRole('link', { name: /login with google/i });
    expect(router.state.location.pathname).toBe('/login');
  });

  it('"Log out of all devices" revokes every session on the server and goes to /login', async () => {
    const api = stubApi({
      'GET /api/auth/me': () => json(200, ME),
      'POST /api/auth/logout-all': noContent,
    });
    const { router } = renderApp('/scheduled');

    await userEvent.click(await screen.findByRole('button', { name: /account menu/i }));
    await userEvent.click(screen.getByRole('menuitem', { name: /log out of all devices/i }));

    await screen.findByRole('link', { name: /login with google/i });
    expect(router.state.location.pathname).toBe('/login');
    expect(api.count('POST /api/auth/logout-all')).toBe(1);
    expect(api.count('POST /api/auth/logout')).toBe(0);
  });

  it('stays signed in and tells the user when logout fails for another reason', async () => {
    stubApi({
      'GET /api/auth/me': () => json(200, ME),
      'POST /api/auth/logout': () => apiError(500, 'INTERNAL_ERROR', 'Something went wrong'),
    });
    const { router } = renderApp('/scheduled');
    await chooseLogout();

    expect(await screen.findByText('Could not log out. Please try again.')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/scheduled');
    expect(screen.getByText('Ada Lovelace')).toBeInTheDocument();
  });
});
