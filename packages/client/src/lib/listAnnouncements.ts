/**
 * What screen readers hear while an item of a plain sortable list, the agenda
 * or the saved topics, is dragged: the item by name, and what it goes after.
 * These replace dnd-kit's defaults, which name items by their ids. The queue,
 * where a drop can also change an entry's type, has its own (see
 * `queueAnnouncements`).
 */

import { arrayMove } from '@dnd-kit/sortable';
import type { Active, Announcements, Over } from '@dnd-kit/core';
import { plainDisplayText } from './zonedDateTime.js';

interface NamedItem {
  id: string;
  /** The item's name as written, in markdown. It is announced as plain text. */
  name: string;
}

/** Announcements for dragging among `items`, in the order shown. */
export function listAnnouncements(
  items: readonly NamedItem[],
): Required<Pick<Announcements, 'onDragStart' | 'onDragOver' | 'onDragEnd' | 'onDragCancel'>> {
  const indexOf = (item: Active | Over | null) => items.findIndex(({ id }) => id === item?.id);
  const quoted = ({ name }: NamedItem) => `“${plainDisplayText(name)}”`;
  /** Where dropping the item at `from` over the one at `to` puts it: "first", or after another. */
  const placeOf = (from: number, to: number) =>
    to === 0 ? 'first' : `after ${quoted(arrayMove([...items], from, to)[to - 1])}, ${to + 1} of ${items.length}`;
  // Whether no `onDragOver` has come since the last pick-up. dnd-kit reports
  // the item over where it started straight after it's picked up, and the
  // live region holds one announcement, so saying so would replace the
  // pick-up's announcement before it was read.
  let justPickedUp = false;

  return {
    onDragStart({ active }) {
      const from = indexOf(active);
      if (from === -1) return undefined;
      justPickedUp = true;
      return `Picked up ${quoted(items[from])}, ${from + 1} of ${items.length}.`;
    },
    onDragOver({ active, over }) {
      const first = justPickedUp;
      justPickedUp = false;
      const from = indexOf(active);
      const to = indexOf(over);
      if (from === -1 || (first && to === from)) return undefined;
      if (to === -1 || to === from) return 'It would stay where it was.';
      return `It would go ${placeOf(from, to)}.`;
    },
    onDragEnd({ active, over }) {
      const from = indexOf(active);
      const to = indexOf(over);
      if (from === -1) return undefined;
      if (to === -1 || to === from) return `${quoted(items[from])} stays where it was.`;
      return `Moved ${quoted(items[from])} ${placeOf(from, to)}.`;
    },
    onDragCancel({ active }) {
      const from = indexOf(active);
      return from === -1 ? undefined : `Reordering cancelled. ${quoted(items[from])} stays where it was.`;
    },
  };
}
