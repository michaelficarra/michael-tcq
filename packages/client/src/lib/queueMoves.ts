/**
 * Moving a queue entry from its ⋯ menu (see `moves`). The Move dialog's
 * places are the slots that a drag could drop the entry in (see
 * `queueLayout`), so the menu and a drag can do the same things, and both
 * offer only the moves that the server accepts.
 */

import { QUEUE_ENTRY_LABELS, type QueueEntry, type QueueEntryType } from '@tcq/shared';
import { ENTRY_TYPE_STYLES } from '../components/entryTypes.js';
import { entryTitle } from './entryTitle.js';
import { placeName, type EntryMoves, type GroupEnd, type GroupEnds, type MovePlace } from './moves.js';
import type { DropSlot, QueueDrag, QueueRun } from './queueLayout.js';

/**
 * How the entry that `drag` would drag can be moved among `entries`, the
 * queue in order. A place goes by the id of the item its slot follows. The
 * 2 sides of a group header are places of their own, after the last entry
 * above it and at the top of the group below, since they give the entry
 * different types. Null if there is nowhere the viewer may put it, which can
 * only be in a queue whose order is already broken.
 */
export function queueMoves(
  entries: readonly QueueEntry[],
  { items, activeIndex, slots }: QueueDrag,
): EntryMoves | null {
  if (slots.length === 0) return null;
  const entry = entries[activeIndex];
  const labels = new Map(
    items.map((item) => [
      item.id,
      item.kind === 'header'
        ? `At the top of ${ENTRY_TYPE_STYLES[item.type].plural}`
        : // With its position, as several entries can say the same.
          `After ${item.index + 1}, “${placeName(entryTitle(entries[item.index]))}”`,
    ]),
  );
  const places = slots.map(({ afterId, type }): MovePlace => ({
    id: afterId,
    label: labels.get(afterId)!,
    group: ENTRY_TYPE_STYLES[type].plural,
    note:
      type === entry.type
        ? undefined
        : {
            text: `Becomes a ${QUEUE_ENTRY_LABELS[type]} in this position`,
            className: ENTRY_TYPE_STYLES[type].text,
          },
  }));
  // In such a queue, the entry can also be somewhere that no slot allows.
  const current = slots.find((slot) => slot.index === activeIndex && slot.type === entry.type) ?? slots[0];
  return { name: entryTitle(entry), places, current: current.afterId };
}

/** Where the entry at `index` lands at `end` of its group, one of `runs`, keeping its type. */
export function queueEndSlot(
  runs: readonly QueueRun[],
  index: number,
  end: GroupEnd,
): Pick<DropSlot, 'index' | 'type'> {
  const { type, start, count } = runs.find((run) => index < run.start + run.count)!;
  return { index: end === 'top' ? start : start + count - 1, type };
}

/**
 * Whether the entry at `index` can go to either end of its group.
 * `moveError(to, type)` says why the viewer may not move it to index `to` as
 * an entry of `type`, or gives null if they may (see `queueMoveError`).
 */
export function queueGroupEnds(
  runs: readonly QueueRun[],
  index: number,
  moveError: (to: number, type: QueueEntryType) => string | null,
): GroupEnds {
  const group = ENTRY_TYPE_STYLES[queueEndSlot(runs, index, 'top').type].plural;
  const blocked = (end: GroupEnd) => {
    const slot = queueEndSlot(runs, index, end);
    return slot.index === index ? `The entry is already at the ${end} of ${group}.` : moveError(slot.index, slot.type);
  };
  return { group, blocked: { top: blocked('top'), bottom: blocked('bottom') } };
}
