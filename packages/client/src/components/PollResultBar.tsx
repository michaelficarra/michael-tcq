import { meterFill, meterTrack } from '../lib/meterStyles.js';

/**
 * The bar for one poll option's count, shared by the running poll and the
 * log's record of it so the two read alike.
 *
 * The bar is scaled so the option with the most votes fills its track, so
 * the bars use their full width even when the votes are spread thinly, and
 * are all empty while nobody has voted. It is decorative: the count beside
 * it carries the same information. It sits in its own column, never behind
 * text, so nothing covers the fill and no text has to contrast with it.
 *
 * Nothing else tells the bars apart from the rest of a row, so they have the
 * attribute `data-poll-bar` for the end-to-end tests to find them by.
 */
export function PollResultBar({ count, mostVotes }: { count: number; mostVotes: number }) {
  const fill = mostVotes > 0 ? count / mostVotes : 0;
  return (
    <span aria-hidden="true" data-poll-bar="" className={`h-2 print-fill ${meterTrack}`}>
      {/* Votes arrive one at a time, so easing between widths is cheap, and
          it shows a new leader pulling ahead as the other bars shrink.
          There is no transition on first render, so the log's bars, which
          never change, are drawn at once. */}
      <span
        className={`block h-full rounded-full bg-teal-600 motion-safe:transition-[width] dark:bg-teal-400 ${meterFill}`}
        style={{ width: `${Math.round(fill * 1000) / 10}%` }}
      />
    </span>
  );
}
