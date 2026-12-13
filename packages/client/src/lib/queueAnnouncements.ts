/**
 * What screen readers hear while a queue entry is dragged. dnd-kit's
 * default announcements name items by id, which for queue entries is a
 * UUID; these name the entry by position, type, and topic instead. They
 * also say when a drop would change the entry's type, which sighted users
 * see from the group header the entry moves under.
 */

import type { Active, Announcements, UniqueIdentifier } from '@dnd-kit/core';
import { QUEUE_ENTRY_LABELS, type QueueEntry } from '@tcq/shared';
import { entryTitle } from './entryTitle.js';
import type { DropSlot } from './queueLayout.js';
import { plainDisplayText } from './zonedDateTime.js';

/**
 * Announcements for dragging among `entries`, the queue in order.
 * `slotOf(active, id)` gives the drop slot the dragged entry is in when
 * dnd-kit reports it over `id` (see `queueSlotCollision`), which is only
 * ever a slot the viewer may use.
 */
export function queueAnnouncements(
  entries: readonly QueueEntry[],
  slotOf: (active: Active, id: UniqueIdentifier) => DropSlot | undefined,
): Required<Pick<Announcements, 'onDragStart' | 'onDragOver' | 'onDragEnd' | 'onDragCancel'>> {
  const indexOf = (id: UniqueIdentifier | undefined) => entries.findIndex((entry) => entry.id === id);
  /** ", <verb> a New Topic", or nothing when the drop keeps the entry's type. */
  const typeChange = (from: number, slot: DropSlot, verb: string) =>
    slot.type === entries[from].type ? '' : `, ${verb} a ${QUEUE_ENTRY_LABELS[slot.type]}`;
  // Whether no `onDragOver` has come since the last pick-up. dnd-kit reports
  // the entry over where it started straight after it's picked up, and the
  // live region holds one announcement, so saying so would replace the
  // pick-up's announcement before it was read.
  let justPickedUp = false;

  return {
    onDragStart({ active }) {
      const from = indexOf(active.id);
      if (from === -1) return undefined;
      justPickedUp = true;
      const entry = entries[from];
      const title = plainDisplayText(entryTitle(entry));
      const type = entry.pending ? '' : `${QUEUE_ENTRY_LABELS[entry.type]}: `;
      return `Picked up entry ${from + 1} of ${entries.length}, ${type}${title}.`;
    },
    onDragOver({ active, over }) {
      const first = justPickedUp;
      justPickedUp = false;
      const from = indexOf(active.id);
      if (from === -1) return undefined;
      const slot = over ? slotOf(active, over.id) : undefined;
      if (!slot) return 'Entry is no longer over the queue.';
      const change = typeChange(from, slot, 'becoming');
      if (slot.index !== from) return `Entry would move to position ${slot.index + 1}${change}.`;
      // Where it started, unless it's on the other side of a group header,
      // where it keeps its place but joins the other group.
      if (!change && first) return undefined;
      return `Entry would stay at position ${from + 1}${change}.`;
    },
    onDragEnd({ active, over }) {
      const from = indexOf(active.id);
      if (from === -1) return undefined;
      const slot = over ? slotOf(active, over.id) : undefined;
      if (!slot || (slot.index === from && slot.type === entries[from].type)) {
        return `Entry ${from + 1} stays where it was.`;
      }
      if (slot.index === from) return `Entry ${from + 1} is now a ${QUEUE_ENTRY_LABELS[slot.type]}.`;
      return `Entry moved to position ${slot.index + 1}${typeChange(from, slot, 'now')}.`;
    },
    onDragCancel({ active }) {
      const from = indexOf(active.id);
      if (from === -1) return undefined;
      return `Reordering cancelled. Entry ${from + 1} stays where it was.`;
    },
  };
}
