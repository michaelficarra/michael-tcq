import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import session from 'express-session';
import { createAuthRoutes } from './auth.js';
import { mockAuth } from './mockAuth.js';
import { sessionCookie } from './session.js';
import { RATE_LIMITS } from './rateLimit.js';
import { captureLog } from './test/captureLog.js';

/** The real `fetch`, for whatever a test's stand-in passes on. */
const realFetch = globalThis.fetch;
const realFetchOf = (input: string | URL | Request, init?: RequestInit) => realFetch(input as never, init);

/** Create a test app with session + auth routes, keeping its sessions in `store`. */
function createTestApp(store: session.MemoryStore) {
  const app = express();
  app.use(session({ ...sessionCookie(), store, secret: 'test', resave: false, saveUninitialized: false }));
  app.use(mockAuth);
  app.use('/auth', createAuthRoutes());
  // Who the session belongs to, whether it holds their access token, and
  // whether their user record does, which it must not.
  app.get('/who', (req, res) => {
    const user = req.session.user;
    res.json(
      user
        ? { handle: user.handle, hasToken: req.session.accessToken !== undefined, userHasToken: 'accessToken' in user }
        : null,
    );
  });
  return app;
}

async function listen(app: express.Express) {
  return new Promise<{ baseUrl: string; close: () => void }>((resolve) => {
    const server = app.listen(0, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        baseUrl: `http://localhost:${port}`,
        close: () => server.close(),
      });
    });
  });
}

describe('Auth routes', () => {
  let store: session.MemoryStore;
  let baseUrl: string;
  let close: () => void;

  beforeEach(async () => {
    store = new session.MemoryStore();
    ({ baseUrl, close } = await listen(createTestApp(store)));
    return () => close();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** How many sessions are stored. */
  const storedSessions = () =>
    new Promise<number>((resolve, reject) => {
      store.length((err, length) => (err ? reject(err) : resolve(length ?? 0)));
    });

  /** The access tokens that the stored sessions hold. */
  const storedTokens = () =>
    new Promise<string[]>((resolve, reject) => {
      store.all((err, sessions) =>
        err ? reject(err) : resolve(Object.values(sessions ?? {}).flatMap((s) => s.accessToken ?? [])),
      );
    });

  describe('GET /auth/github', () => {
    it('redirects to home in mock auth mode when OAuth is not configured', async () => {
      // Without GITHUB_CLIENT_ID, the handler redirects to home
      // (clearing the mockLoggedOut flag so mock auth can re-populate)
      const res = await fetch(`${baseUrl}/auth/github`, { redirect: 'manual' });

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/');
    });

    it('redirects to a safe returnTo path in mock auth mode', async () => {
      // A logged-out user deep-linking to a meeting should land back
      // on that meeting after the (mock) auth round-trip.
      const res = await fetch(`${baseUrl}/auth/github?returnTo=%2Fmeeting%2Ffoo`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/meeting/foo');
    });

    // Open-redirect guard: anything that the browser might resolve to a
    // different origin must be rejected — otherwise an attacker could
    // craft phishing links that bounce through our login endpoint.
    it('rejects protocol-relative returnTo', async () => {
      const res = await fetch(`${baseUrl}/auth/github?returnTo=%2F%2Fevil.com`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/');
    });

    it('rejects absolute-URL returnTo', async () => {
      const res = await fetch(`${baseUrl}/auth/github?returnTo=https%3A%2F%2Fevil.com`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/');
    });

    it('rejects backslash-prefixed returnTo', async () => {
      const res = await fetch(`${baseUrl}/auth/github?returnTo=%2F%5Cevil.com`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/');
    });

    it('ignores an over-long returnTo', async () => {
      const res = await fetch(`${baseUrl}/auth/github?returnTo=%2F${'a'.repeat(300)}`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/');
    });

    it('never rate-limits the mock-auth branch', async () => {
      for (let i = 0; i <= RATE_LIMITS.oauthStart.limit; i++) {
        const res = await fetch(`${baseUrl}/auth/github`, { redirect: 'manual' });
        expect(res.status).toBe(302);
      }
    });
  });

  describe('OAuth start rate limit', () => {
    const original = process.env.GITHUB_CLIENT_ID;
    beforeEach(() => {
      process.env.GITHUB_CLIENT_ID = 'test-client-id';
    });
    afterEach(() => {
      if (original === undefined) delete process.env.GITHUB_CLIENT_ID;
      else process.env.GITHUB_CLIENT_ID = original;
    });

    it('limits how often one address can start a login, answering in plain text', async () => {
      const { limit } = RATE_LIMITS.oauthStart;
      for (let i = 0; i < limit; i++) {
        expect((await fetch(`${baseUrl}/auth/github`, { redirect: 'manual' })).status).toBe(302);
      }

      const refused = await fetch(`${baseUrl}/auth/github`, { redirect: 'manual' });
      expect(refused.status).toBe(429);
      expect(refused.headers.get('content-type')).toMatch(/^text\/plain/);
      // 15 minutes after the first login, so a little less from now.
      const retryAfter = Number(refused.headers.get('retry-after'));
      expect(retryAfter).toBeGreaterThan(14 * 60);
      expect(retryAfter).toBeLessThanOrEqual(15 * 60);
      expect(await refused.text()).toBe('Too many attempts to sign in. Try again in 15m.');
    });

    it('does not count requests for an unknown provider', async () => {
      for (let i = 0; i <= RATE_LIMITS.oauthStart.limit; i++) {
        expect((await fetch(`${baseUrl}/auth/nonesuch`, { redirect: 'manual' })).status).toBe(404);
      }
      expect((await fetch(`${baseUrl}/auth/github`, { redirect: 'manual' })).status).toBe(302);
    });
  });

  describe('GET /auth/github/callback', () => {
    // The callback only exists for a *configured* provider; in mock-auth
    // mode (no credentials) it 404s before reaching the missing-code check.
    // Enable GitHub OAuth for this block so the 400 path is exercised; the
    // rest of the file deliberately runs in mock-auth mode.
    const original = process.env.GITHUB_CLIENT_ID;
    beforeEach(() => {
      process.env.GITHUB_CLIENT_ID = 'test-client-id';
    });
    afterEach(() => {
      if (original === undefined) delete process.env.GITHUB_CLIENT_ID;
      else process.env.GITHUB_CLIENT_ID = original;
    });

    it('returns 400 when authorisation code is missing', async () => {
      const res = await fetch(`${baseUrl}/auth/github/callback`);
      expect(res.status).toBe(400);
      expect(await res.text()).toBe('Couldn’t sign you in, as GitHub didn’t say who you are. Go back, and try again.');
    });

    it('returns 404 for an unknown / unconfigured provider', async () => {
      const res = await fetch(`${baseUrl}/auth/nope/callback?code=x`);
      expect(res.status).toBe(404);
    });
  });

  describe('OAuth state (CSRF defence)', () => {
    // State generation + validation only happen for a *configured* provider
    // (the mock-auth branch never round-trips through a real callback).
    const original = process.env.GITHUB_CLIENT_ID;
    beforeEach(() => {
      process.env.GITHUB_CLIENT_ID = 'test-client-id';
    });
    afterEach(() => {
      if (original === undefined) delete process.env.GITHUB_CLIENT_ID;
      else process.env.GITHUB_CLIENT_ID = original;
    });

    it('mints a state nonce on the authorize redirect and stores it on the session', async () => {
      const res = await fetch(`${baseUrl}/auth/github`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      const location = res.headers.get('location') ?? '';
      // The provider's authorize URL must carry our generated state...
      const state = new URL(location).searchParams.get('state');
      expect(state).toBeTruthy();
      // ...and the session (holding the same nonce) must be persisted.
      expect(res.headers.get('set-cookie')).toBeTruthy();
    });

    it('stops a login that it couldn’t note the start of, which would otherwise fail only on the way back', async () => {
      const capture = captureLog();
      vi.spyOn(store, 'set').mockImplementation((_sid, _session, done) => done?.(new Error('The store is down')));
      const res = await fetch(`${baseUrl}/auth/github`, { redirect: 'manual' });
      capture.restore();
      expect(res.status).toBe(500);
      expect(await res.text()).toBe('Couldn’t sign you in. Go back, and try again.');
      expect(capture.entries('session_save_failed')).toEqual([
        expect.objectContaining({
          severity: 'ERROR',
          provider: 'github',
          error: expect.objectContaining({ message: 'The store is down' }),
        }),
      ]);
    });

    it('rejects a callback with no state (defends against an unsolicited code)', async () => {
      // Code present, but no state and no prior session → cannot have been
      // initiated by us, so the code is never exchanged.
      const res = await fetch(`${baseUrl}/auth/github/callback?code=x`, { redirect: 'manual' });
      expect(res.status).toBe(400);
    });

    it('rejects a callback whose state does not match the session', async () => {
      // Establish a session carrying a freshly-minted nonce...
      const start = await fetch(`${baseUrl}/auth/github`, { redirect: 'manual' });
      const cookie = (start.headers.get('set-cookie') ?? '').split(';')[0];
      expect(cookie).toBeTruthy();
      // ...then replay the callback with a *different* state on that session.
      const res = await fetch(`${baseUrl}/auth/github/callback?code=x&state=not-the-real-nonce`, {
        headers: { cookie },
        redirect: 'manual',
      });
      expect(res.status).toBe(400);
    });

    /** The session cookie that a response sets, as a request would send it back. */
    const cookieFrom = (res: Response) => /tcq\.sid=[^;]+/.exec(res.headers.get('set-cookie') ?? '')?.[0] ?? '';

    /** Who the session with `cookie` belongs to. */
    const who = async (cookie: string) => (await fetch(`${baseUrl}/who`, { headers: { cookie } })).json();

    /**
     * Stand in for GitHub's token and profile endpoints, answering as `octocat`,
     * and send everything else, such as the test server, to the real `fetch`.
     * The catch-all api.github.com branch keeps the directory warm-up off the network.
     */
    function stubGitHub() {
      vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : (input as URL | Request).toString();
        if (url === 'https://github.com/login/oauth/access_token') {
          return Promise.resolve(Response.json({ access_token: 'gh-token' }));
        }
        if (url === 'https://api.github.com/user') {
          return Promise.resolve(Response.json({ id: 4242, login: 'octocat', name: 'The Octocat', company: 'GitHub' }));
        }
        if (url.startsWith('https://api.github.com/')) return Promise.resolve(Response.json([]));
        return realFetchOf(input, init);
      });
    }

    /** Start a login, from a page at `returnTo` if given, and complete it. */
    async function logIn(returnTo?: string) {
      const query = returnTo === undefined ? '' : `?returnTo=${encodeURIComponent(returnTo)}`;
      const start = await fetch(`${baseUrl}/auth/github${query}`, { redirect: 'manual' });
      const state = new URL(start.headers.get('location') ?? '').searchParams.get('state');
      const callback = await fetch(`${baseUrl}/auth/github/callback?code=x&state=${state}`, {
        headers: { cookie: cookieFrom(start) },
        redirect: 'manual',
      });
      return { start, state, callback };
    }

    it('signs the user in on a fresh session, keeping their access token, and leaves the old one signed out', async () => {
      stubGitHub();
      const { start, callback } = await logIn();
      expect(callback.status).toBe(302);
      expect(callback.headers.get('location')).toBe('/');

      // A new session ID, so that one fixed beforehand by somebody else is no use to them.
      expect(cookieFrom(callback)).not.toBe('');
      expect(cookieFrom(callback)).not.toBe(cookieFrom(start));
      expect(await who(cookieFrom(callback))).toEqual({ handle: 'octocat', hasToken: true, userHasToken: false });
      expect(await who(cookieFrom(start))).toBeNull();
    });

    it('signs the user out, and deletes the cookie with the attributes that its name calls for', async () => {
      stubGitHub();
      const { callback } = await logIn();
      // The cookie is named and set as in production for the sign-out alone,
      // as this app takes requests over HTTP, where none would be set.
      vi.stubEnv('NODE_ENV', 'production');
      const res = await fetch(`${baseUrl}/auth/logout`, {
        headers: { cookie: cookieFrom(callback) },
        redirect: 'manual',
      });
      expect(await storedSessions()).toBe(0);
      const cookie = res.headers.get('set-cookie') ?? '';
      expect(cookie).toMatch(/^__Host-tcq\.sid=;/);
      expect(cookie).toMatch(/Expires=Thu, 01 Jan 1970/);
      // Without both of these, browsers would ignore it, and keep the cookie.
      expect(cookie).toMatch(/; Path=\/;/);
      expect(cookie).toMatch(/; Secure/);
    });

    it('logs who signed out, whose session has gone by the time the request is logged', async () => {
      stubGitHub();
      const { callback } = await logIn();
      const capture = captureLog();
      await fetch(`${baseUrl}/auth/logout`, { headers: { cookie: cookieFrom(callback) }, redirect: 'manual' });
      await fetch(`${baseUrl}/auth/logout`, { redirect: 'manual' });
      capture.restore();
      // Nobody was signed in for the second.
      expect(capture.entries('user_signed_out')).toEqual([
        expect.objectContaining({
          severity: 'INFO',
          user: { provider: 'github', accountId: '4242', handle: 'octocat', isAdmin: false },
        }),
      ]);
    });

    it('lets go of the access token when mock auth signs its user out', async () => {
      stubGitHub();
      const { callback } = await logIn();
      // With no provider configured, the server is in mock auth mode.
      delete process.env.GITHUB_CLIENT_ID;
      await fetch(`${baseUrl}/auth/logout`, { headers: { cookie: cookieFrom(callback) }, redirect: 'manual' });
      expect(await storedTokens()).toEqual([]);
    });

    it('returns the user to the page they started from', async () => {
      stubGitHub();
      const { callback } = await logIn('/meeting/brave-otters-swim-quickly');
      expect(callback.headers.get('location')).toBe('/meeting/brave-otters-swim-quickly');
    });

    it('gives every login a state of its own', async () => {
      const states = await Promise.all([1, 2, 3].map(() => fetch(`${baseUrl}/auth/github`, { redirect: 'manual' })));
      const unique = new Set(states.map((res) => new URL(res.headers.get('location') ?? '').searchParams.get('state')));
      expect(unique.size).toBe(3);
    });

    it('refuses a login that the provider turns down, signing nobody in', async () => {
      vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : (input as URL | Request).toString();
        if (url === 'https://github.com/login/oauth/access_token')
          return Response.json({ error: 'bad_verification_code' });
        return realFetchOf(input, init);
      });
      const { start, callback } = await logIn();
      expect(callback.status).toBe(401);
      expect(await callback.text()).toBe('Couldn’t sign you in. Go back, and try again.');
      expect(await who(cookieFrom(start))).toBeNull();
    });
  });

  describe('GET /auth/logout', () => {
    it('redirects to home page', async () => {
      const res = await fetch(`${baseUrl}/auth/logout`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/');
    });

    it('keeps mock auth from signing the user straight back in', async () => {
      const res = await fetch(`${baseUrl}/auth/logout`, { redirect: 'manual' });
      expect(res.headers.get('set-cookie')).toBeTruthy();
      expect(await storedSessions()).toBe(1);
    });

    it('stores nothing for a visitor who was not signed in', async () => {
      vi.stubEnv('GITHUB_CLIENT_ID', 'test-client-id');
      const res = await fetch(`${baseUrl}/auth/logout`, { redirect: 'manual' });
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/');
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(await storedSessions()).toBe(0);
    });
  });

  describe('production with no providers (fail closed)', () => {
    // A production deploy missing its OAuth credentials must NOT fall back to
    // the mock-auth redirect — the `mock` branch is gated on a non-production
    // environment. With no enabled provider, `/auth/github` resolves to no
    // provider and 404s instead of bouncing through mock login.
    const original = process.env.NODE_ENV;
    beforeEach(() => {
      process.env.NODE_ENV = 'production';
    });
    afterEach(() => {
      if (original === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = original;
    });

    it('does not mock-redirect /auth/github; returns 404', async () => {
      const res = await fetch(`${baseUrl}/auth/github`, { redirect: 'manual' });
      expect(res.status).toBe(404);
    });
  });
});
