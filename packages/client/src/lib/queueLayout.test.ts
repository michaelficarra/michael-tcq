import { describe, it, expect } from 'vitest';
import type { ClientRect } from '@dnd-kit/core';
import type { QueueEntryType } from '@tcq/shared';
import { groupRuns, groupedSortingStrategy, projectQueueLayout } from './queueLayout.js';

const P: QueueEntryType = 'point-of-order';
const Q: QueueEntryType = 'question';
const R: QueueEntryType = 'reply';
const T: QueueEntryType = 'topic';

/** Height of every group header in the synthetic layouts below. */
const H = 24;

/**
 * Lay rows out the way the queue list does: rows of one type touch, and a
 * header of height `H` sits above the first row of each run (including the
 * first, which starts at `top`).
 */
function layout(types: QueueEntryType[], heights: number[] = types.map(() => 40), top = 100): ClientRect[] {
  const rects: ClientRect[] = [];
  let y = top;
  types.forEach((type, i) => {
    if (i === 0 || type !== types[i - 1]) y += H;
    rects.push({ top: y, height: heights[i], bottom: y + heights[i], left: 0, right: 400, width: 400 });
    y += heights[i];
  });
  return rects;
}

describe('groupRuns', () => {
  it('groups consecutive entries of one type', () => {
    expect(groupRuns([P, Q, Q, T, T, T])).toEqual([
      { type: P, ordinal: 0, start: 0, count: 1 },
      { type: Q, ordinal: 0, start: 1, count: 2 },
      { type: T, ordinal: 0, start: 3, count: 3 },
    ]);
  });

  it('returns no runs for an empty queue', () => {
    expect(groupRuns([])).toEqual([]);
  });

  it('starts a second run when a type recurs out of order, counting the runs of that type', () => {
    expect(groupRuns([T, Q, T])).toEqual([
      { type: T, ordinal: 0, start: 0, count: 1 },
      { type: Q, ordinal: 0, start: 1, count: 1 },
      { type: T, ordinal: 1, start: 2, count: 1 },
    ]);
  });
});

describe('projectQueueLayout', () => {
  it('returns no projection until the dragged entry is over a row', () => {
    const types = [R, T];
    expect(projectQueueLayout(types, layout(types), 0, -1)).toBeNull();
    expect(projectQueueLayout(types, layout(types), -1, 0)).toBeNull();
  });

  it('returns no projection while a row is unmeasured', () => {
    const types = [R, T];
    const rects = layout(types);
    expect(projectQueueLayout(types, [rects[0], undefined], 0, 1)).toBeNull();
  });

  it('leaves everything in place while the entry is over itself', () => {
    const types = [R, T, T];
    const projection = projectQueueLayout(types, layout(types), 1, 1)!;
    expect(projection.rowOffsets).toEqual([0, 0, 0]);
    expect(projection.headers).toEqual([
      { offset: 0, count: 1 },
      { offset: 0, count: 2 },
    ]);
  });

  it('swaps rows within a group without moving its header', () => {
    const types = [R, R, T];
    const projection = projectQueueLayout(types, layout(types), 0, 1)!;
    expect(projection.rowOffsets).toEqual([40, -40, 0]);
    expect(projection.headers).toEqual([
      { offset: 0, count: 2 },
      { offset: 0, count: 1 },
    ]);
  });

  it('moves a row dropped on a lower group under that group’s header', () => {
    // [R1, R2 | T1, T2]: dragging R1 onto T1 gives [R2 | T1, R1, T2], so R2
    // rises into R1's place, the New Topics header rises with it, T1 rises
    // to stay just below its header, and R1 lands between T1 and T2.
    const types = [R, R, T, T];
    const rects = layout(types);
    const projection = projectQueueLayout(types, rects, 0, 2)!;
    expect(projection.types).toEqual([T, R, T, T]);
    expect(projection.rowOffsets).toEqual([
      // R1 lands below T1: top + H (Replies) + 40 (R2) + H (New Topics) + 40 (T1).
      100 + H + 40 + H + 40 - rects[0].top,
      -40,
      -40,
      0,
    ]);
    expect(projection.headers).toEqual([
      { offset: 0, count: 1 },
      { offset: -40, count: 3 },
    ]);
  });

  it('moves a row dropped on a higher group under that group’s header', () => {
    // [R1, R2 | T1, T2]: dragging T2 onto R2 gives [R1, T2, R2 | T1].
    const types = [R, R, T, T];
    const projection = projectQueueLayout(types, layout(types), 3, 1)!;
    expect(projection.types).toEqual([R, R, T, R]);
    expect(projection.rowOffsets).toEqual([0, 40, 40, -(40 + 40 + H)]);
    expect(projection.headers).toEqual([
      { offset: 0, count: 3 },
      { offset: 40, count: 1 },
    ]);
  });

  it('hides the header of a group the drag empties, and closes its gap', () => {
    // [R1 | T1, T2]: dragging R1 onto T2 gives [T1, T2, R1], one group.
    const types = [R, T, T];
    const rects = layout(types);
    const projection = projectQueueLayout(types, rects, 0, 2)!;
    expect(projection.types).toEqual([T, T, T]);
    // The New Topics header takes the Replies header's place, and every
    // row rises by R1's height plus the header that is no longer needed.
    expect(projection.headers).toEqual([null, { offset: -(40 + H), count: 3 }]);
    expect(projection.rowOffsets).toEqual([80, -(40 + H), -(40 + H)]);
  });

  it('hides the first header when the drag empties the first group', () => {
    // [P1 | Q1]: dragging P1 onto Q1 gives [Q1, P1→Q].
    const types = [P, Q];
    const projection = projectQueueLayout(types, layout(types), 0, 1)!;
    expect(projection.headers).toEqual([null, { offset: -(40 + H), count: 2 }]);
    expect(projection.rowOffsets).toEqual([40, -(40 + H)]);
  });

  it('accounts for rows of different heights', () => {
    // [R1 (60) | T1 (30), T2 (50)]: dragging T2 onto R1 gives [T2→R, R1 | T1].
    const types = [R, T, T];
    const rects = layout(types, [60, 30, 50]);
    const projection = projectQueueLayout(types, rects, 2, 0)!;
    expect(projection.types).toEqual([R, T, R]);
    expect(projection.rowOffsets).toEqual([50, 50, -(60 + H + 30)]);
    expect(projection.headers).toEqual([
      { offset: 0, count: 2 },
      { offset: 50, count: 1 },
    ]);
  });

  it('keeps separate headers for a type that recurs out of order', () => {
    // [T1 | Q1 | T2]: dragging T2 onto Q1 makes it a Clarifying Question,
    // emptying the second New Topics run.
    const types = [T, Q, T];
    const projection = projectQueueLayout(types, layout(types), 2, 1)!;
    expect(projection.types).toEqual([T, Q, Q]);
    expect(projection.headers).toEqual([{ offset: 0, count: 1 }, { offset: 0, count: 2 }, null]);
  });
});

describe('groupedSortingStrategy', () => {
  it('returns each row’s projected offset as a vertical transform', () => {
    const types = [R, T, T];
    const rects = layout(types);
    const strategy = groupedSortingStrategy(types);
    const args = { rects, activeNodeRect: null, activeIndex: 0, overIndex: 2 };
    expect(strategy({ ...args, index: 1 })).toEqual({ x: 0, y: -(40 + H), scaleX: 1, scaleY: 1 });
    expect(strategy({ ...args, index: 2 })).toEqual({ x: 0, y: -(40 + H), scaleX: 1, scaleY: 1 });
  });

  it('leaves rows in place when there is nothing to project', () => {
    const types = [R, T];
    const strategy = groupedSortingStrategy(types);
    expect(strategy({ rects: layout(types), activeNodeRect: null, activeIndex: 0, overIndex: -1, index: 1 })).toEqual({
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
    });
  });
});
