/**
 * Session type augmentation.
 *
 * Extends the express-session types to include our custom fields.
 * This file is imported by index.ts to ensure the augmentation is
 * available everywhere.
 */

import type { RequestHandler } from 'express';
import type { User, LegacyUser } from '@tcq/shared';
import { upgradeUser } from '@tcq/shared';
import { isAdmin } from './admin.js';
import type { AppSettingsManager } from './appSettingsManager.js';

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
 * Upgrade a session user persisted in the pre-multi-provider shape
 * (`{ ghid, ghUsername, … }`) to the provider-neutral one, in place on
 * read so a returning user is not forced to re-log-in. The `User` portion
 * goes through the shared `upgradeUser`; `isAdmin` is re-derived from the
 * upgraded record (the admin check now keys on `${provider}:${accountId}`).
 */
function upgradeSessionUser(raw: SessionUser): SessionUser {
  const { isAdmin: _staleAdmin, ...userPart } = raw;
  void _staleAdmin;
  const user = upgradeUser(userPart as unknown as User | LegacyUser);
  return { ...user, isAdmin: isAdmin(user) };
}

/**
 * Middleware that brings the session's user up to date with this server: one
 * stored in the pre-multi-provider shape is upgraded, so that a returning
 * user isn't forced to log in again, and whether they are an admin is decided
 * afresh, as a session can outlast a change to `ADMIN_USERNAMES`.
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
    // Legacy session users lack `provider`.
    if (!('provider' in user)) req.session.user = upgradeSessionUser(user);
    else user.isAdmin = isAdmin(user);
  }
  next();
};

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
