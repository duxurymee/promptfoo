import { useLocalAuthStore } from '@app/stores/localAuthStore';
import { callApi } from '@app/utils/api';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AuthGuard from './AuthGuard';

vi.mock('@app/utils/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@app/utils/api')>()),
  callApi: vi.fn(),
}));

function renderGuard(initialPath: string) {
  const router = createMemoryRouter(
    [
      {
        element: <AuthGuard />,
        children: [
          { path: '/eval', element: <div>Private eval page</div> },
          { path: '/cloud-login', element: <div>Cloud configuration page</div> },
        ],
      },
      { path: '/login', element: <div>Login page</div> },
    ],
    { initialEntries: [initialPath] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('AuthGuard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocalAuthStore.setState({
      authRequired: null,
      authenticated: false,
      username: null,
      isLoading: true,
    });
  });

  afterEach(cleanup);

  it('preserves the deep link path, query, and hash when redirecting to login', async () => {
    vi.mocked(callApi).mockResolvedValueOnce(
      new Response(JSON.stringify({ authRequired: true, authenticated: false }), { status: 200 }),
    );

    const router = renderGuard('/eval?view=table#results');

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?redirect=%2Feval%3Fview%3Dtable%23results');
  });

  it('redirects unauthenticated owners away from Cloud API-key configuration', async () => {
    vi.mocked(callApi).mockResolvedValueOnce(
      new Response(JSON.stringify({ authRequired: true, authenticated: false }), { status: 200 }),
    );

    const router = renderGuard('/cloud-login');

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?redirect=%2Fcloud-login');
    expect(screen.queryByText('Cloud configuration page')).not.toBeInTheDocument();
  });

  it('allows pages when local authentication is disabled', async () => {
    vi.mocked(callApi).mockResolvedValueOnce(
      new Response(JSON.stringify({ authRequired: false, authenticated: false }), { status: 200 }),
    );

    renderGuard('/eval');

    expect(await screen.findByText('Private eval page')).toBeInTheDocument();
  });

  it('allows pages after restoring an authenticated owner session', async () => {
    vi.mocked(callApi).mockResolvedValueOnce(
      new Response(JSON.stringify({ authRequired: true, authenticated: true, username: 'owner' }), {
        status: 200,
      }),
    );

    renderGuard('/eval');

    expect(await screen.findByText('Private eval page')).toBeInTheDocument();
  });

  it('redirects back to login when a protected API response triggers session revalidation', async () => {
    vi.mocked(callApi)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ authRequired: true, authenticated: true, username: 'owner' }),
          {
            status: 200,
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ authRequired: true, authenticated: false }), { status: 200 }),
      );

    const router = renderGuard('/eval?view=table#results');
    await screen.findByText('Private eval page');
    window.dispatchEvent(new Event('promptfoo:local-auth-unauthorized'));

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(router.state.location.search).toBe('?redirect=%2Feval%3Fview%3Dtable%23results');
  });

  it('revalidates the session when the protected app regains focus', async () => {
    vi.mocked(callApi)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ authRequired: true, authenticated: true, username: 'owner' }),
          {
            status: 200,
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ authRequired: true, authenticated: false }), { status: 200 }),
      );

    const router = renderGuard('/eval');
    await screen.findByText('Private eval page');
    window.dispatchEvent(new Event('focus'));

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
  });
});
