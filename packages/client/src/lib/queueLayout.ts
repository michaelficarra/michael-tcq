/**
 * Layout of the speaker queue, which is drawn as runs of entries of one type,
 * each under a header naming the type ("Replies · 2"), and where a drag
 * across it drops an entry.
 *
 * Which side of a header an entry is dropped on decides its type, so a drop
 * isn't just an index. In `[R1 | T1 T2]`, T2 dropped just above the New
 * Topics header ends the Replies, and just below it starts the New Topics:
 * the same order, two types. So the headers take part in the drag as
 * sortable items alongside the rows, and a drop lands in a {@link DropSlot}:
 * just after one of the items drawn, as the type of the header above it.
 * {@link queueSlotCollision} picks the slot under the dragged row, and
 * dnd-kit reports it as `over`, the item the slot follows.
 *
 * dnd-kit's stock sorting strategies would slide rows past the headers, so a
 * row appears to change group when it won't. Instead,
 * {@link projectQueueLayout} works out where every row *and header* sits
 * once the drop has happened, so the drag previews the result exactly.
 * {@link groupedSortingStrategy} feeds it to the rows, and
 * `QueueGroupHeader` to the headers.
 *
 * The projection relies on the list's layout (see the note where QueuePanel
 * renders it): rows of one run touch, and each header directly precedes its
 * first row.
 */

import type {
  Active,
  ClientRect,
  Collision,
  CollisionDetection,
  KeyboardCoordinateGetter,
  UniqueIdentifier,
} from '@dnd-kit/core';
import { arrayMove, type SortingStrategy } from '@dnd-kit/sortable';
import { queueTypeFits, type MeetingState, type QueueEntry, type QueueEntryType } from '@tcq/shared';

/** The queue's entries, in order. */
export function queuedEntries({ entries, orderedIds }: MeetingState['queue']): QueueEntry[] {
  return orderedIds.map((id) => entries[id]).filter(Boolean);
}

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
 * per type mean that if the order is ever broken (say, in a meeting saved
 * before the server enforced it), a second header shows the queue as it is
 * instead of hiding the problem.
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

/**
 * The id a run's header goes by among the list's sortable items. It names
 * the run by type and ordinal, so a header survives a drop that moves its
 * run, and can't clash with an entry's id, which is a UUID.
 */
export function runHeaderId(run: QueueRun): string {
  return `header:${run.type}:${run.ordinal}`;
}

/** One item of the queue list as drawn: a run's header or an entry's row. */
export type QueueItem =
  { kind: 'header'; id: string; type: QueueEntryType; runIndex: number } | { kind: 'row'; id: string; index: number };

/**
 * The queue list as drawn, each run's header followed by its rows. Their
 * ids, in this order, are the list's sortable items.
 */
export function queueItems(ids: readonly string[], runs: readonly QueueRun[]): QueueItem[] {
  return runs.flatMap((run, runIndex): QueueItem[] => [
    { kind: 'header', id: runHeaderId(run), type: run.type, runIndex },
    ...ids.slice(run.start, run.start + run.count).map((id, offset) => ({
      kind: 'row' as const,
      id,
      index: run.start + offset,
    })),
  ]);
}

/** A place a dragged entry can be dropped. */
export interface DropSlot {
  /**
   * The item the entry is dropped just after, which is also the id dnd-kit
   * reports the entry as over while it's there.
   */
  afterId: string;
  /** The entry's index in the queue once dropped. */
  index: number;
  /** The type it takes there: that of the group it joins. */
  type: QueueEntryType;
}

/** The items a dragged row can be dropped beside: every item but the row itself. */
function otherItems(items: readonly QueueItem[], activeIndex: number): QueueItem[] {
  return items.filter((item) => item.kind === 'header' || item.index !== activeIndex);
}

/**
 * Every place the entry at `activeIndex` can be dropped, in the order
 * they're drawn: just after each other item of the list, as the type of the
 * nearest header at or above that item. So each header offers both of its
 * sides, as the end of the group above it and as the start of its own, and
 * the dragged entry's own header stays even when the entry is its only row,
 * so dropping it back where it was keeps its type. Slots whose type
 * wouldn't fit there (see `queueTypeFits`) are left out; they can only
 * arise in a queue whose order is already broken.
 */
export function dropSlots(
  items: readonly QueueItem[],
  types: readonly QueueEntryType[],
  activeIndex: number,
): DropSlot[] {
  const others = types.filter((_, index) => index !== activeIndex);
  const slots: DropSlot[] = [];
  let type: QueueEntryType | undefined;
  let rows = 0;
  for (const item of otherItems(items, activeIndex)) {
    if (item.kind === 'header') type = item.type;
    else rows++;
    // Every list starts with a header, so `type` is set from the first item.
    if (type !== undefined && queueTypeFits(others, rows, type)) slots.push({ afterId: item.id, index: rows, type });
  }
  return slots;
}

/** The vertical extent of a measured item, as in dnd-kit's `ClientRect`. */
export interface VerticalRect {
  top: number;
  height: number;
}

/** Looks up an item's measured rect by id; undefined while it isn't measured. */
export type RectOf = (id: string) => VerticalRect | undefined;

/**
 * The band of the dragged row's centre that drops it after each other item:
 * from that item's centre down to the next one's. The first band reaches up
 * without limit, so a row dragged above everything lands just below the
 * first header, and the last reaches down without limit. Null while an item
 * isn't measured.
 */
function slotBands(
  items: readonly QueueItem[],
  activeIndex: number,
  rectOf: RectOf,
): { id: string; centre: number; top: number; bottom: number }[] | null {
  const centres: number[] = [];
  const others = otherItems(items, activeIndex);
  for (const item of others) {
    const rect = rectOf(item.id);
    if (!rect) return null;
    centres.push(rect.top + rect.height / 2);
  }
  return others.map((item, k) => ({
    id: item.id,
    centre: centres[k],
    top: k === 0 ? -Infinity : centres[k],
    bottom: k + 1 < centres.length ? centres[k + 1] : Infinity,
  }));
}

/**
 * The slot a dragged row whose centre is at `y` drops in: the one after the
 * last item whose centre is above `y`, the way a row passes another once its
 * centre crosses the other's. Among `slots`, the slots the viewer may use;
 * when they may not use that one, the nearest they may. Null when there is
 * no slot to use, or an item isn't measured.
 */
export function slotAtY(
  items: readonly QueueItem[],
  activeIndex: number,
  slots: readonly DropSlot[],
  rectOf: RectOf,
  y: number,
): DropSlot | null {
  const bands = slotBands(items, activeIndex, rectOf);
  if (!bands) return null;
  let nearest: DropSlot | null = null;
  let nearestDistance = Infinity;
  for (const slot of slots) {
    const band = bands.find((b) => b.id === slot.afterId);
    if (!band) continue;
    const distance = y < band.top ? band.top - y : y >= band.bottom ? y - band.bottom : -1;
    if (distance < nearestDistance) {
      nearest = slot;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/**
 * Where to put the centre of a dragged row of height `rowHeight` to drop it
 * in `slot`: midway between the centre of the item it follows and the next
 * item's, or, after the last item, half a row below that item's centre.
 * Null while an item isn't measured.
 */
export function slotTargetY(
  items: readonly QueueItem[],
  activeIndex: number,
  slot: DropSlot,
  rectOf: RectOf,
  rowHeight: number,
): number | null {
  const band = slotBands(items, activeIndex, rectOf)?.find((b) => b.id === slot.afterId);
  if (!band) return null;
  return band.bottom === Infinity ? band.centre + rowHeight / 2 : (band.centre + band.bottom) / 2;
}

export interface QueueLayoutProjection {
  /** Each entry's type once dropped, by its current index. */
  types: QueueEntryType[];
  /** How far each row moves, in pixels, by its current index. */
  rowOffsets: number[];
  /**
   * For each current run, in the order {@link groupRuns} gives them, how far
   * its header moves, in pixels, or null when the drop leaves the run with
   * no rows.
   */
  headerOffsets: (number | null)[];
}

/**
 * Project the queue's layout once the entry at `activeIndex` is dropped in
 * `slot`, from the items' measured positions. Returns null when there is
 * nothing to project: no slot, or an item not yet measured.
 *
 * A slot's type is always that of a header already drawn, so every header
 * the drop needs already exists. Headers only move, or — when the dragged
 * entry was alone in its group — lose all their rows.
 */
export function projectQueueLayout(
  types: readonly QueueEntryType[],
  items: readonly QueueItem[],
  rectOf: RectOf,
  activeIndex: number,
  slot: DropSlot | null,
): QueueLayoutProjection | null {
  if (!slot || activeIndex < 0 || activeIndex >= types.length) return null;
  const rects = new Map<string, VerticalRect>();
  for (const item of items) {
    const rect = rectOf(item.id);
    if (!rect) return null;
    rects.set(item.id, rect);
  }
  const rowIds: string[] = [];
  const headers: Extract<QueueItem, { kind: 'header' }>[] = [];
  for (const item of items) {
    if (item.kind === 'row') rowIds[item.index] = item.id;
    else headers.push(item);
  }
  // A header's share of the layout runs from its top to its first row's top,
  // which it directly precedes in the list.
  const headerExtent = (header: (typeof headers)[number]) =>
    rects.get(items[items.indexOf(header) + 1].id)!.top - rects.get(header.id)!.top;

  const projectedTypes = [...types];
  projectedTypes[activeIndex] = slot.type;
  const order = arrayMove([...types.keys()], activeIndex, slot.index);
  const currentRuns = groupRuns(types);
  const finalRuns = groupRuns(order.map((index) => projectedTypes[index]));

  // Lay the final order out from the top of the list, which is always a
  // header's: each final run's header (the current run of the same type and
  // ordinal, the first Replies run's for the first Replies run, and so on),
  // then its rows.
  const rowTops = new Array<number>(types.length);
  const headerTops = new Array<number | null>(currentRuns.length).fill(null);
  let y = rects.get(items[0].id)!.top;
  for (const run of finalRuns) {
    const runIndex = currentRuns.findIndex((current) => current.type === run.type && current.ordinal === run.ordinal);
    if (runIndex === -1) return null;
    headerTops[runIndex] = y;
    y += headerExtent(headers[runIndex]);
    for (const index of order.slice(run.start, run.start + run.count)) {
      rowTops[index] = y;
      y += rects.get(rowIds[index])!.height;
    }
  }

  return {
    types: projectedTypes,
    rowOffsets: rowTops.map((top, index) => top - rects.get(rowIds[index])!.top),
    headerOffsets: headers.map((header, runIndex) => {
      const top = headerTops[runIndex];
      return top === null ? null : top - rects.get(header.id)!.top;
    }),
  };
}

/**
 * A dnd-kit sorting strategy that moves each item of the list to its
 * projected place (see {@link projectQueueLayout}) for the slot the dragged
 * row is over. dnd-kit calls a strategy once per item on each render, with
 * indices into `items`, so the projection is computed once per measurement
 * and target and shared between the items. Make one per queue (`types` and
 * `items` are fixed for the strategy's lifetime).
 */
export function groupedSortingStrategy(types: readonly QueueEntryType[], items: readonly QueueItem[]): SortingStrategy {
  let cached:
    | {
        rects: readonly ClientRect[];
        activeIndex: number;
        overIndex: number;
        projection: QueueLayoutProjection | null;
      }
    | undefined;
  return ({ rects, activeIndex, overIndex, index }) => {
    if (cached?.rects !== rects || cached.activeIndex !== activeIndex || cached.overIndex !== overIndex) {
      const active = items[activeIndex];
      const overId = items[overIndex]?.id;
      let projection: QueueLayoutProjection | null = null;
      if (active?.kind === 'row' && overId !== undefined) {
        const slot = dropSlots(items, types, active.index).find((s) => s.afterId === overId) ?? null;
        const byId = new Map(items.map((item, i) => [item.id, rects[i]]));
        projection = projectQueueLayout(types, items, (id) => byId.get(id), active.index, slot);
      }
      cached = { rects, activeIndex, overIndex, projection };
    }
    const item = items[index];
    const y =
      item?.kind === 'row'
        ? (cached.projection?.rowOffsets[item.index] ?? 0)
        : item
          ? (cached.projection?.headerOffsets[item.runIndex] ?? 0)
          : 0;
    return { x: 0, y, scaleX: 1, scaleY: 1 };
  };
}

/** A drag in progress: the list as drawn, the dragged entry, and the slots the viewer may drop it in. */
export interface QueueDrag {
  items: readonly QueueItem[];
  activeIndex: number;
  slots: readonly DropSlot[];
}

/**
 * The dnd-kit data for the row of the entry at `index`: how to work out its
 * drag, should it be dragged (see {@link activeQueueDrag}). The drag is
 * worked out once, the first time it's asked for, since the collision
 * detection asks on every pointer move; a change to the queue makes the
 * row's data afresh.
 */
export function queueDragData(dragOf: (index: number) => QueueDrag, index: number): { queueDrag: () => QueueDrag } {
  let drag: QueueDrag | undefined;
  return { queueDrag: () => (drag ??= dragOf(index)) };
}

/**
 * The drag of the row dnd-kit says is active, from the data the row carries
 * (see {@link queueDragData}). dnd-kit hands the active draggable to the
 * collision detection, the keyboard sensor, and the announcements, none of
 * which can read React state, so this is how they learn the drag.
 */
export function activeQueueDrag(active: Active | null | undefined): QueueDrag | null {
  const queueDrag = active?.data.current?.queueDrag as (() => QueueDrag) | undefined;
  return queueDrag ? queueDrag() : null;
}

/**
 * The items' rects during the drag of `drag`'s entry, as if its row were
 * still `height` tall. The row can change height while it is dragged, as a
 * long topic wraps onto more lines beside the type that the row would take,
 * which moves the items below it. That would move the slot that it is in,
 * which decides the type, and so its height, and it would go back and forth
 * between 2 slots for as long as it was held.
 */
function steadyRects(
  drag: QueueDrag,
  droppableRects: ReadonlyMap<UniqueIdentifier, ClientRect>,
  height: number,
): RectOf {
  const at = drag.items.findIndex((item) => item.kind === 'row' && item.index === drag.activeIndex);
  // dnd-kit measures the items below a row whenever it measures the row, so
  // they are as far from where they would be as its height is from `height`.
  const grown = (droppableRects.get(drag.items[at]?.id)?.height ?? height) - height;
  const below = new Set(drag.items.slice(at + 1).map((item) => item.id));
  return (id) => {
    const rect = droppableRects.get(id);
    return rect && below.has(id) ? { top: rect.top - grown, height: rect.height } : rect;
  };
}

/**
 * Makes a dnd-kit collision detection that reports the slot under the
 * dragged row's centre (see {@link slotAtY}) as a collision with the item it
 * follows, which dnd-kit then reports as `over`. Measured from the items'
 * rects as laid out when the drag began, like dnd-kit's own detections, so
 * the bands don't shift as the preview moves rows and headers, and as if the
 * row were still `pickedUpHeight()` tall, as when it was picked up (see
 * `steadyRects`), or as tall as it is, before that is known.
 */
export function queueSlotCollision(pickedUpHeight: () => number | null): CollisionDetection {
  return ({ active, collisionRect, droppableRects }): Collision[] => {
    const drag = activeQueueDrag(active);
    if (!drag) return [];
    const height = pickedUpHeight() ?? collisionRect.height;
    const centre = collisionRect.top + height / 2;
    const slot = slotAtY(drag.items, drag.activeIndex, drag.slots, steadyRects(drag, droppableRects, height), centre);
    return slot ? [{ id: slot.afterId }] : [];
  };
}

/**
 * Makes a dnd-kit keyboard coordinate getter that moves the dragged row one
 * slot up or down per arrow key, among the slots the viewer may use, so a
 * header between two groups takes two presses to cross: one to the end of
 * the group above it, one more to the start of its own. It goes by the
 * row's height as {@link queueSlotCollision} does.
 */
export function queueSlotKeyboardCoordinates(pickedUpHeight: () => number | null): KeyboardCoordinateGetter {
  return (event, { context: { active, collisionRect, droppableRects, over } }) => {
    if (event.code !== 'ArrowUp' && event.code !== 'ArrowDown') return undefined;
    event.preventDefault();
    const drag = activeQueueDrag(active);
    if (!drag || !collisionRect) return undefined;
    const height = pickedUpHeight() ?? collisionRect.height;
    const rectOf = steadyRects(drag, droppableRects, height);
    // The slot it's in is the one dnd-kit reports it over, unless it has yet
    // to report one.
    let current = drag.slots.findIndex((slot) => slot.afterId === over?.id);
    if (current === -1) {
      const centre = collisionRect.top + height / 2;
      const slot = slotAtY(drag.items, drag.activeIndex, drag.slots, rectOf, centre);
      current = slot ? drag.slots.indexOf(slot) : -1;
    }
    const next = drag.slots[current + (event.code === 'ArrowUp' ? -1 : 1)];
    if (current === -1 || !next) return undefined;
    const y = slotTargetY(drag.items, drag.activeIndex, next, rectOf, height);
    return y === null ? undefined : { x: collisionRect.left, y: y - height / 2 };
  };
}

/**
 * How a drag across the queue finds its slot: by pointer, with
 * `collisionDetection`, and by keyboard, with `coordinateGetter`. Both go
 * by the dragged row's height when it was picked up, which `pickUp` is told
 * as each drag starts. Make one per queue.
 */
export interface QueueSlotDrag {
  collisionDetection: CollisionDetection;
  coordinateGetter: KeyboardCoordinateGetter;
  pickUp: (height: number | null) => void;
}

export function queueSlotDrag(): QueueSlotDrag {
  let pickedUpHeight: number | null = null;
  return {
    collisionDetection: queueSlotCollision(() => pickedUpHeight),
    coordinateGetter: queueSlotKeyboardCoordinates(() => pickedUpHeight),
    pickUp: (height) => {
      pickedUpHeight = height;
    },
  };
}
