import { callApi } from '@app/utils/api';
import { act } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocalAuthStore } from './localAuthStore';

vi.mock('@app/utils/api', () => ({ callApi: vi.fn() }));

describe('useLocalAuthStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocalAuthStore.setState(
      {
        authRequired: null,
        authenticated: false,
        username: null,
        isLoading: true,
      },
      false,
    );
  });

  it('restores the local cookie session without changing Cloud identity state', async () => {
    vi.mocked(callApi).mockResolvedValueOnce(
      new Response(JSON.stringify({ authRequired: true, authenticated: true, username: 'owner' }), {
        status: 200,
      }),
    );

    await act(async () => useLocalAuthStore.getState().fetchSession());

    expect(callApi).toHaveBeenCalledWith('/auth/session', {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    expect(useLocalAuthStore.getState()).toMatchObject({
      authRequired: true,
      authenticated: true,
      username: 'owner',
      isLoading: false,
    });
  });

  it('fails closed when session status cannot be reached', async () => {
    vi.mocked(callApi).mockRejectedValueOnce(new Error('offline'));

    await act(async () => useLocalAuthStore.getState().fetchSession());

    expect(useLocalAuthStore.getState()).toMatchObject({
      authRequired: true,
      authenticated: false,
      isLoading: false,
    });
  });

  it('logs in with a password and logs out by revoking the cookie session', async () => {
    vi.mocked(callApi)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, username: 'owner', expiresAt: 123 }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true }), { status: 200 }));

    await act(async () => {
      await useLocalAuthStore.getState().login('owner', 'a secure password');
    });
    expect(useLocalAuthStore.getState()).toMatchObject({ authenticated: true, username: 'owner' });
    expect(callApi).toHaveBeenNthCalledWith(
      1,
      '/auth/login',
      expect.objectContaining({
        method: 'POST',
        credentials: 'same-origin',
        body: JSON.stringify({ username: 'owner', password: 'a secure password' }),
      }),
    );

    await act(async () => useLocalAuthStore.getState().logout());

    expect(callApi).toHaveBeenNthCalledWith(
      2,
      '/auth/logout',
      expect.objectContaining({ method: 'POST', credentials: 'same-origin' }),
    );
    expect(useLocalAuthStore.getState()).toMatchObject({ authenticated: false, username: null });
  });
});
