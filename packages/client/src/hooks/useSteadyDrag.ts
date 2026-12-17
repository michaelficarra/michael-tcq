import { useLayoutEffect } from 'react';
import { useDndContext } from '@dnd-kit/core';

/**
 * Keeps the row being dragged in a `DndContext` under the pointer as others
 * change the page. Call it from within the context.
 *
 * dnd-kit measures that row again whenever something around it comes or goes,
 * and draws it as far from there as its list has scrolled since. But it draws the
 * row before it starts counting again, so the row jumps by as far as the list
 * had scrolled until then. It also starts counting only from where the next
 * scroll ends, so the row is out by that for the rest of the drag. A scroll that
 * goes nowhere has it start at once, and draw the row again before it is seen.
 */
export function useSteadyDrag() {
  const { activeNodeRect, scrollableAncestors } = useDndContext();
  const scroller = scrollableAncestors[0];
  useLayoutEffect(() => {
    if (activeNodeRect) scroller?.dispatchEvent(new Event('scroll'));
  }, [activeNodeRect, scroller]);
}
