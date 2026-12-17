/**
 * Placement of a dropdown menu beside the button that opens it, or of a bubble
 * beside the control it points at, for those positioned in JS (see "Positioning stays in JS" in
 * docs/ARCHITECTURE.md). Pure, so the arithmetic is testable without a
 * layout engine; callers measure the button and the rendered menu.
 */

/** Space kept between a menu and the edges of the window, in pixels. */
const MENU_VIEWPORT_MARGIN = 8;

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

/** What of its button a menu lines up with: the left edges, the right edges, or the centres. */
export type MenuAlign = 'start' | 'end' | 'centre';

/** The side of its button that a menu opens on. */
export type MenuSide = 'below' | 'above';

/**
 * Where to put a menu of size `menu` for a button at `anchor`, in a window
 * of size `viewport`. The menu opens on the side `prefer` names, lined up with
 * the button as `align` says, then moves as little as it must to stay inside
 * the window: sideways at the window's edges, and to the button's other side
 * when it would run off the window and there is room for it there. With room on
 * neither side, it runs off the window, unless it `mayCoverAnchor`, which is for
 * one that the pointer goes through, as it would otherwise take the button's
 * presses.
 */
export function menuPosition(
  anchor: Edges,
  menu: Size,
  viewport: Size,
  align: MenuAlign,
  prefer: MenuSide = 'below',
  mayCoverAnchor = false,
): { top: number; left: number } {
  const preferredLeft = {
    start: anchor.left,
    end: anchor.right - menu.width,
    centre: (anchor.left + anchor.right - menu.width) / 2,
  }[align];
  const maxLeft = viewport.width - MENU_VIEWPORT_MARGIN - menu.width;
  // The left margin wins over the right one when the menu is wider than the
  // window, so its start, where the reading begins, stays visible.
  const left = Math.max(MENU_VIEWPORT_MARGIN, Math.min(preferredLeft, maxLeft));

  const below = anchor.bottom + MENU_GAP;
  const above = anchor.top - MENU_GAP - menu.height;
  const fitsBelow = below + menu.height <= viewport.height - MENU_VIEWPORT_MARGIN;
  const fitsAbove = above >= MENU_VIEWPORT_MARGIN;
  const goesAbove = prefer === 'above' ? fitsAbove || !fitsBelow : fitsAbove && !fitsBelow;

  const beside = goesAbove ? above : below;
  if (!mayCoverAnchor) return { top: beside, left };
  const maxTop = viewport.height - MENU_VIEWPORT_MARGIN - menu.height;
  return { top: Math.max(MENU_VIEWPORT_MARGIN, Math.min(beside, maxTop)), left };
}
