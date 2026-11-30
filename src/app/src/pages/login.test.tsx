import { useLocalAuthStore } from '@app/stores/localAuthStore';
import { callApi } from '@app/utils/api';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LoginPage from './login';

vi.mock('@app/utils/api', () => ({ callApi: vi.fn() }));

describe('Local LoginPage', () => {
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

  it('submits the local username and password and returns to the safe deep link', async () => {
    vi.mocked(callApi)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ authRequired: true, authenticated: false }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, username: 'owner', expiresAt: 123 }), {
          status: 200,
        }),
      );
    const router = createMemoryRouter(
      [
        { path: '/login', element: <LoginPage /> },
        { path: '/eval/example', element: <div>Eval</div> },
      ],
      { initialEntries: ['/login?redirect=%2Feval%2Fexample%3Fview%3Dtable'] },
    );
    render(<RouterProvider router={router} />);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Username'), 'owner');
    await user.type(screen.getByLabelText('Password'), 'a secure password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/eval/example'));
    expect(router.state.location.search).toBe('?view=table');
    expect(callApi).toHaveBeenNthCalledWith(
      2,
      '/auth/login',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        body: JSON.stringify({ username: 'owner', password: 'a secure password' }),
      }),
    );
  });

  it('uses the default in-app route after success when the redirect points outside the app', async () => {
    vi.mocked(callApi)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ authRequired: true, authenticated: false }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, username: 'owner', expiresAt: 123 }), {
          status: 200,
        }),
      );
    const router = createMemoryRouter(
      [
        { path: '/login', element: <LoginPage /> },
        { path: '/eval', element: <div>Eval home</div> },
      ],
      { initialEntries: ['/login?redirect=https%3A%2F%2Fattacker.invalid'] },
    );
    render(<RouterProvider router={router} />);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Username'), 'owner');
    await user.type(screen.getByLabelText('Password'), 'a secure password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('Eval home')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/eval');
  });

  it('shows a generic error without revealing server details after login failure', async () => {
    vi.mocked(callApi)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ authRequired: true, authenticated: false }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Internal detail' }), { status: 401 }),
      );
    const router = createMemoryRouter([{ path: '/login', element: <LoginPage /> }], {
      initialEntries: ['/login'],
    });
    render(<RouterProvider router={router} />);
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Username'), 'owner');
    await user.type(screen.getByLabelText('Password'), 'wrong password');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/unable to sign in/i);
    expect(screen.queryByText('Internal detail')).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/login');
  });
});
