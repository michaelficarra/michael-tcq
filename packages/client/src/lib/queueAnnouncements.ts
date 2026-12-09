/**
 * What screen readers hear while a queue entry is dragged. dnd-kit's
 * default announcements name items by id, which for queue entries is a
 * UUID; these name the entry by position, type, and topic instead. They
 * also say when a move would change the entry's type, which sighted users
 * see from the group header the entry moves under.
 */

import type { Announcements, UniqueIdentifier } from '@dnd-kit/core';
import { QUEUE_ENTRY_LABELS, typeAfterQueueMove, type QueueEntry } from '@tcq/shared';
import { plainDisplayText } from './zonedDateTime.js';

/**
 * Announcements for dragging among `entries`, the queue in order.
 * `canMove(from, to)` says whether the viewer may move an entry between
 * those indices, since a participant may not move theirs above someone
 * else's, and such a drop is refused.
 */
export function queueAnnouncements(
  entries: readonly QueueEntry[],
  canMove: (from: number, to: number) => boolean,
): Required<Pick<Announcements, 'onDragStart' | 'onDragOver' | 'onDragEnd' | 'onDragCancel'>> {
  const indexOf = (id: UniqueIdentifier | undefined) => entries.findIndex((entry) => entry.id === id);
  const types = entries.map((entry) => entry.type);
  /** ", <verb> a New Topic", or nothing when the move keeps the entry's type. */
  const typeChange = (from: number, to: number, verb: string) => {
    const type = typeAfterQueueMove(types, from, to);
    return type === types[from] ? '' : `, ${verb} a ${QUEUE_ENTRY_LABELS[type]}`;
  };
  // Whether no `onDragOver` has come since the last pick-up. dnd-kit reports
  // the entry over itself straight after it's picked up, and the live region
  // holds one announcement, so saying so would replace the pick-up's
  // announcement before it was read.
  let justPickedUp = false;

  return {
    onDragStart({ active }) {
      const from = indexOf(active.id);
      if (from === -1) return undefined;
      justPickedUp = true;
      const entry = entries[from];
      return `Picked up entry ${from + 1} of ${entries.length}, ${QUEUE_ENTRY_LABELS[entry.type]}: ${plainDisplayText(entry.topic)}.`;
    },
    onDragOver({ active, over }) {
      const first = justPickedUp;
      justPickedUp = false;
      const from = indexOf(active.id);
      if (from === -1) return undefined;
      const to = indexOf(over?.id);
      if (to === -1) return 'Entry is no longer over the queue.';
      if (to === from) return first ? undefined : `Entry would stay at position ${from + 1}.`;
      if (!canMove(from, to)) return `Entry can’t move to position ${to + 1}.`;
      return `Entry would move to position ${to + 1}${typeChange(from, to, 'becoming')}.`;
    },
    onDragEnd({ active, over }) {
      const from = indexOf(active.id);
      if (from === -1) return undefined;
      const to = indexOf(over?.id);
      if (to === -1 || to === from || !canMove(from, to)) return `Entry ${from + 1} stays where it was.`;
      return `Entry moved to position ${to + 1}${typeChange(from, to, 'now')}.`;
    },
    onDragCancel({ active }) {
      const from = indexOf(active.id);
      if (from === -1) return undefined;
      return `Reordering cancelled. Entry ${from + 1} stays where it was.`;
    },
  };
}
