/**
 * Authentication context.
 *
 * Fetches the current user from /api/me on mount. Provides the user
 * (or null if not authenticated), a loading flag, and a mockAuth flag
 * to all components.
 *
 * When OAuth is not configured on the server, mock auth sets a fake
 * user automatically, so the app behaves the same way — just with a
 * mock identity. The mockAuth flag lets the UI show a dev user-switcher.
 */

import { createContext, useContext, useEffect, useRef, useState, useCallback, type ReactNode } from 'react';
import type { User } from '@tcq/shared';
import { userKey } from '@tcq/shared';
import { startErrorTracking } from '../lib/reportError.js';
import { retryDelay } from '../lib/retryDelay.js';

// Channel name and storage key used to keep the logged-in identity in sync
// across tabs of the same browser. See the BroadcastChannel effect below.
// The marker stores the canonical user key (`${provider}:${accountId}`), or
// nothing while nobody is signed in. `isLikelySignedIn` reads it too.
const AUTH_CHANNEL_NAME = 'tcq:auth';
const AUTH_ID_STORAGE_KEY = 'tcq:auth:id';

// Kept in a tab in which somebody has gone off to sign in (see `noteSigningIn`).
const SIGNING_IN_STORAGE_KEY = 'tcq:auth:signing-in';

interface AuthState {
  /** The authenticated user, or null if not logged in. */
  user: User | null;

  /** True until the server first answers who is signed in. */
  loading: boolean;

  /** True when the server is using mock auth (no auth provider configured). */
  mockAuth: boolean;

  /** True when the current user has admin privileges. */
  isAdmin: boolean;

  /** Ask the server again who is signed in. */
  refreshUser: () => Promise<void>;

  /** Switch to a different mock user (dev only). Reloads auth state. */
  switchUser: (username: string) => Promise<void>;
}

const AuthContext = createContext<AuthState>({
  user: null,
  loading: true,
  mockAuth: false,
  isAdmin: false,
  refreshUser: async () => {},
  switchUser: async () => {},
});

/** Read the current auth state. */
// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthState {
  return useContext(AuthContext);
}

/**
 * Whether the server is likely to say that somebody is signed in, for what can't
 * wait for it to: somebody was when this browser last heard from it, or has
 * since left this tab to sign in. Where the browser keeps nothing, there is no
 * telling, so it is taken to be likely, as it is for most visits.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function isLikelySignedIn(): boolean {
  try {
    // The ID is empty once they have signed out, and missing if nobody has ever visited.
    return Boolean(localStorage.getItem(AUTH_ID_STORAGE_KEY) || sessionStorage.getItem(SIGNING_IN_STORAGE_KEY));
  } catch {
    return true;
  }
}

/** Note that somebody is leaving this tab to sign in, who is likely to be signed in once they are back. */
// eslint-disable-next-line react-refresh/only-export-components
export function noteSigningIn(): void {
  try {
    sessionStorage.setItem(SIGNING_IN_STORAGE_KEY, 'true');
  } catch {
    // It only makes coming back a little faster.
  }
}

/** Who is signed in, as the server tells it. */
interface Me {
  user: User;
  mockAuth: boolean;
  isAdmin: boolean;
  /** Whether the server passes errors in the app on to Sentry. */
  reportsErrors: boolean;
}

/** Ask the server who is signed in: null for nobody, or 'unknown' if it fails to answer. */
async function requestMe(): Promise<Me | null | 'unknown'> {
  try {
    const res = await fetch('/api/me');
    if (res.status === 401) return null;
    if (!res.ok) return 'unknown';
    const { mockAuth, isAdmin, reportsErrors, ...user } = await res.json();
    return { user, mockAuth: !!mockAuth, isAdmin: !!isAdmin, reportsErrors: !!reportsErrors };
  } catch {
    return 'unknown';
  }
}

/** Provider that fetches the current user on mount. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [mockAuth, setMockAuth] = useState(false);
  const [adminFlag, setAdminFlag] = useState(false);
  const [reportsErrors, setReportsErrors] = useState(false);

  // BroadcastChannel for cross-tab auth sync. Held in a ref because both the
  // listener effect and fetchMe need to access the same instance, and we want
  // to construct it exactly once per provider lifetime.
  const channelRef = useRef<BroadcastChannel | null>(null);

  // Counts the fetches started, so that each can tell whether it is still the
  // latest, as only the latest may say who is signed in.
  const fetchCountRef = useRef(0);

  // Fetch the current user from the server, trying again until it answers.
  // Until then, whoever was signed in still is: only the server can say that
  // nobody is, and it being restarted or out of reach doesn't.
  const fetchMe = useCallback(async () => {
    const count = ++fetchCountRef.current;
    const superseded = () => fetchCountRef.current !== count;

    let me = await requestMe();
    for (let failures = 1; me === 'unknown'; failures++) {
      await new Promise((resolve) => setTimeout(resolve, retryDelay(failures)));
      if (superseded()) return;
      me = await requestMe();
    }
    if (superseded()) return;

    setUser(me?.user ?? null);
    setAdminFlag(me?.isAdmin ?? false);
    if (me) setMockAuth(me.mockAuth);
    setReportsErrors(me?.reportsErrors ?? false);
    setLoading(false);

    // Compare the freshly observed identity against the marker persisted
    // by whichever tab last saw an auth change. If the marker is missing,
    // this is the first read in this browser — seed it without broadcasting,
    // since either no peer tabs exist or they're about to write the same
    // value themselves on their own initial fetchMe.
    const nextId = me ? userKey(me.user) : '';
    try {
      const marker = localStorage.getItem(AUTH_ID_STORAGE_KEY);
      if (marker === null) {
        localStorage.setItem(AUTH_ID_STORAGE_KEY, nextId);
      } else if (marker !== nextId) {
        localStorage.setItem(AUTH_ID_STORAGE_KEY, nextId);
        channelRef.current?.postMessage({ type: 'auth-changed' });
      }
    } catch {
      // localStorage may be unavailable (e.g. strict privacy modes); the
      // app still works, just without cross-tab sync.
    }
  }, []);

  useEffect(() => {
    // Intentional initial fetch; the eventual setState updates are async,
    // not synchronous within the effect body.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    fetchMe();
    // Counting on stops any fetch that is still trying.
    const fetchCount = fetchCountRef;
    return () => void fetchCount.current++;
  }, [fetchMe]);

  // Follow what happens on the page, for Sentry, once someone is signed in, as
  // the server takes reports from nobody else. In an effect, it waits until
  // the page has been shown.
  useEffect(() => {
    if (reportsErrors) void startErrorTracking();
  }, [reportsErrors]);

  // Subscribe to the auth-sync BroadcastChannel so login/logout/dev-switch
  // performed in any tab is reflected here. The receiver re-fetches /api/me
  // rather than reloading so ephemeral state (form drafts, scroll position,
  // open meeting context) is preserved. Identity changes propagate from
  // AuthContext through MeetingContext (see MeetingPage's setUser effect)
  // and force a WebSocket re-handshake via useSocketConnection's user-key
  // dependency.
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel(AUTH_CHANNEL_NAME);
    channelRef.current = channel;
    channel.onmessage = (event) => {
      if (event.data?.type === 'auth-changed') {
        fetchMe();
      }
    };
    return () => {
      channel.close();
      channelRef.current = null;
    };
  }, [fetchMe]);

  // Switch to a different mock user — calls the dev endpoint,
  // then refreshes auth state so the whole app updates.
  const switchUser = useCallback(
    async (username: string) => {
      const res = await fetch('/api/dev/switch-user', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username }),
      });
      if (res.ok) {
        // Re-fetch /api/me to update the whole auth state
        await fetchMe();
      }
    },
    [fetchMe],
  );

  return (
    <AuthContext value={{ user, loading, mockAuth, isAdmin: adminFlag, refreshUser: fetchMe, switchUser }}>
      {children}
    </AuthContext>
  );
}
