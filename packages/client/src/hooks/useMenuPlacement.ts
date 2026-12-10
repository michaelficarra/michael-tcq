/**
 * Places an open dropdown menu beside the button that opened it, inside the
 * window (see `menuPosition`). Used with {@link usePopover} by the
 * saved-topics menu, the queue entries' ⋯ menus, the chair dock's Queue menu,
 * and `DropdownMenu`.
 *
 * The menu's size is only known once it is laid out, and a closed popover
 * isn't, so this shows the popover itself (usePopover's own later
 * `showPopover()` then finds it open, which it tolerates), measures it, and
 * sets its fixed position — all in a layout effect, before the browser
 * paints, so the menu never appears in the wrong place first.
 */

import { useLayoutEffect, type RefObject } from 'react';
import { menuPosition } from '../lib/menuPosition.js';

/**
 * @param open - Whether the menu is open; the caller renders it only then.
 * @param menuRef - The menu element (usePopover's `popoverElementRef`).
 * @param triggerRef - The button that opens the menu.
 * @param align - Line the menu up with the button's left (`start`) or right (`end`) edge.
 */
export function useMenuPlacement(
  open: boolean,
  menuRef: RefObject<HTMLElement | null>,
  triggerRef: RefObject<HTMLElement | null>,
  align: 'start' | 'end',
): void {
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const trigger = triggerRef.current;
    if (!open || !menu || !trigger) return;
    try {
      menu.showPopover();
    } catch {
      /* already showing */
    }
    const { width, height } = menu.getBoundingClientRect();
    const { top, left } = menuPosition(
      trigger.getBoundingClientRect(),
      { width, height },
      { width: window.innerWidth, height: window.innerHeight },
      align,
    );
    menu.style.top = `${top}px`;
    menu.style.left = `${left}px`;
  }, [open, menuRef, triggerRef, align]);
}
