/**
 * Places an open dropdown menu beside the button that opened it, inside the
 * window (see `menuPosition`). Used with {@link usePopover} by every menu
 * (through `useMenuButton`) and the home page's New meeting popover, by the
 * bubble that says why a control can't be used (`ReasonHint`), and by the
 * "Copied" confirmation (`useCopyConfirmation`).
 *
 * The menu's size is only known once it is laid out, and a closed popover
 * isn't, so this shows the popover itself (usePopover's own later
 * `showPopover()` then finds it open, which it tolerates), measures it, and
 * sets its fixed position — all in a layout effect, before the browser
 * paints, so the menu never appears in the wrong place first.
 *
 * For a popover that points at its button, it also says where that is: the
 * side of the button that the popover is on, as `data-side`, and how far along
 * the popover the button's centre is, as the CSS variable `--tcq-anchor-x`.
 */

import { useLayoutEffect, type RefObject } from 'react';
import { menuPosition, type MenuAlign, type MenuSide } from '../lib/menuPosition.js';

interface MenuPlacementOptions {
  /**
   * Place the menu again whenever anything scrolls or the window resizes,
   * so it stays beside its button. For a popover holding a text field,
   * which can't close on scroll as a menu does: on a phone,
   * focusing the field opens the keyboard, which can scroll or resize the
   * window.
   */
  follow?: boolean;
  /** The side to open on when there is room on both. Defaults to `below`. */
  prefer?: MenuSide;
}

/**
 * @param open - Whether the menu is open; the caller renders it only then.
 * @param menuRef - The menu element (usePopover's `popoverElementRef`).
 * @param triggerRef - The button that opens the menu.
 * @param align - Line the menu up with the button's left (`start`) or right (`end`) edge, or its centre.
 */
export function useMenuPlacement(
  open: boolean,
  menuRef: RefObject<HTMLElement | null>,
  triggerRef: RefObject<HTMLElement | null>,
  align: MenuAlign,
  { follow = false, prefer = 'below' }: MenuPlacementOptions = {},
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
      const anchor = trigger.getBoundingClientRect();
      const { top, left } = menuPosition(
        anchor,
        { width, height },
        { width: window.innerWidth, height: window.innerHeight },
        align,
        prefer,
      );
      menu.style.top = `${top}px`;
      menu.style.left = `${left}px`;
      menu.dataset.side = top < anchor.top ? 'above' : 'below';
      menu.style.setProperty('--tcq-anchor-x', `${(anchor.left + anchor.right) / 2 - left}px`);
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
  }, [open, menuRef, triggerRef, align, follow, prefer]);
}
