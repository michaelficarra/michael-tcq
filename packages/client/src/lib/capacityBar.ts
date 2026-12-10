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
 * Which items fit is containment's judgement (see `computeContainment`),
 * made at display precision, so the bar marks the same item as the start
 * of the overflow as the list does. An item can fit while running past the
 * capacity by less than that rounding; it's clipped at the end of the bar,
 * which leaves no room for any overflow.
 */

import type { AgendaItem } from '@tcq/shared';
import { MS_PER_MINUTE } from '@tcq/shared';

/** One drawn piece of a capacity bar. */
export interface CapacityBarPiece {
  item: AgendaItem;
  /** Left edge, as a percentage of the bar's width. */
  startPct: number;
  /** Width, as a percentage of the bar's width. */
  widthPct: number;
  /** Whether the piece is the start of the first item that overflows the capacity. */
  overflow: boolean;
  /**
   * Whether the item ends on the bar, so a gap separates it from the next
   * item's piece. An item cut off by the end of the bar doesn't.
   */
  itemEnd: boolean;
}

/**
 * The pieces of the capacity bar for a session of `capacityMinutes` whose
 * run is `runItems`, of which the first `containedCount` fit within the
 * capacity. Items without a duration take no space and draw nothing.
 */
export function capacityBarPieces(
  runItems: readonly AgendaItem[],
  capacityMinutes: number,
  containedCount: number,
): CapacityBarPiece[] {
  const capacityMs = capacityMinutes * MS_PER_MINUTE;
  if (capacityMs <= 0) return [];
  const pct = (ms: number) => (ms / capacityMs) * 100;

  const pieces: CapacityBarPiece[] = [];
  let startMs = 0;
  // The items that fit and, after them, the first that doesn't, if any.
  for (const [index, item] of runItems.slice(0, containedCount + 1).entries()) {
    const endMs = startMs + (item.durationMs ?? 0);
    const drawnEndMs = Math.min(endMs, capacityMs);
    if (drawnEndMs > startMs) {
      pieces.push({
        item,
        startPct: pct(startMs),
        widthPct: pct(drawnEndMs - startMs),
        overflow: index === containedCount,
        itemEnd: endMs <= capacityMs,
      });
    }
    startMs = endMs;
  }
  return pieces;
}
