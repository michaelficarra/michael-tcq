import { restrictToParentElement } from '@dnd-kit/modifiers';
import type { Modifier } from '@dnd-kit/core';

/**
 * A dnd-kit modifier that keeps a dragged row in its list, which must be its
 * parent element, or within half the row's height of either end.
 *
 * Rows change places as the centre of one passes the other's. Kept wholly
 * within the list, as `restrictToParentElement` does, a row that is taller than
 * the last one could never get its centre as far as that one's, and so could
 * never be dropped after it, nor before a shorter first one.
 */
export const restrictToList: Modifier = (args) => {
  const { containerNodeRect: list, draggingNodeRect: row } = args;
  if (!list || !row) return args.transform;
  const overhang = row.height / 2;
  const reach = {
    ...list,
    top: list.top - overhang,
    bottom: list.bottom + overhang,
    height: list.height + 2 * overhang,
  };
  return restrictToParentElement({ ...args, containerNodeRect: reach });
};
