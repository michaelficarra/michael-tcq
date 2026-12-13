/**
 * Geometry of a session's capacity bar: the items of its run are laid along
 * it end to end, one piece per item.
 *
 * While the run fits, the bar's full width is the session's capacity, so the
 * empty part of the bar after the items is the time left. Once the run
 * overflows, the bar's full width is the whole run, and the capacity ends
 * partway along it. Everything from there on is overflow, so the length of
 * that part is how far over the session is. An item that the capacity ends
 * partway through takes 2 pieces, one on either side.
 *
 * Once the current item has run over its estimate, its estimate and its
 * overrun are pieces of their own, so the bar shows where the extra time
 * went. The items after it, laid out from the end of the overrun, shift
 * along.
 *
 * Whether the run overflows is judged at display precision, as it is for
 * the session's header and the list (see `exceedsCapacity`). A run can
 * therefore fit while ending past the capacity by less than that rounding;
 * it's cut off at the end of the bar.
 */

import type { AgendaItem } from '@tcq/shared';
import { exceedsCapacity, MS_PER_MINUTE, roundToMinutes } from '@tcq/shared';

/** One drawn piece of a capacity bar. */
export interface CapacityBarPiece {
  item: AgendaItem;
  /**
   * The time that the item takes, or its estimate or overrun when those are
   * drawn apart, in milliseconds. It includes any that is drawn as another
   * piece, on the other side of the capacity.
   */
  durationMs: number;
  /** Left edge, as a percentage of the bar's width. */
  startPct: number;
  /** Width, as a percentage of the bar's width. */
  widthPct: number;
  /** Whether the piece is past the session's capacity. */
  overflow: boolean;
  /** Whether the piece is time that the current item has run over its estimate. */
  overrun: boolean;
  /**
   * Whether a gap separates the piece from the next. There is none at the
   * end of the bar, nor where the capacity divides an item.
   */
  gapAfter: boolean;
}

/** What a capacity bar draws. */
export interface CapacityBarLayout {
  pieces: CapacityBarPiece[];
  /**
   * Where the capacity ends, as a percentage of the bar's width, when the run
   * overflows. Absent when the run fits, as the end of the bar is the end of
   * the capacity.
   */
  capacityPct?: number;
}

/** The current item, for telling its estimate from the time it has run over it. */
interface CurrentItem {
  id: string;
  /** Its estimate in milliseconds; absent or zero when it has none, and so can't overrun. */
  estimateMs: number | undefined;
}

/**
 * The capacity bar for a session of `capacityMinutes` whose run is
 * `runItems`. Items without a duration take no space and draw nothing. When
 * `current` is one of the items, its duration in the run is the time it
 * counts for now (see `agendaAsOf`).
 */
export function capacityBarLayout(
  runItems: readonly AgendaItem[],
  capacityMinutes: number,
  current?: CurrentItem,
): CapacityBarLayout {
  const capacityMs = capacityMinutes * MS_PER_MINUTE;
  const runMs = runItems.reduce((total, item) => total + (item.durationMs ?? 0), 0);
  const overflows = exceedsCapacity(runMs, capacityMinutes);
  /** The time that the bar's full width stands for. */
  const barMs = overflows ? runMs : capacityMs;
  if (barMs <= 0) return { pieces: [] };
  const pct = (ms: number) => (ms / barMs) * 100;

  const pieces: CapacityBarPiece[] = [];
  /** Draw `item` from `startMs` to `endMs` along the run, in a piece for each side of the capacity that it's on. */
  const draw = (item: AgendaItem, startMs: number, endMs: number, overrun: boolean) => {
    const drawWithin = (fromMs: number, toMs: number, overflow: boolean) => {
      const pieceStartMs = Math.max(startMs, fromMs);
      const pieceEndMs = Math.min(endMs, toMs);
      if (pieceEndMs <= pieceStartMs) return;
      pieces.push({
        item,
        durationMs: endMs - startMs,
        startPct: pct(pieceStartMs),
        widthPct: pct(pieceEndMs - pieceStartMs),
        overflow,
        overrun,
        gapAfter: pieceEndMs === endMs && endMs < barMs,
      });
    };
    drawWithin(0, capacityMs, false);
    // Nothing, for a run that fits, as the bar ends with the capacity.
    drawWithin(capacityMs, barMs, true);
  };

  let startMs = 0;
  for (const item of runItems) {
    const endMs = startMs + (item.durationMs ?? 0);
    const estimateMs = item.id === current?.id ? current.estimateMs : undefined;
    const estimateEndMs = estimateMs ? startMs + estimateMs : endMs;
    // An overrun counts once it would read as at least 1m, as an overflow does.
    if (roundToMinutes(endMs - estimateEndMs) > 0) {
      draw(item, startMs, estimateEndMs, false);
      draw(item, estimateEndMs, endMs, true);
    } else {
      draw(item, startMs, endMs, false);
    }
    startMs = endMs;
  }
  return overflows ? { pieces, capacityPct: pct(capacityMs) } : { pieces };
}
