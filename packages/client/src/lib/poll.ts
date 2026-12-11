import type { ActivePoll } from '@tcq/shared';

/**
 * How many people have voted in a poll. In a poll that allows several
 * choices, someone who chose more than one option still counts once.
 */
export function countVoters(poll: ActivePoll): number {
  return new Set(poll.reactions.map((reaction) => reaction.userId)).size;
}

/** Why a chair can't start or approve a poll while one is running. */
export const STOP_RUNNING_POLL_REASON = 'Stop the running poll first';
