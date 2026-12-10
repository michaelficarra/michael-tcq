/**
 * Places an open dropdown menu beside the button that opened it, inside the
 * window (see `menuPosition`). Used with {@link usePopover} by the
 * saved-topics menu, the queue entries' ⋯ menus, the chair dock's menu (Queue,
 * or Chair actions on a phone), the bottom tab bar's More, `DropdownMenu`,
 * and the home page's New meeting popover.
 *
 * The menu's size is only known once it is laid out, and a closed popover
 * isn't, so this shows the popover itself (usePopover's own later
 * `showPopover()` then finds it open, which it tolerates), measures it, and
 * sets its fixed position — all in a layout effect, before the browser
 * paints, so the menu never appears in the wrong place first.
 */

import { useLayoutEffect, type RefObject } from 'react';
import { menuPosition } from '../lib/menuPosition.js';

interface MenuPlacementOptions {
  /**
   * Place the menu again whenever anything scrolls or the window resizes,
   * so it stays beside its button. For a popover holding a text field,
   * which can't close on scroll as `DropdownMenu` does: on a phone,
   * focusing the field opens the keyboard, which can scroll or resize the
   * window.
   */
  follow?: boolean;
}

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
  { follow = false }: MenuPlacementOptions = {},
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

    const place = () => {
      const { width, height } = menu.getBoundingClientRect();
      const { top, left } = menuPosition(
        trigger.getBoundingClientRect(),
        { width, height },
        { width: window.innerWidth, height: window.innerHeight },
        align,
      );
      menu.style.top = `${top}px`;
      menu.style.left = `${left}px`;
    };
    place();
    if (!follow) return;

    // Captured, to catch scrolling containers as well as the window.
    window.addEventListener('scroll', place, { capture: true, passive: true });
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, { capture: true });
      window.removeEventListener('resize', place);
    };
  }, [open, menuRef, triggerRef, align, follow]);
}
