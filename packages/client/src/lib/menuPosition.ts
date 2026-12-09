/**
 * Placement of a dropdown menu beside the button that opens it, for the
 * menus positioned in JS (see "Positioning stays in JS" in
 * docs/ARCHITECTURE.md). Pure, so the arithmetic is testable without a
 * layout engine; callers measure the button and the rendered menu.
 */

/** Space kept between a menu and the edges of the window, in pixels. */
export const MENU_VIEWPORT_MARGIN = 8;

/** Space between a menu and its button, in pixels. */
const MENU_GAP = 6;

/** The edges of a measured element, as in `DOMRect`. */
interface Edges {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

interface Size {
  width: number;
  height: number;
}

/**
 * Where to put a menu of size `menu` for a button at `anchor`, in a window
 * of size `viewport`. The menu opens below the button, lined up with its
 * left edge (`start`) or its right edge (`end`), then moves as little as it
 * must to stay inside the window: sideways at the window's edges, and above
 * the button when it would run off the bottom and there is room above.
 */
export function menuPosition(
  anchor: Edges,
  menu: Size,
  viewport: Size,
  align: 'start' | 'end',
): { top: number; left: number } {
  const preferredLeft = align === 'start' ? anchor.left : anchor.right - menu.width;
  const maxLeft = viewport.width - MENU_VIEWPORT_MARGIN - menu.width;
  // The left margin wins over the right one when the menu is wider than the
  // window, so its start, where the reading begins, stays visible.
  const left = Math.max(MENU_VIEWPORT_MARGIN, Math.min(preferredLeft, maxLeft));

  const below = anchor.bottom + MENU_GAP;
  const above = anchor.top - MENU_GAP - menu.height;
  const fitsBelow = below + menu.height <= viewport.height - MENU_VIEWPORT_MARGIN;
  const top = !fitsBelow && above >= MENU_VIEWPORT_MARGIN ? above : below;

  return { top, left };
}
