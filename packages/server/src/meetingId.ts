/**
 * Generates memorable, human-readable meeting IDs using the `human-id` library.
 *
 * IDs look like "brave-otters-swim-quickly" or "calm-foxes-hide-quietly" —
 * 4 lowercase words (adjective, noun, verb, adverb) separated by hyphens,
 * which read as a short sentence. The word pool yields 300M combinations, so
 * collisions are vanishingly unlikely.
 */

import type { RequestParamHandler } from 'express';
import { humanId } from 'human-id';
import { canonicalMeetingId } from '@tcq/shared';

/** Generate a single candidate ID. */
function generate(): string {
  return humanId({ separator: '-', capitalize: false, addAdverb: true });
}

/**
 * Generate a meeting ID that doesn't collide with any existing meeting.
 *
 * The `isCollision` callback should return true if a meeting with the
 * given ID already exists. In practice, collisions are extremely unlikely
 * with 300M combinations, but we check anyway.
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
