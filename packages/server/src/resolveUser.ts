/**
 * Resolve a `UserSelection` (committed by a client user-selector) into a full
 * `User`, provider-neutrally.
 *
 * Two selection shapes (see `UserSelectionSchema` in `@tcq/shared`):
 *   - `{ provider, accountId }` — a concrete account picked from the
 *     directory. We never trust client-supplied display fields, so the
 *     identity is re-resolved to an authoritative profile: first cheaply
 *     (it's the acting user, or already a meeting participant), otherwise via
 *     the provider's `resolveByAccountId`.
 *   - `{ handle }` — free text typed without picking a suggestion. Resolved
 *     to an account of the searcher's own provider: the searcher, one already
 *     known, or else whoever the provider's `resolveByHandle` finds (GitHub
 *     today). Falls back to an unverified `placeholder:` user.
 *
 * A synchronous fast path (`resolveSelectionsSync`) covers the cases that
 * don't need a provider API call, preserving the per-handler event ordering
 * that the socket handlers rely on when no network round-trip is needed (see
 * the note on the agenda-add handler). Only genuinely-remote lookups await.
 *
 * Provider lookups run on the app's shared API quota, so each user gets an
 * hourly budget of them (admins excepted), lookups that found nobody are
 * remembered for a while, and a batch looks each distinct selection up only
 * once. A lookup that is refused, remembered as failed, or fails outright
 * resolves as though the provider found nobody.
 */

import type { MeetingState, User, UserKey, UserSelection } from '@tcq/shared';
import { userKey, placeholderUser } from '@tcq/shared';
import { toPlainUser, type SessionUser } from './session.js';
import { isMockAuthEnabled } from './mockAuth.js';
import { providerById } from './auth/registry.js';
import { mockUserFromLogin, mockUserFromId } from './mockUser.js';
import { getKnownUser, getKnownUserByHandle } from './knownUsers.js';
import { RateLimiter, RATE_LIMITS } from './rateLimit.js';
import { warning, serialiseError } from './logger.js';
import { attributionFields } from './socketLogger.js';

/** How long a lookup that found nobody is remembered. */
const FAILED_LOOKUP_TTL_MS = 60 * 60 * 1000;

/** The most failed lookups remembered; the oldest are forgotten first. */
const MAX_FAILED_LOOKUPS = 10_000;

/** Each user's budget of provider lookups. */
const newLookupLimiter = () => new RateLimiter({ name: 'provider_lookups', ...RATE_LIMITS.providerLookups });
let lookupLimiter = newLookupLimiter();

/**
 * Lookups that recently found nobody, keyed by `lookupKey`, with when each
 * may be tried again. Kept in insertion order, so the first entry is always
 * the oldest.
 */
const failedLookups = new Map<string, number>();

/** Reset the lookup budget and the memory of failed lookups. Tests only. */
export function resetResolveUserForTesting(): void {
  lookupLimiter = newLookupLimiter();
  failedLookups.clear();
}

/**
 * Identifies the provider lookup a selection needs: a handle is looked up
 * through the searcher's provider, an account through its own. Handles are
 * matched case-insensitively.
 */
function lookupKey(session: SessionUser, sel: UserSelection): string {
  return 'handle' in sel
    ? `handle:${session.provider}:${sel.handle.toLowerCase()}`
    : `account:${sel.provider}:${sel.accountId}`;
}

/** Whether a lookup recently found nobody. */
function recentlyFailed(key: string): boolean {
  const retryAt = failedLookups.get(key);
  if (retryAt === undefined) return false;
  if (Date.now() < retryAt) return true;
  failedLookups.delete(key);
  return false;
}

/** Remember that a lookup found nobody. */
function rememberFailure(key: string): void {
  failedLookups.delete(key);
  failedLookups.set(key, Date.now() + FAILED_LOOKUP_TTL_MS);
  if (failedLookups.size > MAX_FAILED_LOOKUPS) {
    failedLookups.delete(failedLookups.keys().next().value!);
  }
}

/**
 * Run a provider lookup on behalf of `session`, or resolve null without
 * running it when it recently found nobody or the user's lookup budget is
 * spent. A lookup that throws (a timeout, a network failure) also resolves
 * null, but isn't remembered, since it may well succeed next time.
 */
async function guardedLookup(
  session: SessionUser,
  key: string,
  lookup: () => Promise<User | null> | undefined,
): Promise<User | null> {
  if (recentlyFailed(key)) return null;
  if (!session.isAdmin) {
    const budget = lookupLimiter.consume(userKey(session));
    if (!budget.allowed) {
      if (budget.firstRejection) {
        warning('rate_limited', { limiter: lookupLimiter.name, ...attributionFields(session) });
      }
      return null;
    }
  }
  let user: User | null;
  try {
    user = (await lookup()) ?? null;
  } catch (err) {
    warning('provider_lookup_failed', { lookup: key, error: serialiseError(err) });
    return null;
  }
  if (!user) rememberFailure(key);
  return user;
}

/**
 * Whether a selection refers to the acting user themselves — used by the
 * chair handler's "you can't remove yourself" guard, before resolution.
 * `{provider,accountId}` matches by key; `{handle}` matches the user's handle.
 */
export function selectionIsSelf(
  user: { provider: string; accountId: string; handle?: string },
  sel: UserSelection,
): boolean {
  if ('handle' in sel) return !!user.handle && user.handle.toLowerCase() === sel.handle.toLowerCase();
  return user.provider === sel.provider && user.accountId === sel.accountId;
}

/**
 * Find the user in the meeting who has a handle, without regard to case. Only
 * one provider's accounts are considered: a handle identifies an account only
 * within its provider, and anyone can take a name at another provider that
 * belongs to someone else at this one. Failing that, the name may have been
 * recorded in the meeting before, without an account.
 */
function findUserByHandle(meeting: MeetingState | undefined, provider: string, handle: string): User | undefined {
  if (!meeting) return undefined;
  const wanted = handle.toLowerCase();
  return (
    Object.values(meeting.users).find((u) => u.provider === provider && u.handle?.toLowerCase() === wanted) ??
    meeting.users[userKey(placeholderUser(handle))]
  );
}

/**
 * Resolve one selection without any network call, or return `null` when a
 * provider API round-trip is required (OAuth-mode account/handle not already
 * known). Mock-auth mode resolves everything synchronously (no API).
 */
function resolveSelectionSync(
  session: SessionUser,
  meeting: MeetingState | undefined,
  sel: UserSelection,
): User | null {
  if ('handle' in sel) {
    const handle = sel.handle;
    if (session.handle?.toLowerCase() === handle.toLowerCase()) return toPlainUser(session);
    const known = findUserByHandle(meeting, session.provider, handle);
    if (known) return known;
    // Server-wide known-users fallback: a handle seen on this server (in
    // another meeting, or at login) resolves without a provider round-trip.
    const seen = getKnownUserByHandle(session.provider, handle);
    if (seen) return seen;
    // Dev (mock-auth) mode: resolve synchronously via the seed-aware helper.
    if (isMockAuthEnabled()) return mockUserFromLogin(handle);
    return null;
  }
  const key = userKey(sel);
  if (userKey(session) === key) return toPlainUser(session);
  const known = meeting?.users[key as UserKey];
  if (known) return known;
  // Server-wide known-users fallback: an account seen anywhere on this server
  // resolves synchronously — essential for Google, which has no public
  // lookup-by-id for the async `resolveByAccountId` path to fall back on.
  const seen = getKnownUser(key);
  if (seen) return seen;
  // Dev mode: re-resolve a picked id via the seed (null if not a seed member).
  if (isMockAuthEnabled()) return mockUserFromId(sel.accountId);
  return null;
}

/** Resolve one selection, awaiting a provider lookup when the sync path can't. */
async function resolveSelection(
  session: SessionUser,
  meeting: MeetingState | undefined,
  sel: UserSelection,
): Promise<User | null> {
  const sync = resolveSelectionSync(session, meeting, sel);
  if (sync) return sync;
  const key = lookupKey(session, sel);
  if ('handle' in sel) {
    // Free-text path: resolve against the searcher's provider; an unresolved
    // handle becomes a placeholder so the typed name still renders.
    const resolved = await guardedLookup(session, key, () =>
      providerById(session.provider)?.resolveByHandle?.(sel.handle),
    );
    return resolved ?? placeholderUser(sel.handle);
  }
  // Picked-account path: re-resolve the identity to an authoritative profile.
  // Null (account gone, or provider has no id lookup) is surfaced to callers.
  return guardedLookup(session, key, () => providerById(sel.provider)?.resolveByAccountId?.(sel.accountId));
}

/**
 * Resolve a list of selections to `User[]`, synchronously when every entry
 * resolves without a network call (mirrors the old `resolvePresentersFor`
 * sync-return contract), otherwise as a Promise. Entries that can't be
 * resolved at all (e.g. a picked account that no longer exists) are dropped.
 */
export function resolveSelections(
  session: SessionUser,
  meeting: MeetingState | undefined,
  selections: UserSelection[],
): User[] | Promise<User[]> {
  const sync = selections.map((sel) => resolveSelectionSync(session, meeting, sel));
  if (sync.every((u): u is User => u !== null)) return sync;
  // Selections needing the same lookup share one.
  const pending = new Map<string, Promise<User | null>>();
  const resolveOnce = (sel: UserSelection) => {
    const key = lookupKey(session, sel);
    let promise = pending.get(key);
    if (!promise) {
      promise = resolveSelection(session, meeting, sel);
      pending.set(key, promise);
    }
    return promise;
  };
  return Promise.all(selections.map((sel, i) => sync[i] ?? resolveOnce(sel))).then((users) =>
    users.filter((u): u is User => u !== null),
  );
}

/** Resolve a single selection (await form). Null when it can't be resolved. */
export async function resolveOneSelection(
  session: SessionUser,
  meeting: MeetingState | undefined,
  sel: UserSelection,
): Promise<User | null> {
  return resolveSelection(session, meeting, sel);
}

/**
 * Resolve a typed handle (the free-text path) to a User, used where the wire
 * still carries a bare handle rather than a selection (a restored queue entry's `asUsername`).
 * Never null — an unresolved handle becomes a placeholder.
 */
export async function resolveHandle(
  session: SessionUser,
  meeting: MeetingState | undefined,
  handle: string,
): Promise<User> {
  const u = await resolveSelection(session, meeting, { handle });
  // resolveSelection on a `{handle}` only returns null in the (impossible)
  // case of a provider with no resolveByHandle; default to a placeholder.
  return u ?? placeholderUser(handle);
}

/**
 * Resolve a queue-restore "user ref" — the text inside the trailing `(…)` of a
 * copied queue line — to a `User`. The ref is one of two shapes, mirroring how
 * `QueuePanel.queueAsText` serialises an entry's author (`user.handle ?? userKey`):
 *   - a bare GitHub handle / free-text name (no colon) — resolved via the
 *     handle path (known participant → provider handle lookup → placeholder), or
 *   - a provider-qualified `provider:accountId` key (what Copy writes for a
 *     handle-less user, e.g. `google:1234…`) — resolved by key against the
 *     meeting / known-users cache / provider, so a Google/Microsoft/ORCID
 *     author round-trips to their real identity instead of degrading to a
 *     machine-key placeholder.
 * A GitHub handle can't contain a colon, so the colon cleanly discriminates the
 * two. Never null: an unresolvable ref becomes a placeholder so the entry still
 * renders (matching the typed-handle contract).
 */
export async function resolveUserRef(
  session: SessionUser,
  meeting: MeetingState | undefined,
  ref: string,
): Promise<User> {
  const colon = ref.indexOf(':');
  // A `provider:accountId` key requires a non-empty segment on each side.
  if (colon > 0 && colon < ref.length - 1) {
    const provider = ref.slice(0, colon);
    const accountId = ref.slice(colon + 1);
    const resolved = await resolveSelection(session, meeting, { provider, accountId });
    return resolved ?? placeholderUser(ref);
  }
  return resolveHandle(session, meeting, ref);
}
