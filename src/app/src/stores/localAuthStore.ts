import { callApi } from '@app/utils/api';
import { create } from 'zustand';

interface LocalAuthState {
  authRequired: boolean | null;
  authenticated: boolean;
  username: string | null;
  isLoading: boolean;
  fetchSession: () => Promise<void>;
  login: (username: string, password: string) => Promise<boolean>;
  logout: () => Promise<void>;
}

export const useLocalAuthStore = create<LocalAuthState>((set) => ({
  authRequired: null,
  authenticated: false,
  username: null,
  isLoading: true,
  fetchSession: async () => {
    try {
      const response = await callApi('/auth/session', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!response.ok) {
        throw new Error('Unable to check local authentication session');
      }

      const data = await response.json();
      set({
        authRequired: data.authRequired === true,
        authenticated: data.authenticated === true,
        username: typeof data.username === 'string' ? data.username : null,
        isLoading: false,
      });
    } catch {
      set({ authRequired: true, authenticated: false, username: null, isLoading: false });
    }
  },
  login: async (username, password) => {
    try {
      const response = await callApi('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ username, password }),
      });
      if (!response.ok) {
        set({ authenticated: false, username: null });
        return false;
      }

      const data = await response.json();
      set({
        authRequired: true,
        authenticated: true,
        username: typeof data.username === 'string' ? data.username : username,
        isLoading: false,
      });
      return true;
    } catch {
      set({ authenticated: false, username: null });
      return false;
    }
  },
  logout: async () => {
    try {
      await callApi('/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
      });
    } catch {
      // Always clear the browser's local session state, even if the server is unavailable.
    } finally {
      set({ authRequired: true, authenticated: false, username: null, isLoading: false });
    }
  },
}));
