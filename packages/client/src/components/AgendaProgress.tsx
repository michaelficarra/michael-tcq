import { formatShortDuration, roundToMinutes } from '@tcq/shared';
import { useNow } from '../lib/clock.js';
import { formatDeadline } from '../lib/timeFormat.js';
import { CountUpTimer } from './CountUpTimer.js';

interface AgendaProgressProps {
  /** ISO timestamp when the item started. */
  since: string;
  /** The item's estimate in milliseconds; absent or zero when it has none. */
  estimateMs?: number;
  /**
   * Where the item is, and so how its progress is laid out:
   * - `card`, in the now card and the now strip: on 1 line, where the bar
   *   takes the room that the text leaves;
   * - `panel`, in the agenda beside the queue: the bar on a line of its own,
   *   above the text;
   * - `row`, in the item's row of the Agenda tab: a short bar, which leaves
   *   room for the presenters after it, and then how far over its estimate
   *   the item has run, in place of when it is expected to end.
   *
   * The last 2 draw the text to be read on the current item's teal.
   */
  layout?: 'card' | 'panel' | 'row';
  /** Additional CSS classes for the row, including its text size, which the row inherits otherwise. */
  className?: string;
}

/** How each layout spaces and colours its line of text and bar. */
const LAYOUT_CLASSES = {
  card: 'gap-y-1 text-stone-500 dark:text-stone-400',
  panel: 'justify-between gap-y-1.5 text-stone-700 dark:text-stone-300',
  row: 'gap-y-0.5 text-stone-700 dark:text-stone-300',
};

/** Where the bar goes in each layout, and how it takes its width. */
const BAR_CLASSES = {
  card: 'min-w-0 flex-1',
  panel: 'order-first basis-full',
  // The line asks for room for the bar's width, but wraps only once there isn't
  // room for its basis, so on a narrow phone the bar shrinks first.
  row: 'w-42 max-w-42 grow basis-4',
};

/**
 * The measure of the current item's time, in the now card's agenda line or
 * in the agenda beside the queue, whichever has the item, and in its row of
 * the Agenda tab: the elapsed time "of" the item's estimate, a bar filling
 * towards the estimate, and, except on the Agenda tab, when the item is
 * expected to end. Once the estimate is exceeded the bar is full and red, the
 * elapsed time is set in bold red, and the expected end is dropped, since the
 * elapsed time against the estimate already shows the overrun. The Agenda tab
 * also says how long the overrun is, to go with the time over in the header
 * of the item's session. An item without an estimate shows only its elapsed
 * time.
 *
 * On a phone the expected end is left out, for room. The bar is decorative:
 * the text beside it carries the same information.
 */
export function AgendaProgress({ since, estimateMs, layout = 'card', className = '' }: AgendaProgressProps) {
  const now = useNow();
  const startMs = new Date(since).getTime();
  const elapsed = now - startMs;
  const estimate = estimateMs != null && estimateMs > 0 ? estimateMs : undefined;
  const isOver = estimate !== undefined && elapsed > estimate;
  // As with a session's, an overrun that would read as "0m over" isn't given.
  const minutesOver = isOver ? roundToMinutes(elapsed - estimate) : 0;

  return (
    <div className={`flex flex-wrap items-center gap-x-3 ${LAYOUT_CLASSES[layout]} ${className}`}>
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
          className={`h-1.5 overflow-hidden rounded-full bg-stone-200 dark:bg-stone-700 ${BAR_CLASSES[layout]}`}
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
      {layout === 'row' && minutesOver > 0 && (
        <span className="font-semibold whitespace-nowrap text-red-700 dark:text-red-400">
          {formatShortDuration(minutesOver)} over
        </span>
      )}
      {layout !== 'row' && estimate !== undefined && !isOver && (
        // The deadline's wall-clock time, with a day suffix when it falls on
        // another day.
        <span className="max-sm:hidden">
          expected to end by {formatDeadline(new Date(startMs + estimate).toISOString(), now)}
        </span>
      )}
    </div>
  );
}
