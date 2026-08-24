/**
 * The device token this browser holds.
 *
 * Kept in localStorage rather than a cookie: the token is a bearer credential
 * for an API on the same origin as the client, and storing it explicitly makes
 * "sign this browser out" a thing the app can actually do.
 */

import { create } from 'zustand';
import type { MeResult } from '@landrop/shared';

const TOKEN_KEY = 'landrop.token';
const DEVICE_KEY = 'landrop.deviceId';

/**
 * Read synchronously at module load so the very first request already carries
 * the header — an async hydrate would 401 the initial listing.
 */
function readStored(): { token: string | null; deviceId: string | null } {
  try {
    return {
      token: localStorage.getItem(TOKEN_KEY),
      deviceId: localStorage.getItem(DEVICE_KEY),
    };
  } catch {
    return { token: null, deviceId: null };
  }
}

const stored = readStored();

/** The single source the fetch wrapper reads; not React state. */
let currentToken: string | null = stored.token;
export const getToken = (): string | null => currentToken;

interface AuthState {
  token: string | null;
  deviceId: string | null;
  me: MeResult | null;
  /** True once we know whether the stored token is actually good. */
  checked: boolean;

  setSession(session: { token: string; deviceId: string }): void;
  setMe(me: MeResult | null): void;
  setChecked(checked: boolean): void;
  signOut(): void;
}

export const useAuth = create<AuthState>((set) => ({
  token: stored.token,
  deviceId: stored.deviceId,
  me: null,
  checked: false,

  setSession({ token, deviceId }) {
    currentToken = token;
    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(DEVICE_KEY, deviceId);
    } catch {
      /* private mode: the session lasts as long as the tab */
    }
    set({ token, deviceId, checked: true });
  },

  setMe(me) {
    set({ me });
  },

  setChecked(checked) {
    set({ checked });
  },

  signOut() {
    currentToken = null;
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(DEVICE_KEY);
    } catch {
      /* ignore */
    }
    set({ token: null, deviceId: null, me: null, checked: true });
  },
}));
