/**
 * Rate limiting for actions whose cost to the server is out of proportion to
 * the effort of requesting them: creating meetings, importing agendas (an
 * outbound fetch), username lookups, Socket.IO events, reading a meeting's log
 * back from the store, and, for visitors who aren't signed in, starting an
 * OAuth login (a session write). It also limits
 * lookups of meetings that don't exist, with which someone could find
 * meetings by guessing (see `MeetingLookups`).
 *
 * State is held in process memory, so it is shared correctly only because
 * TCQ runs as a single server process, and it resets on restart. That is
 * acceptable for limits whose purpose is to stop one client consuming a
 * disproportionate share of the server rather than to meter usage exactly.
 */

import type { Response } from 'express';
import { userKey } from '@tcq/shared';
import type { SessionUser } from './session.js';
import { warning } from './logger.js';
import { attributionFields } from './socketLogger.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * Every rate limit, in one place. Each is set at 2–3× the most a legitimate
 * user plausibly needs. All are keyed per user except `oauthStart`, which
 * runs before anyone is signed in and is keyed per client IP;
 * `meetingLookupMisses` and `clientErrors`, which are keyed per client IP for
 * those who aren't signed in; and those on what is sent to Sentry, which are
 * for everyone together.
 */
export const RATE_LIMITS = {
  /** Meetings a user can create. */
  meetingCreation: { limit: 5, windowMs: DAY },
  /**
   * Agenda imports, URL and file together. Reading an agenda, which can fetch
   * a document, and adding what was chosen from it are each limited to this
   * many. The app reads before it adds, so whoever reaches the limit hears of it
   * before they have chosen anything.
   */
  agendaImport: { limit: 15, windowMs: DAY },
  /**
   * Username autocomplete requests that may search the provider's whole
   * directory. Past this, the people the server knows are still suggested.
   */
  autocomplete: { limit: 50, windowMs: MINUTE },
  /**
   * Inbound Socket.IO events of any kind, a long one counting as several (see
   * `eventCost`). `scripts/lib/meetingClient.mjs` paces its events to stay
   * below this, so a change here may need one there.
   */
  socketEvents: { limit: 40, windowMs: 10 * SECOND },
  /**
   * Points of order that a user raises in a meeting, each including the first
   * writing of its reason. Each can move whatever is below the points of order
   * on everyone else's page, so one person mustn't be able to keep it moving.
   */
  pointsOfOrder: { limit: 10, windowMs: 5 * MINUTE },
  /**
   * Rewordings by a user of their points of order in a meeting. One moves
   * other people's pages only on the Queue tab, and only if the reason takes
   * more or fewer lines than it did, so many more are allowed. They are counted
   * apart from `pointsOfOrder`, so that correcting a reason never uses up the
   * chance to report another problem.
   */
  pointOfOrderEdits: { limit: 50, windowMs: 5 * MINUTE },
  /**
   * User lookups that spend the app's shared GitHub/ORCID credentials. Only a
   * name that neither the meeting nor the server knows needs one. GitHub
   * allows those credentials 5,000 an hour, so it would take 50 users to
   * spend them all, which would leave every name typed in any meeting
   * unresolved for the rest of the hour.
   */
  providerLookups: { limit: 100, windowMs: HOUR },
  /**
   * Reports of errors in the app, from each user, or from each address for
   * those who aren't signed in. Each page sends at most 5 (`MAX_REPORTS` in the
   * client's `reportError.ts`).
   */
  clientErrors: { limit: 15, windowMs: HOUR },
  /** Errors in the app sent on to Sentry. Its free plan takes 5,000 a month, and this comes to at most 4,650. */
  sentryEvents: { limit: 150, windowMs: DAY },
  /**
   * The same error sent on to Sentry. Everyone in a meeting can meet one at
   * once, and it mustn't leave no room for any other that day. This many show
   * whether it affects one person or everyone, and the log has them all.
   */
  sentrySameError: { limit: 25, windowMs: DAY },
  /**
   * Starts of an OAuth login, per client IP. Sessions last a week, so at a
   * meeting that is held every few months, nearly everyone in the room signs in
   * again as it opens, all from the venue's address, and some on 2 devices or
   * twice. This allows for a room of 150 or so.
   */
  oauthStart: { limit: 500, windowMs: 15 * MINUTE },
  /**
   * Lookups of meetings that don't exist (see `MeetingLookups`), from each
   * user, or from each address for the sign-in page and Join. They bound how
   * fast someone can guess at meeting IDs. Only those that find nothing are
   * counted, so a whole room that shares an address and opens the same link
   * spends none of it; a person finds nothing only by following a stale link
   * or mistyping an ID.
   */
  meetingLookupMisses: { limit: 30, windowMs: 15 * MINUTE },
  /**
   * Reads of a meeting's log that a user causes, of a log that isn't in
   * memory, because nobody has needed it for a while (see
   * `MeetingManager.unloadIdleLogs`). One reads every entry from the store,
   * up to `MAX_LOG_ENTRIES` of them, at a price for each. Someone who opens
   * a few past meetings to look something up causes a few.
   */
  logReads: { limit: 20, windowMs: HOUR },
} as const satisfies Record<string, { limit: number; windowMs: number }>;

/** The outcome of `RateLimiter.consume` or `check`. */
export type RateLimitResult = { allowed: true } | RateLimitRejection;

/** A `RateLimitResult` that refuses the request. */
export interface RateLimitRejection {
  allowed: false;
  /** How long until enough of the oldest hits leave the window to make room. */
  retryAfterMs: number;
  /**
   * True for the first rejection since this key's last allowed request.
   * Callers use it to log or notify once per run of rejections rather
   * than once per rejected request.
   */
  firstRejection: boolean;
}

/** Per-key state: the times of the hits still inside the window, oldest first. */
interface KeyState {
  hits: number[];
  rejected: boolean;
}

/**
 * A sliding-window log limiter: a key may make at most `limit` requests in
 * any `windowMs` period. Exact, unlike fixed-window counters, so "5 per day"
 * means no more than 5 in any 24 hours. Memory per key is bounded by
 * `limit`, and keys with no hits left in the window are swept out at most
 * once per window during `consume`, so no timer needs managing.
 */
export class RateLimiter {
  readonly name: string;
  readonly limit: number;
  readonly windowMs: number;
  private readonly now: () => number;
  private readonly keys = new Map<string, KeyState>();
  private lastSweep: number;

  constructor(options: { name: string; limit: number; windowMs: number; now?: () => number }) {
    this.name = options.name;
    this.limit = options.limit;
    this.windowMs = options.windowMs;
    // Late-bound so that fake timers installed after construction still
    // control the clock.
    this.now = options.now ?? (() => Date.now());
    this.lastSweep = this.now();
  }

  /** Number of keys currently tracked. */
  get size(): number {
    return this.keys.size;
  }

  /**
   * Record a request for `key` if it is within the limit. A rejected request
   * is not recorded, so retrying while limited never extends the wait. One
   * that asks more of the server than others do can count as `cost` requests,
   * at most `limit`, or it would never be allowed.
   */
  consume(key: string, cost = 1): RateLimitResult {
    return this.admit(key, cost, true);
  }

  /**
   * Answer as `consume` would, but without recording the request, for a limit
   * on requests with some outcomes only: check before the request is served,
   * and consume once its outcome is known to count. A rejection still counts
   * towards the run that `firstRejection` reports.
   */
  check(key: string, cost = 1): RateLimitResult {
    return this.admit(key, cost, false);
  }

  /** `consume`, or, unless `record`, `check`. */
  private admit(key: string, cost: number, record: boolean): RateLimitResult {
    const now = this.now();
    const cutoff = now - this.windowMs;
    this.sweep(now, cutoff);

    let state = this.keys.get(key);
    if (state) {
      dropExpired(state.hits, cutoff);
    } else {
      state = { hits: [], rejected: false };
      this.keys.set(key, state);
    }

    const excess = state.hits.length + cost - this.limit;
    if (excess > 0) {
      const firstRejection = !state.rejected;
      state.rejected = true;
      // Once this hit leaves the window, along with any before it, the request
      // fits. With a limit of 0 there is no hit to wait out; report a full window.
      const lastToLeave = state.hits[excess - 1] ?? now;
      return { allowed: false, retryAfterMs: lastToLeave + this.windowMs - now, firstRejection };
    }

    if (record) for (let i = 0; i < cost; i++) state.hits.push(now);
    state.rejected = false;
    return { allowed: true };
  }

  /** Forget keys with no hits left in the window, at most once per window. */
  private sweep(now: number, cutoff: number): void {
    if (now - this.lastSweep < this.windowMs) return;
    this.lastSweep = now;
    for (const [key, state] of this.keys) {
      dropExpired(state.hits, cutoff);
      if (state.hits.length === 0) this.keys.delete(key);
    }
  }
}

/** Remove hits at or before `cutoff` from the front of an ascending list. */
function dropExpired(hits: number[], cutoff: number): void {
  let expired = 0;
  while (expired < hits.length && hits[expired] <= cutoff) expired++;
  if (expired > 0) hits.splice(0, expired);
}

/**
 * Describe a wait for a user-facing message, rounded up to the largest
 * whole unit, as the app writes every duration: "30s", "12m", "4h".
 */
export function formatRetryAfter(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / SECOND));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.ceil(ms / MINUTE);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.ceil(ms / HOUR)}h`;
}

/**
 * Consume one request for `key` from `limiter`. Within the limit, returns
 * true and leaves the response alone. Otherwise sends `429 Too Many
 * Requests` with a `Retry-After` header and `message(wait)` as the body
 * (`{ error }` JSON, or plain text with `plainText`), and returns false so
 * the handler can return early. The first rejection of a run is logged.
 */
export function allowRequest(
  res: Response,
  limiter: RateLimiter,
  key: string,
  message: (retryIn: string) => string,
  options: { plainText?: boolean; logFields?: Record<string, unknown> } = {},
): boolean {
  const result = limiter.consume(key);
  if (result.allowed) return true;

  logRejection(limiter, result, options.logFields);
  sendRejection(res, result.retryAfterMs, message(formatRetryAfter(result.retryAfterMs)), options);
  return false;
}

/** Log `result`, a rejection by `limiter`, if it is the first of a run, with `fields` to say whose it was. */
export function logRejection(limiter: RateLimiter, result: RateLimitRejection, fields?: Record<string, unknown>): void {
  if (result.firstRejection) {
    warning('rate_limited', { limiter: limiter.name, retryAfterMs: result.retryAfterMs, ...fields });
  }
}

/**
 * Answer a rejected request with `429 Too Many Requests`, a `Retry-After`
 * header for `retryAfterMs`, and `text` as the body: `{ error }` JSON, or
 * plain text with `plainText`.
 */
export function sendRejection(
  res: Response,
  retryAfterMs: number,
  text: string,
  { plainText = false }: { plainText?: boolean } = {},
): void {
  res.set('Retry-After', String(Math.ceil(retryAfterMs / SECOND)));
  res.status(429);
  if (plainText) {
    res.type('text/plain').send(text);
  } else {
    res.json({ error: text });
  }
}

/**
 * `allowRequest` keyed on the signed-in user. Admins are exempt from every
 * rate limit: they are trusted operators, and the default user of the
 * development and test environments (`admin`) is one, so local work and the
 * e2e and screenshot harnesses aren't limited.
 */
export function allowUserRequest(
  res: Response,
  limiter: RateLimiter,
  user: SessionUser,
  message: (retryIn: string) => string,
): boolean {
  if (user.isAdmin) return true;
  return allowRequest(res, limiter, userKey(user), message, { logFields: attributionFields(user) });
}

/**
 * Count a request by `user` against `limiter`, for a caller that does without
 * something past the limit rather than refuse the request, and say whether it
 * is within the limit. The first rejection of a run is logged. Admins are
 * exempt, as from every rate limit (see `allowUserRequest`).
 */
export function withinUserLimit(limiter: RateLimiter, user: SessionUser): boolean {
  if (user.isAdmin) return true;
  const result = limiter.consume(userKey(user));
  if (!result.allowed) logRejection(limiter, result, attributionFields(user));
  return result.allowed;
}
