import { exceedsCapacity, formatShortDuration, roundToMinutes } from '@tcq/shared';

interface SessionTimeProps {
  /** The sum of the durations of every item in the session's run, in milliseconds. */
  runTotal: number;
  /** The session's capacity, in whole minutes. */
  capacity: number;
  /** Whether the session's whole run has concluded (see `computePastSessions`). */
  isPast: boolean;
  /** Additional CSS classes, including the text size. */
  className?: string;
}

/**
 * What a session's header says of its time, on the Agenda tab and beside the
 * queue. A past session gives the time its run took, as its capacity no
 * longer matters. Any other gives how much of its capacity is free or, all in
 * red, the time over it; the time the run takes follows from those two, and
 * the capacity bar shows it.
 *
 * Free time is what the items' durations leave of the capacity, and not how
 * long the session has left, which is longer by whatever is still to come of
 * its items. So it doesn't share a word with the time that the current item
 * has left (`AgendaTimeLeft`), which is often in view beside it.
 */
export function SessionTime({ runTotal, capacity, isPast, className = '' }: SessionTimeProps) {
  // The exact total is rounded to whole minutes only here, for display, and
  // "over" is judged at that precision, so the free time can't go negative.
  const totalMinutes = roundToMinutes(runTotal);
  const overflowing = !isPast && exceedsCapacity(runTotal, capacity);
  return (
    <span
      className={`tabular-nums ${
        overflowing ? 'text-red-700 dark:text-red-400' : 'text-stone-600 dark:text-stone-300'
      } ${className}`}
    >
      {isPast ? (
        <>{formatShortDuration(totalMinutes)} used</>
      ) : overflowing ? (
        <>
          <span className="font-semibold">{formatShortDuration(totalMinutes - capacity)} over</span>{' '}
          {formatShortDuration(capacity)}
        </>
      ) : (
        <>
          <span className="font-medium text-teal-700 dark:text-teal-400">
            {formatShortDuration(capacity - totalMinutes)} free
          </span>{' '}
          of {formatShortDuration(capacity)}
        </>
      )}
    </span>
  );
}
