/**
 * Geometry of a session's capacity bar: the bar's full width is the
 * session's capacity, and the items of its run are laid along it end to
 * end, one piece per item.
 *
 * The items that fit within the capacity fill the bar from the left, and
 * the empty part of the bar after them is the time left. When the run
 * overflows, the first item that doesn't fit takes whatever the others
 * leave, ending the bar with a red piece; the rest of the run lies wholly
 * past the capacity and isn't drawn. The header and the list already say
 * by how much the run overflows and which items do.
 *
 * Once the current item has run over its estimate, it takes 2 pieces, for
 * its estimate and for the overrun, so the bar shows where the extra time
 * went. The items after it, laid out from the end of the overrun, shift
 * along.
 *
 * Which items fit is containment's judgement (see `computeContainment`),
 * made at display precision, so the bar marks the same item as the start
 * of the overflow as the list does. An item can fit while running past the
 * capacity by less than that rounding; it's clipped at the end of the bar,
 * which leaves no room for any overflow.
 */

import type { AgendaItem } from '@tcq/shared';
import { exceedsCapacity, MS_PER_MINUTE, roundToMinutes } from '@tcq/shared';

/** One drawn piece of a capacity bar. */
export interface CapacityBarPiece {
  item: AgendaItem;
  /** The time the piece stands for, in milliseconds, including any cut off by the end of the bar. */
  durationMs: number;
  /** Left edge, as a percentage of the bar's width. */
  startPct: number;
  /** Width, as a percentage of the bar's width. */
  widthPct: number;
  /** Whether the piece is the start of the first item that overflows the capacity. */
  overflow: boolean;
  /** Whether the piece is the time that the current item has run over its estimate. */
  overrun: boolean;
  /**
   * Whether what the piece stands for ends on the bar, so a gap separates it
   * from the next piece. One cut off by the end of the bar doesn't.
   */
  gapAfter: boolean;
}

/** The current item, for telling its estimate from the time it has run over it. */
interface CurrentItem {
  id: string;
  /** Its estimate in milliseconds; absent or zero when it has none, and so can't overrun. */
  estimateMs: number | undefined;
}

/**
 * The pieces of the capacity bar for a session of `capacityMinutes` whose
 * run is `runItems`, of which the first `containedCount` fit within the
 * capacity. Items without a duration take no space and draw nothing. When
 * `current` is one of the items, its duration in the run is the time it
 * counts for now (see `agendaAsOf`).
 */
export function capacityBarPieces(
  runItems: readonly AgendaItem[],
  capacityMinutes: number,
  containedCount: number,
  current?: CurrentItem,
): CapacityBarPiece[] {
  const capacityMs = capacityMinutes * MS_PER_MINUTE;
  if (capacityMs <= 0) return [];
  const pct = (ms: number) => (ms / capacityMs) * 100;

  const pieces: CapacityBarPiece[] = [];
  /** Draw `item` from `startMs` to `endMs` along the run, as far as the bar has room. */
  const draw = (item: AgendaItem, startMs: number, endMs: number, kind?: 'overflow' | 'overrun') => {
    const drawnEndMs = Math.min(endMs, capacityMs);
    if (drawnEndMs <= startMs) return;
    pieces.push({
      item,
      durationMs: endMs - startMs,
      startPct: pct(startMs),
      widthPct: pct(drawnEndMs - startMs),
      overflow: kind === 'overflow',
      overrun: kind === 'overrun',
      gapAfter: endMs <= capacityMs,
    });
  };

  let startMs = 0;
  // The items that fit and, after them, the first that doesn't, if any.
  for (const [index, item] of runItems.slice(0, containedCount + 1).entries()) {
    const endMs = startMs + (item.durationMs ?? 0);
    const estimateMs = item.id === current?.id ? current.estimateMs : undefined;
    const estimateEndMs = estimateMs ? startMs + estimateMs : endMs;
    // An overrun counts once it would read as at least 1m, as an overflow
    // does. An item whose estimate never fitted is the overflow from its start.
    if (roundToMinutes(endMs - estimateEndMs) > 0 && !exceedsCapacity(estimateEndMs, capacityMinutes)) {
      draw(item, startMs, estimateEndMs);
      draw(item, estimateEndMs, endMs, 'overrun');
    } else {
      draw(item, startMs, endMs, index === containedCount ? 'overflow' : undefined);
    }
    startMs = endMs;
  }
  return pieces;
}
