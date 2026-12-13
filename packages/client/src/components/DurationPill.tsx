import { formatShortDuration, roundToMinutes } from '@tcq/shared';

/**
 * In the high contrast themes, only a pill past its session's capacity is
 * tinted. The rest have the page's background, which their edge sets apart from
 * a tinted row.
 */
const UNTINTED = 'contrast-more:bg-white contrast-more:dark:bg-stone-900';

interface DurationPillProps {
  /** The item's duration in milliseconds, shown to the nearest minute. */
  durationMs: number;
  /**
   * Whether the item is past. Its duration is then the time it took, rather
   * than an estimate, and is named as one.
   */
  isPast: boolean;
  /** Whether the item is the current one, on whose teal row the pill is teal. */
  isCurrent?: boolean;
  /** Whether the item is beyond its session's capacity, which draws the pill in red. */
  pastCapacity: boolean;
  /** Draw it larger, to suit the rows of the presented agenda. */
  large?: boolean;
  /** Additional CSS classes. */
  className?: string;
}

/** An agenda item's estimate, or the time it took, on the Agenda tab, presented or not, and beside the queue. */
export function DurationPill({
  durationMs,
  isPast,
  isCurrent = false,
  pastCapacity,
  large = false,
  className = '',
}: DurationPillProps) {
  const kind = isPast ? 'Duration' : 'Estimate';
  const suffix = pastCapacity ? ", past the session's capacity" : '';
  const duration = formatShortDuration(roundToMinutes(durationMs));
  const colours = pastCapacity
    ? 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300'
    : isCurrent
      ? `bg-teal-200 text-teal-900 dark:bg-teal-800/60 dark:text-teal-100 ${UNTINTED}`
      : `bg-stone-200 text-stone-700 dark:bg-stone-700 dark:text-stone-200 ${UNTINTED}`;
  return (
    <span
      className={`contrast-edge inline-block rounded-full font-medium tabular-nums cursor-default select-none ${
        large ? 'px-3 text-base leading-7' : 'px-2 text-xs leading-5'
      } ${colours} ${className}`}
      title={`${kind}${suffix}`}
      aria-label={`${kind}: ${duration}${suffix}`}
    >
      {duration}
    </span>
  );
}
