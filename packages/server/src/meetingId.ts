/**
 * Generates memorable, human-readable meeting IDs using the `human-id` library.
 *
 * IDs look like "calm-foxes-hide" or "brave-otters-swim-quickly" — 3 or 4
 * lowercase words (adjective, noun, verb, and sometimes an adverb) separated
 * by hyphens, which read as a short sentence. There are 15M IDs of 3 words and
 * 300M of 4, so collisions are very unlikely.
 */

import type { RequestParamHandler } from 'express';
import { humanId } from 'human-id';
import { canonicalMeetingId } from '@tcq/shared';

/**
 * Generate a single candidate ID, as likely to have 3 words as 4. Choosing
 * evenly among all the possible IDs instead would rarely give one of 3, as
 * there are 20 times as many of 4.
 */
function generate(): string {
  return humanId({ separator: '-', capitalize: false, addAdverb: Math.random() < 0.5 });
}

/**
 * Generate a meeting ID that doesn't collide with any existing meeting.
 *
 * The `isCollision` callback should return true if a meeting with the
 * given ID already exists. In practice, collisions are very unlikely, even
 * among the 15M IDs of 3 words, but we check anyway.
 */
export function generateMeetingId(isCollision: (id: string) => boolean): string {
  // Try up to a reasonable number of times (defensive; collisions are near-impossible)
  for (let i = 0; i < 10; i++) {
    const id = generate();
    if (!isCollision(id)) {
      return id;
    }
  }

  // Should never be reached in practice
  throw new Error('Failed to generate a unique meeting ID after 10 attempts');
}

/** For `router.param`, on each router whose paths name a meeting: lets them do so in any letter case. */
export const canonicaliseMeetingId: RequestParamHandler = (req, _res, next, id: string, name) => {
  req.params[name] = canonicalMeetingId(id);
  next();
};
