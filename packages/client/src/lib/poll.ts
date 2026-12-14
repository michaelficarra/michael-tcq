import type { ActivePoll, PollOption } from '@tcq/shared';

/**
 * How many people have voted in a poll. In a poll that allows several
 * choices, someone who chose more than one option still counts once.
 */
export function countVoters(poll: ActivePoll): number {
  return new Set(poll.reactions.map((reaction) => reaction.userId)).size;
}

/** One option of a poll, and how many people chose it. */
export interface PollResult {
  option: PollOption;
  count: number;
}

/** How a poll stands, the most popular option first, as the log will record it. */
export function pollResults(poll: ActivePoll): PollResult[] {
  const counts = new Map<string, number>();
  for (const { optionId } of poll.reactions) counts.set(optionId, (counts.get(optionId) ?? 0) + 1);
  return poll.options
    .map((option) => ({ option, count: counts.get(option.id) ?? 0 }))
    .sort((a, b) => b.count - a.count);
}

/** A poll's results as Copy Results copies them: a line for each option, the most popular first. */
export function pollResultsAsText(poll: ActivePoll): string {
  return pollResults(poll)
    .map(({ option, count }) => `${option.emoji} ${option.label}: ${count}`)
    .join('\n');
}

/** Why a chair can't start or approve a poll while one is running. */
export const STOP_RUNNING_POLL_REASON = 'Stop the running poll first';

/** Why nobody can vote for a moment after a poll opens (see `MeetingBody`). */
export const POLL_JUST_OPENED = 'The poll just opened. You can vote in a moment.';

/** Why a closed poll's link to the Log can't be used for a moment (see `PollReactions`). */
export const POLL_JUST_CLOSED = 'The poll just closed. Try again in a moment.';
