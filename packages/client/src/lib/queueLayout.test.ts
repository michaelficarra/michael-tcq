import { describe, it, expect } from 'vitest';
import type { ClientRect, Collision, DroppableContainer } from '@dnd-kit/core';
import type { QueueEntryType } from '@tcq/shared';
import {
  dropSlots,
  groupRuns,
  groupedSortingStrategy,
  projectQueueLayout,
  activeQueueDrag,
  queueDragData,
  queueItems,
  queueSlotCollision,
  queueSlotKeyboardCoordinates,
  runHeaderId,
  slotAtY,
  slotTargetY,
  type DropSlot,
  type QueueItem,
} from './queueLayout.js';

const Q: QueueEntryType = 'question';
const R: QueueEntryType = 'reply';
const T: QueueEntryType = 'topic';

/** Height of every group header in the synthetic layouts below. */
const H = 24;

/**
 * A queue of entries `e0`, `e1`, … of `types`, laid out the way the queue
 * list draws it from `top`: each run's header (height `H`) directly above
 * its rows, and the rows of a run touching.
 */
function build(types: QueueEntryType[], heights: number[] = types.map(() => 40), top = 100) {
  const ids = types.map((_, i) => `e${i}`);
  const items = queueItems(ids, groupRuns(types));
  const rects = new Map<string, ClientRect>();
  let y = top;
  for (const item of items) {
    const height = item.kind === 'header' ? H : heights[item.index];
    rects.set(item.id, { top: y, height, bottom: y + height, left: 0, right: 400, width: 400 });
    y += height;
  }
  return { ids, items, rects, rectOf: (id: string) => rects.get(id) };
}

/**
 * `rects` as dnd-kit measures them once the item `id` has grown by `by`, which
 * moves the items below it down.
 */
function grown(rects: ReadonlyMap<string, ClientRect>, items: readonly QueueItem[], id: string, by: number) {
  const at = items.findIndex((item) => item.id === id);
  return new Map(
    items.map((item, i): [string, ClientRect] => {
      const rect = rects.get(item.id)!;
      const top = i > at ? rect.top + by : rect.top;
      const height = i === at ? rect.height + by : rect.height;
      return [item.id, { ...rect, top, height, bottom: top + height }];
    }),
  );
}

/** A rect of the queue's width. */
const rectAt = (top: number, height: number): ClientRect => ({
  top,
  height,
  bottom: top + height,
  left: 0,
  right: 400,
  width: 400,
});

const centre = (rect: ClientRect | undefined) => rect!.top + rect!.height / 2;
const slot = (afterId: string, index: number, type: QueueEntryType): DropSlot => ({ afterId, index, type });

describe('groupRuns', () => {
  it('groups consecutive entries of one type', () => {
    expect(groupRuns([Q, R, R, T, T, T])).toEqual([
      { type: Q, ordinal: 0, start: 0, count: 1 },
      { type: R, ordinal: 0, start: 1, count: 2 },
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

describe('queueItems', () => {
  it("draws each run's header above its rows", () => {
    const runs = groupRuns([R, T, T]);
    expect(queueItems(['a', 'b', 'c'], runs)).toEqual<QueueItem[]>([
      { kind: 'header', id: runHeaderId(runs[0]), type: R, runIndex: 0 },
      { kind: 'row', id: 'a', index: 0 },
      { kind: 'header', id: runHeaderId(runs[1]), type: T, runIndex: 1 },
      { kind: 'row', id: 'b', index: 1 },
      { kind: 'row', id: 'c', index: 2 },
    ]);
  });

  it('gives the headers of two runs of one type different ids', () => {
    const runs = groupRuns([T, Q, T]);
    expect(runHeaderId(runs[0])).not.toBe(runHeaderId(runs[2]));
  });
});

describe('dropSlots', () => {
  it('offers both sides of a header between two groups, as the type of each', () => {
    // [R | T1 T2], dragging T2: just above the New Topics header it ends the
    // Replies; just below it, it starts the New Topics. Same index, two types.
    const { items } = build([R, T, T]);
    const hR = items[0].id;
    const hT = items[2].id;
    expect(dropSlots(items, [R, T, T], 2)).toEqual([
      slot(hR, 0, R),
      slot('e0', 1, R),
      slot(hT, 1, T),
      slot('e1', 2, T),
    ]);
  });

  it("keeps the dragged entry's own header, so dropping it back keeps its type", () => {
    // [Q | R | T], dragging R, the only Reply.
    const { items } = build([Q, R, T]);
    expect(dropSlots(items, [Q, R, T], 1).map(({ index, type }) => [index, type])).toEqual([
      [0, Q],
      [1, Q],
      [1, R],
      [1, T],
      [2, T],
    ]);
  });

  it("leaves out slots whose type wouldn't fit, as in a queue already out of order", () => {
    // [T | Q], dragging Q: below the Clarifying Questions header it would
    // stay a question under a New Topic, which doesn't fit.
    const { items } = build([T, Q]);
    expect(dropSlots(items, [T, Q], 1).map(({ index, type }) => [index, type])).toEqual([
      [0, T],
      [1, T],
    ]);
  });
});

describe('slotAtY', () => {
  // [R | T1 T2], dragging T2.
  const { items, rectOf } = build([R, T, T]);
  const slots = dropSlots(items, [R, T, T], 2);
  const [aboveR1, endOfReplies, startOfTopics, afterT1] = slots;
  const hT = rectOf(items[2].id);

  it('drops after the last item whose centre is above the dragged row’s', () => {
    expect(slotAtY(items, 2, slots, rectOf, centre(hT) - 1)).toEqual(endOfReplies);
    expect(slotAtY(items, 2, slots, rectOf, centre(hT) + 1)).toEqual(startOfTopics);
    expect(slotAtY(items, 2, slots, rectOf, centre(rectOf('e1')) + 1)).toEqual(afterT1);
  });

  it('drops just below the first header when above everything', () => {
    expect(slotAtY(items, 2, slots, rectOf, 0)).toEqual(aboveR1);
  });

  it('falls back to the nearest slot the viewer may use', () => {
    // Without the end of the Replies, its band goes to whichever neighbour
    // is nearer.
    const allowed = [aboveR1, startOfTopics, afterT1];
    expect(slotAtY(items, 2, allowed, rectOf, centre(hT) - 1)).toEqual(startOfTopics);
    expect(slotAtY(items, 2, allowed, rectOf, centre(rectOf('e0')) + 1)).toEqual(aboveR1);
  });

  it('finds nothing while an item is unmeasured or no slot is allowed', () => {
    expect(slotAtY(items, 2, slots, () => undefined, 0)).toBeNull();
    expect(slotAtY(items, 2, [], rectOf, 0)).toBeNull();
  });
});

describe('slotTargetY', () => {
  it('aims at a y that drops the row in the slot', () => {
    const { items, rectOf } = build([Q, R, T, T]);
    const slots = dropSlots(items, [Q, R, T, T], 3);
    for (const target of slots) {
      const y = slotTargetY(items, 3, target, rectOf, 40)!;
      expect(slotAtY(items, 3, slots, rectOf, y)).toEqual(target);
    }
  });
});

describe('projectQueueLayout', () => {
  it('returns no projection without a slot, or while an item is unmeasured', () => {
    const { items, rectOf } = build([R, T]);
    expect(projectQueueLayout([R, T], items, rectOf, 0, null)).toBeNull();
    expect(projectQueueLayout([R, T], items, () => undefined, 1, slot('e0', 1, R))).toBeNull();
  });

  it('leaves everything in place when dropped where it was', () => {
    const { items, rectOf } = build([R, T, T]);
    const projection = projectQueueLayout([R, T, T], items, rectOf, 1, slot(items[2].id, 1, T))!;
    expect(projection.types).toEqual([R, T, T]);
    expect(projection.rowOffsets).toEqual([0, 0, 0]);
    expect(projection.headerOffsets).toEqual([0, 0]);
  });

  it('puts an entry dropped above a header at the end of the group above', () => {
    // [R1 | T1 T2]: T2 just above the New Topics header gives [R1, T2→R | T1].
    const { items, rectOf } = build([R, T, T]);
    const projection = projectQueueLayout([R, T, T], items, rectOf, 2, slot('e0', 1, R))!;
    expect(projection.types).toEqual([R, T, R]);
    expect(projection.rowOffsets).toEqual([0, 40, -(40 + H)]);
    expect(projection.headerOffsets).toEqual([0, 40]);
  });

  it('puts an entry dropped below a header at the start of the group below', () => {
    // [R1 | T1 T2]: T2 just below the New Topics header gives [R1 | T2, T1].
    const { items, rectOf } = build([R, T, T]);
    const projection = projectQueueLayout([R, T, T], items, rectOf, 2, slot(items[2].id, 1, T))!;
    expect(projection.types).toEqual([R, T, T]);
    expect(projection.rowOffsets).toEqual([0, 40, -40]);
    expect(projection.headerOffsets).toEqual([0, 0]);
  });

  it('hides the header of a group the drag empties, and closes its gap', () => {
    // [R1 | T1, T2]: R1 dropped after T2 gives [T1, T2, R1→T], one group.
    const { items, rectOf } = build([R, T, T]);
    const projection = projectQueueLayout([R, T, T], items, rectOf, 0, slot('e2', 2, T))!;
    expect(projection.types).toEqual([T, T, T]);
    // The New Topics header takes the Replies header's place, and every
    // row rises by R1's height plus the header that is no longer needed.
    expect(projection.headerOffsets).toEqual([null, -(40 + H)]);
    expect(projection.rowOffsets).toEqual([80, -(40 + H), -(40 + H)]);
  });

  it('accounts for rows of different heights', () => {
    // [R1 (60) | T1 (30), T2 (50)]: T2 dropped just below the Replies header
    // gives [T2→R, R1 | T1].
    const { items, rectOf } = build([R, T, T], [60, 30, 50]);
    const projection = projectQueueLayout([R, T, T], items, rectOf, 2, slot(items[0].id, 0, R))!;
    expect(projection.types).toEqual([R, T, R]);
    expect(projection.rowOffsets).toEqual([50, 50, -(60 + H + 30)]);
    expect(projection.headerOffsets).toEqual([0, 50]);
  });

  it('keeps separate headers for a type that recurs out of order', () => {
    // [T1 | Q1 | T2]: T2 dropped after Q1 joins the Clarifying Questions,
    // emptying the second New Topics run.
    const { items, rectOf } = build([T, Q, T]);
    const projection = projectQueueLayout([T, Q, T], items, rectOf, 2, slot('e1', 2, Q))!;
    expect(projection.types).toEqual([T, Q, Q]);
    expect(projection.headerOffsets).toEqual([0, 0, null]);
  });
});

describe('groupedSortingStrategy', () => {
  it('moves each item by its projected offset for the slot the dragged row is over', () => {
    // [R1 | T1 T2], T2 over R1: the end of the Replies.
    const { items, rects } = build([R, T, T]);
    const strategy = groupedSortingStrategy([R, T, T], items);
    const args = {
      rects: items.map((item) => rects.get(item.id)!),
      activeNodeRect: null,
      activeIndex: 4,
      overIndex: 1,
    };
    expect(strategy({ ...args, index: 3 })).toEqual({ x: 0, y: 40, scaleX: 1, scaleY: 1 });
    expect(strategy({ ...args, index: 2 })).toEqual({ x: 0, y: 40, scaleX: 1, scaleY: 1 });
    expect(strategy({ ...args, index: 1 })).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1 });
  });

  it('leaves items in place when the dragged row is over nothing', () => {
    const { items, rects } = build([R, T]);
    const strategy = groupedSortingStrategy([R, T], items);
    const args = {
      rects: items.map((item) => rects.get(item.id)!),
      activeNodeRect: null,
      activeIndex: 1,
      overIndex: -1,
    };
    expect(strategy({ ...args, index: 3 })).toEqual({ x: 0, y: 0, scaleX: 1, scaleY: 1 });
  });
});

describe('activeQueueDrag', () => {
  it("reads the dragged row's drag from its data, working it out once", () => {
    const { items } = build([R, T]);
    let made = 0;
    const data = queueDragData((activeIndex) => {
      made++;
      return { items, activeIndex, slots: [] };
    }, 1);
    const active = { id: 'e1', data: { current: data } } as never;
    expect(activeQueueDrag(active)?.activeIndex).toBe(1);
    expect(activeQueueDrag(active)?.activeIndex).toBe(1);
    expect(made).toBe(1);
    expect(activeQueueDrag(null)).toBeNull();
  });
});

describe('queueSlotCollision', () => {
  it('reports the slot under the dragged row as the item it drops after', () => {
    // [R | T1 T2], dragging T2 with its centre just above the New Topics
    // header's.
    const { items, rects } = build([R, T, T]);
    const slots = dropSlots(items, [R, T, T], 2);
    const y = centre(rects.get(items[2].id)) - 1;
    const collisions = queueSlotCollision(() => 40)({
      active: { id: 'e2', data: { current: queueDragData(() => ({ items, activeIndex: 2, slots }), 2) } } as never,
      collisionRect: rectAt(y - 20, 40),
      droppableRects: rects,
      droppableContainers: [] as DroppableContainer[],
      pointerCoordinates: null,
    });
    expect(collisions).toEqual<Collision[]>([{ id: 'e0' }]);
  });

  it('goes by the dragged row as tall as it was when picked up, however tall it has grown since', () => {
    // [Q1 | R1], dragging a long Q1, which is 120 px taller beside the type it
    // would take, to the start of the Replies.
    const { items, rects } = build([Q, R], [400, 40]);
    const slots = dropSlots(items, [Q, R], 0);
    const y = slotTargetY(items, 0, slots[1], (id) => rects.get(id), 400)!;
    const active = { id: 'e0', data: { current: queueDragData(() => ({ items, activeIndex: 0, slots }), 0) } };
    // Before dnd-kit measures the items below it again, and after.
    for (const droppableRects of [rects, grown(rects, items, 'e0', 120)]) {
      const collisions = queueSlotCollision(() => 400)({
        active: active as never,
        collisionRect: rectAt(y - 200, 520),
        droppableRects,
        droppableContainers: [] as DroppableContainer[],
        pointerCoordinates: null,
      });
      expect(collisions).toEqual<Collision[]>([{ id: items[2].id }]);
    }
  });
});

describe('queueSlotKeyboardCoordinates', () => {
  // [R | T1 T2], dragging T2, which starts at the end of the New Topics.
  const { items, rects } = build([R, T, T]);
  const slots = dropSlots(items, [R, T, T], 2);
  const active = { id: 'e2', data: { current: queueDragData(() => ({ items, activeIndex: 2, slots }), 2) } };
  const t2 = rects.get('e2')!;
  const keyDown = (code: string) => ({ code, preventDefault() {} }) as KeyboardEvent;
  const step = (code: string, overId: string) =>
    queueSlotKeyboardCoordinates(() => t2.height)(keyDown(code), {
      active: 'e2',
      currentCoordinates: { x: t2.left, y: t2.top },
      context: { active, collisionRect: t2, droppableRects: rects, over: { id: overId } } as never,
    });

  it('steps to the next slot up, aiming the row at its band', () => {
    const coordinates = step('ArrowUp', 'e1')!;
    const y = coordinates.y + t2.height / 2;
    expect(slotAtY(items, 2, slots, (id) => rects.get(id), y)).toEqual(slots[2]);
  });

  it('crosses a header in two steps: below it, then above it', () => {
    const coordinates = step('ArrowUp', items[2].id)!;
    expect(slotAtY(items, 2, slots, (id) => rects.get(id), coordinates.y + t2.height / 2)).toEqual(slots[1]);
  });

  it('stays put at either end, and ignores other keys', () => {
    expect(step('ArrowDown', 'e1')).toBeUndefined();
    expect(step('ArrowUp', items[0].id)).toBeUndefined();
    expect(step('ArrowLeft', 'e1')).toBeUndefined();
  });

  it('steps a slot at a time past a header, beyond which the row is taller', () => {
    // [Q1 | R1], with a long Q1, which is 120 px taller beside the type it
    // would take in the Replies' slots.
    const long = build([Q, R], [400, 40]);
    const longSlots = dropSlots(long.items, [Q, R], 0);
    const longActive = {
      id: 'e0',
      data: { current: queueDragData(() => ({ items: long.items, activeIndex: 0, slots: longSlots }), 0) },
    };
    const grownRects = grown(long.rects, long.items, 'e0', 120);
    let collisionRect = long.rects.get('e0')!;
    let droppableRects = long.rects;
    let over = long.items[0].id;
    for (const expected of [long.items[2].id, 'e1']) {
      const coordinates = queueSlotKeyboardCoordinates(() => 400)(keyDown('ArrowDown'), {
        active: 'e0',
        currentCoordinates: { x: 0, y: collisionRect.top },
        context: { active: longActive, collisionRect, droppableRects, over: { id: over } } as never,
      })!;
      // It grows there, and dnd-kit measures it, and the items below it, again.
      collisionRect = rectAt(coordinates.y, 520);
      droppableRects = grownRects;
      [{ id: over }] = queueSlotCollision(() => 400)({
        active: longActive as never,
        collisionRect,
        droppableRects,
        droppableContainers: [] as DroppableContainer[],
        pointerCoordinates: null,
      }) as [{ id: string }];
      expect(over).toBe(expected);
    }
  });
});
