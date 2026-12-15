import { formatShortDuration, roundToMinutes } from '@tcq/shared';
import { useNow } from '../lib/clock.js';
import { meterFill, meterTrack } from '../lib/meterStyles.js';
import { formatTimeAndDay } from '../lib/timeFormat.js';
import { CountUpTimer } from './CountUpTimer.js';

interface AgendaTime {
  /** ISO timestamp when the item started. */
  since: string;
  /** The item's estimate in milliseconds; absent or zero when it has none. */
  estimateMs?: number;
}

/** How the current item's time stands against its estimate, which is undefined when it has none. */
function useAgendaTime({ since, estimateMs }: AgendaTime) {
  const now = useNow();
  const startMs = new Date(since).getTime();
  const elapsed = now - startMs;
  const estimate = estimateMs != null && estimateMs > 0 ? estimateMs : undefined;
  return { now, startMs, elapsed, estimate, isOver: estimate !== undefined && elapsed > estimate };
}

interface PartProps extends AgendaTime {
  /** Additional CSS classes. */
  className?: string;
}

/** The time the item has run, "of" its estimate if it has one, in bold red once it has run over. */
export function AgendaTimeUsed({ since, estimateMs, className = '' }: PartProps) {
  const { estimate, isOver } = useAgendaTime({ since, estimateMs });
  return (
    <span className={`whitespace-nowrap ${className}`}>
      <CountUpTimer
        since={since}
        className={isOver ? 'font-bold text-red-700 dark:text-red-400' : 'font-medium text-label'}
      />{' '}
      <span>{estimate !== undefined ? `of ${formatShortDuration(roundToMinutes(estimate))}` : 'elapsed'}</span>
    </span>
  );
}

/**
 * A bar that fills as the item uses its estimate, and is full and red once it
 * has run over; nothing for an item without one. It is decorative:
 * `AgendaTimeUsed`, beside it, carries the same information.
 */
export function AgendaEstimateBar({ since, estimateMs, className = '' }: PartProps) {
  const { elapsed, estimate, isOver } = useAgendaTime({ since, estimateMs });
  if (estimate === undefined) return null;
  return (
    <span aria-hidden="true" data-estimate-bar="" className={`block h-1.5 ${meterTrack} ${className}`}>
      {/* Steps once a second, with no transition: animating the width
          would lay the page out on every frame for as long as the item
          runs, and at any realistic estimate a step is under a pixel. */}
      <span
        className={`block h-full rounded-full ${meterFill} ${
          // eslint-disable-next-line no-restricted-syntax -- not a button's red, which is darker in the dark theme
          isOver ? 'bg-red-600 dark:bg-red-500' : 'bg-teal-600 dark:bg-teal-400'
        }`}
        style={{ width: `${Math.min(100, Math.max(0, (elapsed / estimate) * 100))}%` }}
      />
    </span>
  );
}

/**
 * How much of its estimate the item has left or, in red, how far over it the
 * item has run, to go with the time free or over in the header of its
 * session (`SessionTime`); nothing for an item without an estimate. As there,
 * "over" is judged to the minute, so an item is never "0m over".
 */
export function AgendaTimeLeft({ since, estimateMs, className = '' }: PartProps) {
  const { elapsed, estimate } = useAgendaTime({ since, estimateMs });
  if (estimate === undefined) return null;
  const minutesOver = roundToMinutes(elapsed - estimate);
  return (
    <span
      className={`whitespace-nowrap ${minutesOver > 0 ? 'font-semibold text-red-700 dark:text-red-400' : ''} ${className}`}
    >
      {minutesOver > 0
        ? `${formatShortDuration(minutesOver)} over`
        : `${formatShortDuration(Math.max(0, roundToMinutes(estimate - elapsed)))} remaining`}
    </span>
  );
}

interface AgendaProgressProps extends AgendaTime {
  /**
   * Where the item is, and so how its progress is laid out:
   * - `card`, in the now card and the now strip: on 1 line, where the bar
   *   takes the room that the text leaves;
   * - `panel`, in the agenda beside the queue: the bar on a line of its own,
   *   above the text;
   * - `row`, in the item's row of the Agenda tab: a short bar, which leaves
   *   room for the presenters after it, and then how much of its estimate the
   *   item has left, in place of when it is expected to end.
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
  panel: 'justify-between gap-y-1.5 text-label',
  row: 'gap-y-0.5 text-label',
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
 * expected to end. Once the estimate is exceeded, the expected end is dropped,
 * since the elapsed time against the estimate already shows the overrun. The
 * Agenda tab says how much of the estimate is left, or how long the overrun is
 * (`AgendaTimeLeft`). An item without an estimate shows only its elapsed time.
 *
 * On a phone the expected end is left out, for room. The presented agenda
 * places the same parts as the Agenda tab has by itself (see PresentedAgenda).
 */
export function AgendaProgress({ since, estimateMs, layout = 'card', className = '' }: AgendaProgressProps) {
  const { now, startMs, estimate, isOver } = useAgendaTime({ since, estimateMs });
  return (
    <div className={`flex flex-wrap items-center gap-x-3 ${LAYOUT_CLASSES[layout]} ${className}`}>
      <AgendaTimeUsed since={since} estimateMs={estimateMs} />
      <AgendaEstimateBar since={since} estimateMs={estimateMs} className={BAR_CLASSES[layout]} />
      {layout === 'row' && <AgendaTimeLeft since={since} estimateMs={estimateMs} />}
      {layout !== 'row' && estimate !== undefined && !isOver && (
        // The deadline's wall-clock time, with a day suffix when it falls on
        // another day.
        <span className="max-sm:hidden">
          expected to end by {formatTimeAndDay(new Date(startMs + estimate).toISOString(), now)}
        </span>
      )}
    </div>
  );
}
