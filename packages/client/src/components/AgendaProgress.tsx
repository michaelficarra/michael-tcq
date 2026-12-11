import { formatShortDuration, roundToMinutes } from '@tcq/shared';
import { useNow } from '../lib/secondClock.js';
import { formatDeadline } from '../lib/timeFormat.js';
import { CountUpTimer } from './CountUpTimer.js';

interface AgendaProgressProps {
  /** ISO timestamp when the item started. */
  since: string;
  /** The item's estimate in milliseconds; absent or zero when it has none. */
  estimateMs?: number;
  /**
   * Put the bar on a line of its own, above the text, and draw the text to be
   * read on the current item's teal, for the agenda beside the queue.
   */
  stacked?: boolean;
  /** Additional CSS classes for the row, including its text size, which the row inherits otherwise. */
  className?: string;
}

/**
 * The measure of the current item's time, in the now card's agenda line and
 * in the agenda beside the queue, whichever has the item: the elapsed time
 * "of" the item's estimate, a bar filling towards the estimate, and when the
 * item is expected to end. Once the estimate is exceeded the bar is full
 * and red, the elapsed time is set in bold red, and the expected end is
 * dropped, since the elapsed time against the estimate already shows the
 * overrun. An item without an estimate shows only its elapsed time.
 *
 * On a phone the expected end is left out, for room. The bar is decorative:
 * the text beside it carries the same information.
 */
export function AgendaProgress({ since, estimateMs, stacked = false, className = '' }: AgendaProgressProps) {
  const now = useNow();
  const startMs = new Date(since).getTime();
  const elapsed = now - startMs;
  const estimate = estimateMs != null && estimateMs > 0 ? estimateMs : undefined;
  const isOver = estimate !== undefined && elapsed > estimate;

  return (
    <div
      className={`flex flex-wrap items-center gap-x-3 ${
        stacked
          ? 'justify-between gap-y-1.5 text-stone-700 dark:text-stone-300'
          : 'gap-y-1 text-stone-500 dark:text-stone-400'
      } ${className}`}
    >
      <span className="whitespace-nowrap">
        <CountUpTimer
          since={since}
          className={
            isOver ? 'font-bold text-red-700 dark:text-red-400' : 'font-medium text-stone-700 dark:text-stone-200'
          }
        />{' '}
        <span>{estimate !== undefined ? `of ${formatShortDuration(roundToMinutes(estimate))}` : 'elapsed'}</span>
      </span>
      {estimate !== undefined && (
        <span
          aria-hidden="true"
          className={`h-1.5 overflow-hidden rounded-full bg-stone-200 dark:bg-stone-700 ${
            stacked ? 'order-first basis-full' : 'min-w-0 flex-1'
          }`}
        >
          {/* Steps once a second, with no transition: animating the width
              would lay the page out on every frame for as long as the item
              runs, and at any realistic estimate a step is under a pixel. */}
          <span
            className={`block h-full rounded-full ${isOver ? 'bg-red-600 dark:bg-red-500' : 'bg-teal-600 dark:bg-teal-400'}`}
            style={{ width: `${Math.min(100, Math.max(0, (elapsed / estimate) * 100))}%` }}
          />
        </span>
      )}
      {estimate !== undefined && !isOver && (
        // The deadline's wall-clock time, with a day suffix when it falls on
        // another day.
        <span className="max-sm:hidden">
          expected to end by {formatDeadline(new Date(startMs + estimate).toISOString(), now)}
        </span>
      )}
    </div>
  );
}
