/**
 * Sessions: the cookie that names one, the user it holds, and what each
 * request does with them. Also extends the express-session types to include
 * our custom fields.
 */

import type { RequestHandler } from 'express';
import type { User } from '@tcq/shared';
import { isAdmin } from './admin.js';
import type { AppSettingsManager } from './appSettingsManager.js';
import { error as logError, serialiseError } from './logger.js';

/**
 * The session cookie's name and attributes, as express-session's options take
 * them. Whatever deletes the cookie has to give the same ones.
 *
 * In production the name has the `__Host-` prefix, with which browsers accept
 * the cookie only from this very host. Without it, a page elsewhere under the
 * registered domain could set one for the whole domain, and have its visitors
 * use TCQ in a session of its choosing. The prefix calls for `Secure`, which
 * needs HTTPS, so development does without both.
 */
export function sessionCookie() {
  const secure = process.env.NODE_ENV === 'production';
  return {
    name: secure ? '__Host-tcq.sid' : 'tcq.sid',
    cookie: {
      path: '/',
      secure,
      httpOnly: true,
      // Secondary CSRF defence behind the OAuth `state` nonce: the browser won't
      // attach the session cookie to cross-site requests. `lax` (not `strict`)
      // still sends it on the top-level navigation back from the OAuth provider's
      // callback redirect, which is exactly the flow we need to keep working.
      sameSite: 'lax',
      maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
    },
  } as const;
}

/**
 * The authenticated user as stored on the session. `User` plus a cached
 * `isAdmin` flag — computed on login (`toSessionUser`) and at the start of
 * each request (`refreshSessionUser`), so handlers read a typed property
 * instead of re-parsing the admin env var.
 *
 * Because a `SessionUser` is accepted wherever a `User` is, the type checker
 * doesn't notice one escaping: anything that stores or sends a user reduces
 * it with `toPlainUser` or `toClientUser` first. It holds no credential, so
 * one that escapes reveals only whether its user is an admin.
 */
export type SessionUser = User & { isAdmin: boolean };

/** Attach `isAdmin` to a User to produce the session-shaped record. */
export function toSessionUser(user: User): SessionUser {
  return { ...user, isAdmin: isAdmin(user) };
}

/**
 * The fields of a `User` that make up their profile. Requiring every field
 * here makes adding one to `User` a compile error until it is listed.
 * `isPremium` is excluded because it is never stored, only stamped on users
 * as they are sent to clients.
 */
const PROFILE_FIELDS = Object.keys({
  provider: true,
  accountId: true,
  handle: true,
  name: true,
  organisation: true,
  avatarUrl: true,
  email: true,
} satisfies Record<Exclude<keyof User, 'isPremium'>, true>) as (keyof User)[];

/**
 * Reduce a user to their profile, leaving behind anything else the object
 * carries, such as a session user's `isAdmin`. Always returns a new object.
 */
export function toPlainUser(user: User): Omit<User, 'isPremium'> {
  return Object.fromEntries(
    PROFILE_FIELDS.filter((field) => user[field] !== undefined).map((field) => [field, user[field]]),
  ) as unknown as Omit<User, 'isPremium'>;
}

/** Whether a user carries nothing beyond their profile. */
export function isPlainUser(user: User): boolean {
  return Object.keys(user).every((key) => (PROFILE_FIELDS as string[]).includes(key));
}

/**
 * Middleware that brings the session's user up to date with this server:
 * whether they are an admin is decided afresh, as a session can outlast a
 * change to `ADMIN_USERNAMES`.
 */
export const refreshSessionUser: RequestHandler = (req, _res, next) => {
  const user = req.session?.user;
  if (user) {
    // Sessions stored before the access token moved out of the user still
    // keep it there. Sessions last 7 days, so this can go once the move has
    // been deployed for that long.
    const stored = user as SessionUser & { accessToken?: string };
    if (stored.accessToken !== undefined) {
      req.session.accessToken = stored.accessToken;
      delete stored.accessToken;
    }
    user.isAdmin = isAdmin(user);
  }
  next();
};

/**
 * Run `middleware` only for the request that opens a Socket.IO connection,
 * which is the one the connection keeps, along with its session. A client that
 * can't use WebSockets makes a further request for each message it sends or
 * receives, and looking up the session for all of them would cost a read from
 * Firestore each time.
 *
 * A failure is logged here, as Socket.IO refuses the connection without saying
 * what went wrong.
 */
export function onHandshake(middleware: RequestHandler): RequestHandler {
  return (req, res, next) => {
    // The engine answers the handshake with an ID for the connection, which
    // names it in every later request.
    const { _query: query } = req as unknown as { _query: { sid?: string } };
    if (query.sid) next();
    else {
      middleware(req, res, (err?: unknown) => {
        if (err) logError('socket_handshake_failed', { error: serialiseError(err) });
        next(err);
      });
    }
  };
}

/**
 * Reduce a SessionUser to what its own client may see: the user's profile
 * and the two flags below. Use at every API boundary that returns the
 * current user.
 *
 * Both `isAdmin` and `isPremium` use the omit-when-false strategy: each
 * field is only present (`: true`) when the user qualifies and is omitted
 * entirely otherwise. Saves the `"isAdmin":false` / `"isPremium":false`
 * overhead on every /api/me response for the common case; the client
 * already treats absence as falsy.
 *
 * `isPremium` is re-evaluated per response (not cached on the session)
 * against the admin-managed premium list, mirroring the Socket.IO
 * broadcast path's `stampPremium`, so admin toggles take effect on the
 * next response without forcing a re-login.
 */
export function toClientUser(
  user: SessionUser,
  appSettings: AppSettingsManager,
): User & { isAdmin?: true; isPremium?: true } {
  const result: User & { isAdmin?: true; isPremium?: true } = toPlainUser(user);
  if (user.isAdmin) result.isAdmin = true;
  if (appSettings.isPremium(user)) result.isPremium = true;
  return result;
}

declare module 'express-session' {
  interface SessionData {
    /** The authenticated GitHub user, set after OAuth callback. */
    user?: SessionUser;

    /**
     * The OAuth bearer obtained at the end of the GitHub OAuth callback,
     * with which the user directory searches GitHub on `user`'s behalf. Kept
     * beside the user rather than in it, so that nothing which stores or
     * sends the user can take it along.
     */
    accessToken?: string;

    /**
     * URL to redirect to after authentication. Set when an
     * unauthenticated user tries to access a protected route.
     */
    returnTo?: string;

    /**
     * When true, mock auth will not auto-populate a user.
     * Set by /auth/logout in mock auth mode to allow testing the logged-out state.
     */
    mockLoggedOut?: boolean;

    /**
     * Single-use CSRF token for the OAuth round-trip. Generated and stored
     * when `GET /auth/:providerId` redirects to the provider, then required to
     * match the `state` query param on the callback before the code is
     * exchanged. Defends against login CSRF — an attacker can't complete a
     * sign-in the user never initiated. Cleared on the callback (success or
     * failure) so each value is used at most once.
     */
    oauthState?: string;
  }
}
