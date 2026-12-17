/**
 * Generic OAuth authentication routes, provider-agnostic.
 *
 * Mounted at `/auth`. Each enabled `AuthenticationProvider` (see
 * `./auth/registry.ts`) is reachable as:
 *
 * 1. GET /auth/:providerId          — redirect to the provider's auth page.
 * 2. GET /auth/:providerId/callback — exchange the code, store the user.
 * 3. GET /auth/logout               — delete the session and redirect home.
 *
 * When no provider is configured the server is in mock-auth mode: any
 * `/auth/:providerId` hit simply clears the logged-out flag so the mock
 * middleware repopulates a fake user on the next request.
 *
 * The resolved (provider-neutral) user is stored in the session and used to
 * identify the account throughout the app.
 */

import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import type { RequestHandler } from 'express';
import { sessionCookie, toSessionUser } from './session.js';
import { info, warning, error as logError, serialiseError } from './logger.js';
import { enabledProviders, getProvider } from './auth/registry.js';
import { isMockAuthEnabled } from './mockAuth.js';
import { recordUser } from './knownUsers.js';
import { RateLimiter, RATE_LIMITS, allowRequest } from './rateLimit.js';
import { attributionFields } from './socketLogger.js';

/** The longest `returnTo` path honoured; longer ones fall back to "/". */
const MAX_RETURN_TO_LENGTH = 300;

/**
 * Build the OAuth callback URL for a provider: `${base}/${providerId}/callback`,
 * where `base` is `OAUTH_CALLBACK_BASE_URL` (default `http://localhost:3000/auth`).
 * Provider-agnostic — set the base per deployment so each provider's derived
 * callback matches what its OAuth app is registered with.
 */
function callbackUrl(providerId: string): string {
  const base = process.env.OAUTH_CALLBACK_BASE_URL ?? 'http://localhost:3000/auth';
  return `${base}/${providerId}/callback`;
}

/**
 * Validate a candidate post-login redirect URL. Only same-origin paths are
 * allowed: must start with "/" but not "//" or "/\" (which browsers may
 * interpret as protocol-relative cross-origin URLs). Anything else returns
 * null so the caller falls back to "/" — this is the open-redirect guard
 * on the `returnTo` query parameter accepted by GET /auth/:providerId.
 * Paths longer than `MAX_RETURN_TO_LENGTH` are refused too, since the
 * value is stored in the session.
 */
function sanitiseReturnTo(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_RETURN_TO_LENGTH) return null;
  if (raw[0] !== '/') return null;
  if (raw[1] === '/' || raw[1] === '\\') return null;
  return raw;
}

/**
 * Public handler (no auth) for `GET /api/auth/providers`. Lists the login
 * options for the login page. In mock-auth mode it returns a single
 * pseudo-provider so the login page still offers a way back in after an
 * explicit logout.
 */
export const authProvidersHandler: RequestHandler = (_req, res) => {
  if (isMockAuthEnabled()) {
    // Mock-auth (dev) mode: a single pseudo-provider whose id routes to the
    // mock branch of GET /auth/:providerId. The client renders the `mock` id
    // as a distinct teal "Enter dev mode" button so it's never mistaken for a
    // real OAuth login; the label is only a fallback.
    res.json({ providers: [{ id: 'mock', label: 'Dev Mode' }], mockAuth: true });
    return;
  }
  // Either real providers are configured, or none are and we're in production
  // (mock auth disabled) — in the latter case the list is empty and the login
  // page simply offers no way in, which is the intended fail-closed behaviour.
  res.json({
    providers: enabledProviders().map((p) => ({ id: p.id, label: p.label })),
    mockAuth: false,
  });
};

export function createAuthRoutes(): Router {
  const router = Router();

  // Starting a login writes a session for a visitor who isn't signed in,
  // so it's limited per client address rather than per user.
  const loginStartLimiter = new RateLimiter({ name: 'oauth_start', ...RATE_LIMITS.oauthStart });

  // --- GET /auth/:providerId/callback ---
  // The provider redirects back here with an authorisation code. Exchange
  // it for a profile and store the user in the session. Registered before
  // the bare `/:providerId` route so the deeper path matches first.
  router.get('/:providerId/callback', async (req, res) => {
    const provider = getProvider(req.params.providerId);
    if (!provider) {
      res.status(404).send('You can’t sign in that way. Go back, and choose another.');
      return;
    }
    const code = req.query.code as string | undefined;
    if (!code) {
      res
        .status(400)
        .send(`Couldn’t sign you in, as ${provider.label} didn’t say who you are. Go back, and try again.`);
      return;
    }
    // CSRF defence: the `state` nonce we generated on GET /auth/:providerId and
    // stored in the session must round-trip back unchanged. Validate (and
    // single-use clear) it before exchanging the code, so an attacker can't
    // drive a victim's browser through a callback the victim never initiated
    // and silently log them in as the attacker (login CSRF).
    const state = typeof req.query.state === 'string' ? req.query.state : undefined;
    const expectedState = req.session.oauthState;
    delete req.session.oauthState;
    if (!state || !expectedState || state !== expectedState) {
      res.status(400).send('Couldn’t sign you in, as this isn’t the attempt you started. Go back, and try again.');
      return;
    }
    try {
      const profile = await provider.exchangeCode(code, callbackUrl(provider.id));
      if (!profile) {
        res.status(401).send('Couldn’t sign you in. Go back, and try again.');
        return;
      }
      const sessionUser = toSessionUser(profile.user);

      // Seed the server-wide known-users cache so this account resolves to a
      // real name + avatar wherever it's later referenced — covering users who
      // log in but haven't yet joined any meeting (the meeting-user write path
      // and boot restore cover the rest). Crucial for Google, which has no
      // public lookup-by-id to re-resolve a stored reference. Independent of
      // the session, so it runs before the regenerate below.
      recordUser(profile.user);

      // Capture the post-login landing spot before regenerating — regenerate
      // discards all existing session data (including `returnTo`).
      const redirectTo = req.session.returnTo ?? '/';

      // Rotate the session id on login. A privilege change (anonymous →
      // authenticated) should never keep the pre-login id: if an attacker has
      // fixed a known session id in the victim's browser, regenerating here
      // swaps it for a fresh one the attacker never saw — closing the
      // session-fixation gap the `state` nonce (login CSRF) doesn't cover.
      req.session.regenerate((regenErr) => {
        if (regenErr) {
          logError('session_regenerate_failed', { error: serialiseError(regenErr), provider: provider.id });
          res.status(500).send('Couldn’t sign you in. Go back, and try again.');
          return;
        }
        req.session.user = sessionUser;
        // Kept for later calls on the user's behalf, such as GitHub directory
        // refreshes, beside the user so that nothing takes it along with them.
        if (profile.accessToken) req.session.accessToken = profile.accessToken;

        // Fire-and-forget directory warm (no-op for providers without one),
        // given the new session, from which it deletes a token GitHub rejects.
        provider.directory?.warmDirectory({ user: sessionUser, session: req.session }).catch((err) => {
          warning('directory_warm_failed', { error: serialiseError(err), provider: provider.id });
        });

        // Persist the authenticated session before redirecting, so a request
        // that immediately hits a protected route sees it (the store is async
        // in production).
        req.session.save((saveErr) => {
          if (saveErr) {
            logError('session_save_failed', { error: serialiseError(saveErr), provider: provider.id });
            res.status(500).send('Couldn’t sign you in. Go back, and try again.');
            return;
          }
          res.redirect(redirectTo);
        });
      });
    } catch (err) {
      logError('oauth_error', { error: serialiseError(err), provider: provider.id });
      res.status(500).send('Couldn’t sign you in. Go back, and try again.');
    }
  });

  // --- GET /auth/logout ---
  // Delete the session and redirect home. Registered before `/:providerId`
  // so "logout" isn't captured as a provider id.
  router.get('/logout', (req, res) => {
    if (isMockAuthEnabled()) {
      // Keep the session, with a flag so the mock middleware doesn't put the
      // user straight back.
      delete req.session.user;
      delete req.session.accessToken;
      req.session.mockLoggedOut = true;
      req.session.save(() => {
        res.redirect('/');
      });
      return;
    }

    // Nobody to log out, so don't write to the session store: anyone can make
    // this request, as often as they like.
    if (!req.session.user) {
      res.redirect('/');
      return;
    }

    // The access log can't say who it was, as the session is gone by then.
    info('user_signed_out', attributionFields(req.session.user));
    req.session.destroy((err) => {
      if (err) logError('session_destroy_failed', { error: serialiseError(err) });
      // This logs the browser out even if the session couldn't be deleted.
      const { name, cookie } = sessionCookie();
      res.clearCookie(name, cookie);
      res.redirect('/');
    });
  });

  // --- GET /auth/:providerId ---
  // Redirect to the provider's authorisation page.
  router.get('/:providerId', (req, res) => {
    // Allow callers (e.g. LoginPage) to specify where to land after login.
    // Validated to reject open-redirect attempts.
    const returnTo = sanitiseReturnTo(req.query.returnTo);

    if (isMockAuthEnabled()) {
      // Mock-auth mode: any provider id just clears the logged-out flag.
      // The mock middleware repopulates the user on the next request, so we
      // can land directly on the requested URL.
      delete req.session.mockLoggedOut;
      res.redirect(returnTo ?? '/');
      return;
    }

    const provider = getProvider(req.params.providerId);
    if (!provider) {
      res.status(404).send('You can’t sign in that way. Go back, and choose another.');
      return;
    }

    // A plain-text refusal, since this is a top-level navigation the
    // browser shows as a page.
    if (
      !allowRequest(
        res,
        loginStartLimiter,
        req.ip ?? 'unknown',
        (retryIn) => `Too many attempts to sign in. Try again in ${retryIn}.`,
        { plainText: true, logFields: { ip: req.ip, provider: provider.id } },
      )
    ) {
      return;
    }

    // Stash the requested URL so the callback can redirect back to it.
    if (returnTo) req.session.returnTo = returnTo;

    // CSRF defence: mint a single-use random `state`, persist it on the
    // session, and hand it to the provider. The callback rejects any response
    // whose `state` doesn't match this value. Save explicitly before
    // redirecting — the session store is async in production, so the nonce
    // must be durably written before the provider bounces the user back.
    const state = randomBytes(16).toString('hex');
    req.session.oauthState = state;
    req.session.save((err) => {
      if (err) {
        logError('session_save_failed', { error: serialiseError(err), provider: provider.id });
        res.status(500).send('Couldn’t sign you in. Go back, and try again.');
        return;
      }
      res.redirect(provider.authorizationUrl({ state, redirectUri: callbackUrl(provider.id) }));
    });
  });

  return router;
}
