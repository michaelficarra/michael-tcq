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
 */

import type { Response } from 'express';
import { MEETING_NOT_FOUND_ERROR, type MeetingState } from '@tcq/shared';
import type { MeetingManager } from './meetings.js';
import { allowResult, RATE_LIMITS, RateLimiter } from './rateLimit.js';

/** Why a lookup was refused. */
function tooManyMisses(retryIn: string): string {
  return `You’ve looked up too many meetings that don’t exist. Try again in ${retryIn}.`;
}

/** Finds meetings for whoever asks, within their budget of lookups that find nothing. */
export class MeetingLookups {
  private readonly misses = new RateLimiter({ name: 'meeting_lookup_misses', ...RATE_LIMITS.meetingLookupMisses });

  constructor(private readonly meetingManager: MeetingManager) {}

  /**
   * Find the meeting `meetingId` for a request from `address`. Returns it if
   * it is found, and otherwise answers the request itself: 429, with
   * `Retry-After`, if the lookup is refused, or 404 if there is no such
   * meeting. A deleted meeting looks the same as one that never existed.
   */
  findForRequest(res: Response, meetingId: string, address: string): MeetingState | undefined {
    const key = `address ${address}`;
    const allowed = this.misses.check(key);
    if (!allowResult(res, this.misses, allowed, tooManyMisses, { logFields: { ip: address } })) return undefined;

    const meeting = this.meetingManager.get(meetingId);
    if (meeting && meeting.deletedAt === undefined) return meeting;
    this.misses.consume(key);
    res.status(404).json({ error: MEETING_NOT_FOUND_ERROR });
    return undefined;
  }
}
