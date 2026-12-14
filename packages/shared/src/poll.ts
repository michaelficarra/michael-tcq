import type { ActivePoll, PollOption } from './types.js';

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

/**
 * How a poll stands, the most popular option first, and equally popular ones in
 * the poll's order. The log records it so as the poll stops, and until then, the
 * app says what it will record.
 */
export function pollResults(poll: ActivePoll): PollResult[] {
  // One pass over the reactions, which can far outnumber the options.
  const counts = new Map<string, number>();
  for (const { optionId } of poll.reactions) counts.set(optionId, (counts.get(optionId) ?? 0) + 1);
  return poll.options
    .map((option) => ({ option, count: counts.get(option.id) ?? 0 }))
    .sort((a, b) => b.count - a.count);
}
