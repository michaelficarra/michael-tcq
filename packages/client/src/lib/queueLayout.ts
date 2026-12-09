/**
 * Layout of the speaker queue, which is drawn as runs of entries of one type,
 * each under a header naming the type ("Replies · 2").
 *
 * dnd-kit's stock sorting strategies only know about the sortable rows: they
 * treat a header between two rows as a wide gap, and while an entry is
 * dragged into another group they slide rows past the headers, so a row
 * appears to change group when it won't. Instead, {@link projectQueueLayout}
 * works out where every row *and header* sits once the drop has happened —
 * including the dragged entry's new type, which decides its group — so the
 * drag previews the result exactly. {@link groupedSortingStrategy} feeds it
 * to the rows, and `QueueGroupHeader` to the headers.
 *
 * The projection relies on the list's layout (see the note where QueuePanel
 * renders it): rows of one type touch, and every header has the same height,
 * so the only gaps between rows are whole headers.
 */

import { arrayMove, type SortingStrategy } from '@dnd-kit/sortable';
import { typeAfterQueueMove, type QueueEntryType } from '@tcq/shared';

/** A maximal run of consecutive queue entries of one type: a header and the rows under it. */
export interface QueueRun {
  type: QueueEntryType;
  /** How many runs of the same type come before this one; normally 0. */
  ordinal: number;
  /** Index of the run's first entry in the queue. */
  start: number;
  count: number;
}

/**
 * Group the queue into runs. The server keeps the queue in priority order,
 * so there is normally one run per type present. Runs rather than one group
 * per type mean that if the order is ever broken (a chair's type change
 * isn't checked against the entries around it), a second header shows the
 * queue as it is instead of hiding the problem.
 */
export function groupRuns(types: readonly QueueEntryType[]): QueueRun[] {
  const runs: QueueRun[] = [];
  types.forEach((type, start) => {
    const last = runs.at(-1);
    if (last?.type === type) last.count++;
    else runs.push({ type, ordinal: runs.filter((run) => run.type === type).length, start, count: 1 });
  });
  return runs;
}

/** The vertical extent of a measured row, as in dnd-kit's `ClientRect`. */
export interface VerticalRect {
  top: number;
  height: number;
}

/** Where a header goes for the duration of a drag. */
export interface ProjectedHeader {
  /** How far it moves, in pixels, from where it is laid out. */
  offset: number;
  /** How many rows it heads once the dragged entry is dropped. */
  count: number;
}

export interface QueueLayoutProjection {
  /** Each entry's type once dropped, by its current index. */
  types: QueueEntryType[];
  /** How far each row moves, in pixels, by its current index. */
  rowOffsets: number[];
  /**
   * For each current run, in the order {@link groupRuns} gives them, where
   * its header goes, or null when the drop leaves the run with no rows.
   */
  headers: (ProjectedHeader | null)[];
}

/**
 * Project the queue's layout once the entry at `activeIndex` is dropped on
 * the entry at `overIndex`, from the rows' measured positions. Returns null
 * when there is nothing to project: no drag, nothing under the pointer, or
 * a row not yet measured.
 *
 * A drag never introduces a type (the dragged entry adopts a type already in
 * the queue), so every header the drop needs already exists. Headers only
 * move, change count, or — when the dragged entry was alone in its group —
 * lose all their rows.
 */
export function projectQueueLayout(
  types: readonly QueueEntryType[],
  rects: readonly (VerticalRect | undefined)[],
  activeIndex: number,
  overIndex: number,
): QueueLayoutProjection | null {
  const n = types.length;
  if (activeIndex < 0 || activeIndex >= n || overIndex < 0 || overIndex >= n) return null;
  const measured: VerticalRect[] = [];
  for (let i = 0; i < n; i++) {
    const rect = rects[i];
    if (!rect) return null;
    measured.push(rect);
  }

  const projectedTypes = [...types];
  projectedTypes[activeIndex] = typeAfterQueueMove(types, activeIndex, overIndex);

  // Rows of a run touch, so the gap at any boundary between runs is exactly
  // one header. With a single run there is no boundary to measure, but then
  // the drop can't create one either, so the height is never needed.
  let headerHeight = 0;
  for (let i = 1; i < n; i++) {
    if (types[i] !== types[i - 1]) {
      headerHeight = measured[i].top - (measured[i - 1].top + measured[i - 1].height);
      break;
    }
  }

  // Lay the final order out from the first row's top: a header sits above
  // the first row both before and after the drop.
  const order = arrayMove([...Array(n).keys()], activeIndex, overIndex);
  const targetTops = new Array<number>(n);
  let y = measured[0].top;
  order.forEach((index, position) => {
    if (position > 0 && projectedTypes[index] !== projectedTypes[order[position - 1]]) y += headerHeight;
    targetTops[index] = y;
    y += measured[index].height;
  });

  // Match each current run to the final run of the same type and ordinal (the
  // first Replies run to the first Replies run, and so on), and move its
  // header to sit above that run's first row.
  const finalRuns = groupRuns(order.map((index) => projectedTypes[index]));
  const headers = groupRuns(types).map((run): ProjectedHeader | null => {
    const finalRun = finalRuns.find((final) => final.type === run.type && final.ordinal === run.ordinal);
    if (!finalRun) return null;
    return { offset: targetTops[order[finalRun.start]] - measured[run.start].top, count: finalRun.count };
  });

  return {
    types: projectedTypes,
    rowOffsets: targetTops.map((top, index) => top - measured[index].top),
    headers,
  };
}

/**
 * A dnd-kit sorting strategy that moves each row to its projected place (see
 * {@link projectQueueLayout}). dnd-kit calls a strategy once per row on each
 * render, so the projection is computed once per measurement and pointer
 * target and shared between the rows. Make one per queue (`types` is fixed
 * for the strategy's lifetime).
 */
export function groupedSortingStrategy(types: readonly QueueEntryType[]): SortingStrategy {
  let cached:
    | {
        rects: readonly VerticalRect[];
        activeIndex: number;
        overIndex: number;
        projection: QueueLayoutProjection | null;
      }
    | undefined;
  return ({ rects, activeIndex, overIndex, index }) => {
    if (cached?.rects !== rects || cached.activeIndex !== activeIndex || cached.overIndex !== overIndex) {
      cached = { rects, activeIndex, overIndex, projection: projectQueueLayout(types, rects, activeIndex, overIndex) };
    }
    return { x: 0, y: cached.projection?.rowOffsets[index] ?? 0, scaleX: 1, scaleY: 1 };
  };
}
