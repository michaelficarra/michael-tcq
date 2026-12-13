import { useMemo } from 'react';
import type { AgendaItem } from '@tcq/shared';
import { formatShortDuration, roundToMinutes } from '@tcq/shared';
import { capacityBarPieces, type CapacityBarPiece } from '../lib/capacityBar.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';

interface SessionCapacityBarProps {
  /** The items of the session's run, in agenda order, as they stand now (see `useAgendaAsOfNow`). */
  runItems: readonly AgendaItem[];
  /** The session's capacity, in whole minutes. */
  capacity: number;
  /** How many of the run's leading items fit within the capacity. */
  containedCount: number;
  /** How many of the run's leading items are past; they're drawn lighter. */
  pastCount: number;
  /** The current agenda item's id, when it's one of the run's items. */
  currentItemId?: string;
  /** The current item's estimate in milliseconds, if it has one, past which its time is an overrun. */
  currentEstimateMs?: number;
}

/**
 * The current item's piece: the teal that stands out most against the track
 * in each theme, darker than the other pieces in light mode and lighter in
 * dark mode. That sets it apart from the teal of the items to come as well
 * as from the past items, whose teal is faded towards the track.
 */
const CURRENT_ITEM_FILL = 'bg-teal-800 dark:bg-teal-300';

/**
 * The fill of a piece: red and striped past the capacity or the current
 * item's estimate, so either shows without telling colours apart, else the
 * current item's teal or the teal of the rest.
 */
function pieceFill({ overflow, overrun }: CapacityBarPiece, current: boolean): string {
  if (overflow || overrun) return 'bg-red-600 dark:bg-red-500 tcq-hatch';
  return current ? CURRENT_ITEM_FILL : 'bg-teal-600 dark:bg-teal-500';
}

/**
 * A session's capacity as a bar under its header, as wide as the capacity:
 * a piece for each item that fits, past items lighter and the current one
 * in a teal of its own, then, when the run overflows, a red, striped piece
 * for the start of the first item that doesn't (see `capacityBarPieces`).
 * Once the current item has run over its estimate, the time over it is a red,
 * striped piece too, just after the item's own. Each piece names its item on
 * hover, with its duration or how far over its estimate it is.
 *
 * Hidden from assistive technology: the header's text says in words what
 * matters of it, which for a past session is only the time its run took.
 */
export function SessionCapacityBar({
  runItems,
  capacity,
  containedCount,
  pastCount,
  currentItemId,
  currentEstimateMs,
}: SessionCapacityBarProps) {
  const pieces = useMemo(
    () =>
      capacityBarPieces(
        runItems,
        capacity,
        containedCount,
        currentItemId === undefined ? undefined : { id: currentItemId, estimateMs: currentEstimateMs },
      ),
    [runItems, capacity, containedCount, currentItemId, currentEstimateMs],
  );
  const pastIds = useMemo(() => new Set(runItems.slice(0, pastCount).map((item) => item.id)), [runItems, pastCount]);

  return (
    <div aria-hidden="true" className="pt-1.5">
      <div className="relative h-2 rounded-full overflow-hidden bg-stone-200 dark:bg-stone-700">
        {pieces.map((piece) => (
          <div
            key={piece.overrun ? `${piece.item.id}-overrun` : piece.item.id}
            title={`${plainDisplayText(piece.item.name)} · ${formatShortDuration(roundToMinutes(piece.durationMs))}${
              piece.overrun ? ' over' : ''
            }`}
            className={`absolute inset-y-0 ${pieceFill(piece, piece.item.id === currentItemId)} ${
              pastIds.has(piece.item.id) ? 'opacity-40' : ''
            } ${
              // The header's background shows through as a gap between pieces.
              piece.gapAfter ? 'border-r-2 border-stone-100 dark:border-stone-800' : ''
            }`}
            style={{ left: `${piece.startPct}%`, width: `${piece.widthPct}%` }}
          />
        ))}
      </div>
    </div>
  );
}
