/**
 * A menu button: a button that opens a menu of actions. Every menu in the app
 * is built on this hook, with items and looks of its own. Spread `buttonProps`
 * onto the button and, while `open`, `menuProps` onto the menu after it:
 *
 *     <button {...buttonProps}>Actions</button>
 *     {open && <div {...menuProps}>…items…</div>}
 *
 * `usePopover` supplies top-layer stacking, light dismiss, and the "click the
 * open trigger" race fix, and `useMenuPlacement` places the menu: below the
 * button, lined up with its start or end edge, and above it when there is no
 * room below. On top of those, this follows the WAI-ARIA menu button pattern:
 * focus moves to the first item on opening, the arrow keys, Home, and End move
 * between items, and Esc closes the menu and returns focus to the button.
 *
 * An item calls `close()` before it acts, so a dialog it opens returns focus
 * to the button when it closes, as the PRD's Dialogs section requires.
 *
 * Items are whatever has the role `menuitem` or `menuitemradio` in the menu.
 * Those that can't be used take the focus like the rest, so that pressing one
 * can say why (see ActionButton).
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import { useMenuPlacement } from './useMenuPlacement.js';
import { usePopover } from './usePopover.js';

/** The menu's items, in order. */
function itemsOf(menu: HTMLElement | null): HTMLElement[] {
  return menu ? Array.from(menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')) : [];
}

/** Pointer presses don't reach a draggable ancestor, so pressing the button or an item never starts a drag. */
const stopPointer = (e: PointerEvent) => e.stopPropagation();

/**
 * @param align - Line the menu up with its button's left (`start`) or right (`end`) edge.
 * @param anchorRef - Place the menu beside this element instead of the whole button.
 */
export function useMenuButton(align: 'start' | 'end', anchorRef?: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();

  const dismiss = useCallback(() => setOpen(false), []);
  const { popoverRef, popoverElementRef, triggerProps, consumeTriggerClick } = usePopover(open, dismiss);
  const hasButtonMoved = useMenuPlacement(open, popoverElementRef, anchorRef ?? buttonRef, align);

  // Focus the first item on opening. A hidden popover's items can't take
  // focus, so this must follow `useMenuPlacement`, whose layout effect shows
  // the menu.
  useLayoutEffect(() => {
    if (open) itemsOf(popoverElementRef.current)[0]?.focus({ preventScroll: true });
  }, [open, popoverElementRef]);

  // A fixed-position menu would drift away from its button as whatever holds
  // the button scrolls, so that closes it, if it has moved the button. Captured,
  // to catch scrolling containers as well as the window.
  useEffect(() => {
    if (!open) return;
    const onScroll = (e: Event) => {
      if ((e.target as Node).contains(buttonRef.current) && hasButtonMoved()) dismiss();
    };
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', dismiss);
    };
  }, [open, dismiss, hasButtonMoved]);

  /**
   * Close the menu, returning focus to its button. An item whose action moves
   * focus itself, such as opening an editor, passes `returnFocus: false`.
   */
  const close = useCallback(
    ({ returnFocus = true }: { returnFocus?: boolean } = {}) => {
      if (returnFocus) buttonRef.current?.focus();
      dismiss();
    },
    [dismiss],
  );

  function handleMenuKeyDown(e: KeyboardEvent<HTMLElement>) {
    // Keep every key inside the menu: a draggable ancestor row would
    // otherwise start a keyboard drag on Enter or Space, and the meeting's
    // single-key shortcuts would fire as the user types.
    e.stopPropagation();
    const items = itemsOf(popoverElementRef.current);
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    switch (e.key) {
      case 'ArrowDown':
        next = items[(index + 1) % items.length];
        break;
      case 'ArrowUp':
        next = items[(index - 1 + items.length) % items.length];
        break;
      case 'Home':
        next = items[0];
        break;
      case 'End':
        next = items.at(-1);
        break;
      case 'Escape':
        // Handled here rather than left to the popover's own Esc handling,
        // which doesn't return focus to the button in Safari (whose clicks
        // don't focus buttons).
        e.preventDefault();
        close();
        return;
      default:
        return;
    }
    e.preventDefault();
    next?.focus();
  }

  return {
    open,
    close,
    /** The button, for what else is placed beside it, such as a confirmation. */
    buttonRef,
    buttonProps: {
      ref: buttonRef,
      type: 'button',
      // A click that ends the gesture which just light-dismissed the menu
      // leaves it closed rather than reopening it.
      onClick: () => setOpen(!consumeTriggerClick() && !open),
      onPointerDown: (e: PointerEvent) => {
        triggerProps.onPointerDown();
        stopPointer(e);
      },
      'aria-haspopup': 'menu',
      'aria-expanded': open,
      'aria-controls': open ? menuId : undefined,
    },
    menuProps: {
      ref: popoverRef,
      id: menuId,
      popover: 'auto',
      role: 'menu',
      onKeyDown: handleMenuKeyDown,
      onPointerDown: stopPointer,
    },
  } as const;
}
