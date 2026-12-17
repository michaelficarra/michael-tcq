/**
 * Looking meetings up by ID, limited by how many lookups find nothing.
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
 */

import type { Response } from 'express';
import { MEETING_NOT_FOUND_ERROR, userKey, type MeetingState } from '@tcq/shared';
import type { MeetingManager } from './meetings.js';
import { formatRetryAfter, logRejection, RATE_LIMITS, RateLimiter, sendRejection } from './rateLimit.js';
import type { SessionUser } from './session.js';
import { attributionFields } from './socketLogger.js';

/**
 * Whoever looks a meeting up: a signed-in user, whose lookups are counted
 * wherever they make them, or the network address of a visitor who isn't
 * signed in.
 */
export type Seeker = SessionUser | { address: string };

/** What a lookup found, or why it was refused. */
export type MeetingLookup =
  { meeting: MeetingState | undefined } | { refused: { message: string; retryAfterMs: number } };

/** Finds meetings for whoever asks, within their budget of lookups that find nothing. */
export class MeetingLookups {
  private readonly misses = new RateLimiter({ name: 'meeting_lookup_misses', ...RATE_LIMITS.meetingLookupMisses });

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
        logRejection(this.misses, result, signedIn ? attributionFields(who) : { ip: who.address });
        const message = `You’ve looked up too many meetings that don’t exist. Try again in ${formatRetryAfter(result.retryAfterMs)}.`;
        return { refused: { message, retryAfterMs: result.retryAfterMs } };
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
}
