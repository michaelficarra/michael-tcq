import { useMemo } from 'react';
import type { AgendaItem } from '@tcq/shared';
import { formatShortDuration, isolate, roundToMinutes } from '@tcq/shared';
import { capacityBarLayout, type CapacityBarPiece } from '../lib/capacityBar.js';
import { meterTrack } from '../lib/meterStyles.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';

interface SessionCapacityBarProps {
  /** The items of the session's run, in agenda order, as they stand now (see `useContainment`). */
  runItems: readonly AgendaItem[];
  /** The session's capacity, in whole minutes. */
  capacity: number;
  /** How many of the run's leading items are past; they're drawn lighter. */
  pastCount: number;
  /** The current agenda item's id, when it's one of the run's items. */
  currentItemId?: string;
  /** The current item's estimate in milliseconds, if it has one, past which its time is an overrun. */
  currentEstimateMs?: number;
}

/**
 * How each piece is filled, by what it shows, which is also its `data-fill`, for
 * tests to go by. `.tcq-piece`, in index.css, fades it if it is past.
 */
const FILLS = {
  /**
   * Time past the capacity or the current item's estimate: red, and striped so
   * that it shows without telling colours apart.
   */
  over: '[--tcq-piece:var(--color-red-600)] dark:[--tcq-piece:var(--color-red-500)] tcq-hatch',
  /**
   * The current item: the teal that stands out most against the track in each
   * theme, darker than the other pieces in light mode and lighter in dark
   * mode. That sets it apart from the teal of the items to come as well as
   * from the past items, whose teal is faded towards the track. In the high
   * contrast themes it has no teal at all, as the rest is as strong as teal
   * gets, and where colours are forced, it has that of a link, the only other
   * one sure to stand out from the page.
   */
  current:
    '[--tcq-piece:var(--color-teal-800)] dark:[--tcq-piece:var(--color-teal-300)] contrast-more:[--tcq-piece:#000] ' +
    'contrast-more:dark:[--tcq-piece:#fff] forced-colors:[--tcq-piece:LinkText]',
  /** Any other item. */
  other:
    '[--tcq-piece:var(--color-teal-600)] dark:[--tcq-piece:var(--color-teal-500)] forced-colors:[--tcq-piece:CanvasText]',
};

function pieceFill({ item, overflow, overrun }: CapacityBarPiece, currentItemId?: string): keyof typeof FILLS {
  if (overflow || overrun) return 'over';
  return item.id === currentItemId ? 'current' : 'other';
}

/** A React key for a piece, as 1 item can take several (see `capacityBarLayout`). */
const pieceKey = ({ item, overrun, overflow }: CapacityBarPiece) =>
  `${item.id}${overrun ? '-overrun' : ''}${overflow ? '-overflow' : ''}`;

/**
 * A session's capacity as a bar under its header: a piece for each item of
 * its run, past items lighter and the current one in a teal of its own.
 *
 * The bar is as wide as the capacity until the run overflows, and from then
 * on as wide as the run. A mark then shows where the capacity ends, with the
 * capacity beneath it, and everything after the mark is red and striped, so
 * that the red is as long as the session is over. Once the current item has
 * run over its estimate, the time over it is red and striped too, just after
 * the item's own, on either side of the mark. A past session's mark is faded,
 * and has no label, as its capacity no longer matters (see `SessionTime`).
 *
 * Each piece names its item on hover, with its duration or how far over its
 * estimate it is, and the mark says what it marks.
 *
 * Hidden from assistive technology: the header's text says in words what
 * matters of it, which for a past session is only the time its run took.
 */
export function SessionCapacityBar({
  runItems,
  capacity,
  pastCount,
  currentItemId,
  currentEstimateMs,
}: SessionCapacityBarProps) {
  const { pieces, capacityPct } = useMemo(
    () =>
      capacityBarLayout(
        runItems,
        capacity,
        currentItemId === undefined ? undefined : { id: currentItemId, estimateMs: currentEstimateMs },
      ),
    [runItems, capacity, currentItemId, currentEstimateMs],
  );
  const pastIds = useMemo(() => new Set(runItems.slice(0, pastCount).map((item) => item.id)), [runItems, pastCount]);
  const isPast = pastCount === runItems.length;

  return (
    <div aria-hidden="true" className="pt-1.5">
      <div className="relative">
        <div className={`relative h-2 ${meterTrack}`}>
          {pieces.map((piece) => {
            const fill = pieceFill(piece, currentItemId);
            const past = pastIds.has(piece.item.id);
            return (
              <div
                key={pieceKey(piece)}
                data-fill={fill}
                data-past={past || undefined}
                title={`${isolate(plainDisplayText(piece.item.name))} · ${formatShortDuration(roundToMinutes(piece.durationMs))}${
                  piece.overrun ? ' over' : ''
                }`}
                className={`tcq-piece absolute inset-y-0 ${FILLS[fill]} ${
                  // The header's background shows through as a gap between pieces,
                  // or the track's, where that has an outline.
                  piece.gapAfter
                    ? 'border-r-2 border-stone-100 dark:border-stone-800 contrast-more:border-white contrast-more:dark:border-black forced-colors:border-[Canvas]'
                    : ''
                }`}
                style={{ left: `${piece.startPct}%`, width: `${piece.widthPct}%` }}
              />
            );
          })}
        </div>
        {capacityPct !== undefined && (
          // Taller than the bar, so outside the element that clips the pieces
          // to its rounded ends. It ends where the overflow starts, and so
          // never covers any of it, however short.
          <div
            title={`Capacity · ${formatShortDuration(capacity)}`}
            data-past={isPast || undefined}
            className="tcq-piece absolute -inset-y-1 w-0.5 -translate-x-full [--tcq-piece:var(--color-stone-900)]
                       dark:[--tcq-piece:var(--color-stone-100)] forced-colors:[--tcq-piece:CanvasText]"
            style={{ left: `${capacityPct}%` }}
          />
        )}
      </div>
      {capacityPct !== undefined && !isPast && (
        // Centred beneath the mark, as far as the ends of the bar allow. The
        // spacers start as wide as the bar is on either side of the mark, which
        // leaves no room for the label. An item shrinks in proportion to its
        // factor times its width, which is the same for both, so each gives up
        // half of the label's width. One that runs out leaves the label at that
        // end of the bar, and the other gives up the rest.
        <div className="mt-1 flex">
          <div style={{ flex: `0 ${100 / capacityPct} ${capacityPct}%` }} />
          {/* 1px to the left, as the mark is 2px wide and ends at the capacity. */}
          <div
            className="mr-px -ml-px flex-none text-tiny leading-none font-semibold tabular-nums whitespace-nowrap
                       text-label"
          >
            {formatShortDuration(capacity)}
          </div>
          <div style={{ flex: `0 ${100 / (100 - capacityPct)} ${100 - capacityPct}%` }} />
        </div>
      )}
    </div>
  );
}
