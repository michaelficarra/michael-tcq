/**
 * The provider-neutral authentication abstraction.
 *
 * TCQ historically spoke only GitHub OAuth. This interface generalises the
 * pieces an auth provider must supply so other OAuth providers (Google
 * OIDC, ORCID) can be added without the rest of the app knowing which one
 * a given account came from. The single GitHub implementation lives in
 * `./github.ts`; the set of enabled providers is assembled in
 * `./registry.ts`.
 *
 * All three target providers are OAuth 2.0 authorization-code flows, so the
 * interface is shaped around that: a provider hands back an authorization
 * URL, then exchanges the returned code for a profile. Anything that is not
 * universal across providers — most notably a searchable user directory —
 * is an optional capability.
 */

import type { SessionData } from 'express-session';
import type { User, DirectorySuggestion } from '@tcq/shared';
import type { MeetingState } from '@tcq/shared';
import type { SessionUser } from '../session.js';

/**
 * How long any single request to a provider's API may take. Every provider
 * call passes `AbortSignal.timeout(PROVIDER_TIMEOUT_MS)`, so a slow or
 * hung provider can't hold a login, lookup, or directory refresh open.
 */
export const PROVIDER_TIMEOUT_MS = 10_000;

/** Result of a successful OAuth callback: the resolved user plus, optionally,
 *  a server-held access token for later calls on the user's behalf. */
export interface OAuthProfile {
  user: User;
  /**
   * Server-only credential (e.g. for directory refreshes). Never sent to
   * clients. It is stored with the session, so leave it out unless something
   * will use it after the login: only GitHub's directory does.
   */
  accessToken?: string;
}

/**
 * Someone searching a directory: who they are, and the session holding the
 * credential, if any, with which to search on their behalf. A credential the
 * provider rejects is deleted from that session, so it isn't tried again.
 */
export interface Searcher {
  user: SessionUser;
  session: Pick<SessionData, 'accessToken'>;
}

/**
 * A searchable user directory backing the username-autocomplete dropdown
 * and agenda-import presenter resolution. Optional: only providers with a
 * meaningful directory (GitHub's org public-members) implement it. Mirrors
 * the existing functions exported from `githubDirectory.ts`.
 */
export interface DirectoryCapability {
  searchUsers(
    searcher: Searcher,
    query: string,
    meeting: MeetingState | undefined,
    limit: number,
  ): Promise<DirectorySuggestion[]>;
  searchUsersLocal(
    searcher: Searcher,
    query: string,
    meeting: MeetingState | undefined,
    limit: number,
  ): DirectorySuggestion[];
  resolvePresenterFromDirectory(
    searcher: Searcher,
    query: string,
    meeting: MeetingState | undefined,
  ): DirectorySuggestion | null;
  warmDirectory(searcher: Searcher): Promise<void>;
}

export interface AuthenticationProvider {
  /** Stable provider id — equals `User.provider` and the `/auth/:id` route segment. */
  readonly id: string;
  /** Human-readable name shown on the login button (e.g. "GitHub"). */
  readonly label: string;
  /** Whether this provider is configured (credentials present) and therefore usable. */
  readonly enabled: boolean;

  /** Build the provider's OAuth authorization URL to redirect the user to. */
  authorizationUrl(opts: { state?: string; redirectUri: string }): string;
  /** Exchange the authorization code for a user profile (and any access token). Null on failure. */
  exchangeCode(code: string, redirectUri: string): Promise<OAuthProfile | null>;

  /**
   * Resolve a typed-in handle to a full User — used for the free-text path
   * of chair/presenter entry. Returns null when the handle doesn't resolve
   * to a real account, which is remembered for a while. Throws when the
   * provider can't be asked, as in an outage, so that it's asked again.
   */
  resolveByHandle(handle: string): Promise<User | null>;

  /**
   * Resolve a stable account id to a full, authoritative User — used to
   * re-resolve a selection picked from the directory, so the server never
   * trusts client-supplied display fields or avatar URLs. Returns null when
   * the account no longer exists, and throws as `resolveByHandle` does.
   * Optional: a provider without stable-id
   * lookup can omit it (such selections then can't be validated).
   */
  resolveByAccountId?(accountId: string): Promise<User | null>;

  /** Synthesise an avatar URL for a stored user, where the provider can derive one. */
  avatarUrl(user: Pick<User, 'handle' | 'accountId'>): string;

  /** Optional searchable directory (autocomplete / agenda import). */
  readonly directory?: DirectoryCapability;
}
