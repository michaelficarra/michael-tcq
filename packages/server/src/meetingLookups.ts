/**
 * Looking meetings, and their logs, up by ID, within budgets on what that
 * costs or reveals.
 *
 * A meeting's ID is a phrase of 3 or 4 words, so whoever can tell which IDs
 * belong to meetings can find meetings by guessing. Guessing finds nothing
 * nearly every time, and real use almost never does, so only the lookups that
 * find nothing are counted (`RATE_LIMITS.meetingLookupMisses`): a whole room
 * opening the same link spends none of the budget. Once it is spent, every
 * lookup is refused, even of a meeting that exists, as refusing only the
 * others would tell which those are.
 *
 * Everything that finds a meeting by an ID that someone sent must look it up
 * here, or it can be used to guess: the routes under `/api/meetings/:id`, the
 * meeting a socket's handshake names, and the one that autocomplete searches.
 *
 * A meeting's log leaves memory once nobody has needed it for a while, and
 * reading it back reads every entry from the store, so the reads that each
 * user causes are counted too (`RATE_LIMITS.logReads`).
 */

import type { Response } from 'express';
import { MEETING_NOT_FOUND_ERROR, userKey, type MeetingState } from '@tcq/shared';
import type { MeetingManager } from './meetings.js';
import {
  formatRetryAfter,
  logRejection,
  RATE_LIMITS,
  RateLimiter,
  sendRejection,
  type RateLimitRejection,
} from './rateLimit.js';
import type { SessionUser } from './session.js';
import { attributionFields } from './socketLogger.js';

/**
 * Whoever looks a meeting up: a signed-in user, whose lookups are counted
 * wherever they make them, or the network address of a visitor who isn't
 * signed in.
 */
export type Seeker = SessionUser | { address: string };

/** Why a lookup was refused, and how long until it could be allowed. */
export interface Refusal {
  message: string;
  retryAfterMs: number;
}

/** What a lookup found, or why it was refused. */
export type MeetingLookup = { meeting: MeetingState | undefined } | { refused: Refusal };

/** Finds meetings and reads their logs for whoever asks, within their budgets. */
export class MeetingLookups {
  private readonly misses = new RateLimiter({ name: 'meeting_lookup_misses', ...RATE_LIMITS.meetingLookupMisses });
  private readonly logReads = new RateLimiter({ name: 'log_reads', ...RATE_LIMITS.logReads });

  constructor(private readonly meetingManager: MeetingManager) {}

  /**
   * Find the meeting `meetingId` for `who`. A deleted meeting looks the same
   * as one that never existed. The first refusal of a run is logged. Admins
   * are exempt, as from every rate limit.
   */
  find(meetingId: string, who: Seeker): MeetingLookup {
    const signedIn = !('address' in who);
    const limited = !signedIn || !who.isAdmin;
    const key = signedIn ? userKey(who) : `address ${who.address}`;

    if (limited) {
      const result = this.misses.check(key);
      if (!result.allowed) {
        return {
          refused: refuse(this.misses, result, who, (retryIn) => {
            return `You’ve looked up too many meetings that don’t exist. Try again in ${retryIn}.`;
          }),
        };
      }
    }

    const meeting = this.meetingManager.get(meetingId);
    if (meeting && meeting.deletedAt === undefined) return { meeting };
    if (limited) this.misses.consume(key);
    return { meeting: undefined };
  }

  /**
   * `find` for a REST route. Returns the meeting if it is found, and
   * otherwise answers the request itself: 429, with `Retry-After`, if the
   * lookup is refused, or 404 if there is no such meeting.
   */
  findForRequest(res: Response, meetingId: string, who: Seeker): MeetingState | undefined {
    const lookup = this.find(meetingId, who);
    if ('refused' in lookup) {
      sendRejection(res, lookup.refused.retryAfterMs, lookup.refused.message);
      return undefined;
    }
    if (!lookup.meeting) res.status(404).json({ error: MEETING_NOT_FOUND_ERROR });
    return lookup.meeting;
  }

  /**
   * Have the log of the meeting `meetingId` read into memory for `user`, as
   * `MeetingManager.loadLog` does, unless that would read it back from the
   * store and they have caused too many such reads lately. Returns why not,
   * if it was refused. Rejects if the log can't be read. The log of a deleted
   * meeting isn't read.
   */
  async loadLog(meetingId: string, user: SessionUser): Promise<Refusal | undefined> {
    if (this.meetingManager.isDeleted(meetingId)) return undefined;
    const readsBack = this.meetingManager.has(meetingId) && !this.meetingManager.isLogLoaded(meetingId);
    if (readsBack && !user.isAdmin) {
      const result = this.logReads.consume(userKey(user));
      if (!result.allowed) {
        return refuse(this.logReads, result, user, (retryIn) => {
          return `You’ve opened too many meetings that nobody had open lately. Try again in ${retryIn}.`;
        });
      }
    }
    await this.meetingManager.loadLog(meetingId);
    return undefined;
  }

  /**
   * `loadLog` for a REST route. Returns true if the log is in memory, and
   * otherwise answers the request itself, with 429 and `Retry-After`.
   */
  async loadLogForRequest(res: Response, meetingId: string, user: SessionUser): Promise<boolean> {
    const refused = await this.loadLog(meetingId, user);
    if (refused) sendRejection(res, refused.retryAfterMs, refused.message);
    return !refused;
  }
}

/** Log `result`, a rejection by `limiter` of `who`, and say why it was refused with `message`. */
function refuse(
  limiter: RateLimiter,
  result: RateLimitRejection,
  who: Seeker,
  message: (retryIn: string) => string,
): Refusal {
  logRejection(limiter, result, 'address' in who ? { ip: who.address } : attributionFields(who));
  return { message: message(formatRetryAfter(result.retryAfterMs)), retryAfterMs: result.retryAfterMs };
}
