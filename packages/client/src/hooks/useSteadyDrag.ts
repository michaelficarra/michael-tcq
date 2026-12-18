import { useLayoutEffect } from 'react';
import { getClientRect, useDndContext, type ClientRect, type MeasuringConfiguration } from '@dnd-kit/core';

/**
 * Keeps the row being dragged in a `DndContext` under the pointer as others
 * change the page. Call it from within the context, and give the context
 * `STEADY_MEASURING`.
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

/**
 * The measurements of a `DndContext` that calls `useSteadyDrag`. dnd-kit takes
 * a measurement of the row being dragged that matches the last for no change.
 * But a row can move in its list, and be scrolled back to where it was, as
 * `KeepPlace` does, and it would then take that scroll for the reader's, and draw
 * the row as far from the pointer. So the measurement also says where the row's
 * top would be on the screen if nothing were scrolled.
 */
export const STEADY_MEASURING: MeasuringConfiguration = {
  draggable: {
    measure: (node): ClientRect & { unscrolledTop: number } => ({
      ...getClientRect(node, { ignoreTransform: true }),
      unscrolledTop: unscrolledTop(node),
    }),
  },
};

/**
 * Where the top of `element` would be on the screen if nothing were scrolled, as
 * laid out rather than as drawn, to the nearest pixel. Undoing its transform, as
 * dnd-kit does, can be out by a few pixels in WebKit while it slides to a place.
 */
export function unscrolledTop(element: HTMLElement): number {
  let top = 0;
  for (let at: Element | null = element; at instanceof HTMLElement; at = at.offsetParent) top += at.offsetTop;
  return top;
}

/**
 * Has dnd-kit measure the row being dragged again. It does so by itself only
 * when that row changes size, or something is added to or taken from what the
 * row is in, and not when rows above it change size. So something is added to
 * the page and taken away.
 */
export function measureDraggedAgain() {
  const nothing = document.createTextNode('');
  document.body.append(nothing);
  nothing.remove();
}
