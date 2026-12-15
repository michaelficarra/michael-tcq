import type { ActivePoll } from '@tcq/shared';
import { pollResults } from '@tcq/shared';

/** A poll's results as Copy results copies them: a line for each option, the most popular first. */
export function pollResultsAsText(poll: ActivePoll): string {
  return pollResults(poll)
    .map(({ option, count }) => `${option.emoji} ${option.label}: ${count}`)
    .join('\n');
}

/**
 * How many options each person can choose in a poll, in the words that the poll
 * and the log both give beside the number of voters. In the log, they explain
 * counts that add up to more than that number.
 */
export function choicesAllowed(multiSelect: boolean): string {
  return multiSelect ? 'choose any that apply' : 'choose 1';
}

/** Why a chair can't start or approve a poll while one is running. */
export const STOP_RUNNING_POLL_REASON = 'Stop the running poll first';

/** Why nobody can vote for a moment after a poll opens (see `MeetingBody`). */
export const POLL_JUST_OPENED = 'The poll just opened. You can vote in a moment.';

/** Why a closed poll's link to the Log can't be used for a moment (see `PollReactions`). */
export const POLL_JUST_CLOSED = 'The poll just closed. Try again in a moment.';
