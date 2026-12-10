/**
 * A menu button: a trigger that opens a native `popover="auto"` menu of
 * actions. Used for the menu beside the agenda's Add item button and its
 * per-row ⋯ menus.
 *
 * Built on `usePopover`, which supplies top-layer stacking, light dismiss,
 * and the "click the open trigger" race fix. On top of that it follows the
 * WAI-ARIA menu button pattern: focus moves to the first item on opening,
 * the arrow keys, Home, and End move between items, Esc closes the menu
 * and returns focus to the trigger, and choosing an item does the same
 * before running it — so a dialog the item opens returns focus to the
 * trigger when it closes, as the PRD's Dialogs section requires.
 *
 * `useMenuPlacement` places the menu, as it does the queue's menus: below
 * the trigger, lined up with its start or end edge, and above it when there
 * is no room below. The menu closes when the page scrolls rather than
 * drifting away from its trigger.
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
  type ReactNode,
} from 'react';
import { useMenuPlacement } from '../hooks/useMenuPlacement.js';
import { usePopover } from '../hooks/usePopover.js';

/** One action in a menu. */
export interface DropdownMenuItem {
  label: string;
  onSelect: () => void;
  /** Destructive actions are drawn in red. */
  variant?: 'danger';
  disabled?: boolean;
  /** Hover text; says why a disabled item is disabled. */
  title?: string;
}

/** A menu entry: an action, or a rule between groups of actions. */
export type DropdownMenuEntry = DropdownMenuItem | 'separator';

interface DropdownMenuProps {
  /** Accessible name of both the trigger and the menu. */
  label: string;
  /** The trigger's visible content. */
  children: ReactNode;
  items: DropdownMenuEntry[];
  /** Which edge of the trigger the menu lines up with. Defaults to `end`. */
  align?: 'start' | 'end';
  triggerClassName?: string;
  /** Hover text for the trigger. */
  title?: string;
  disabled?: boolean;
}

/** The menu's focusable items, in order. */
function enabledItems(menu: HTMLElement | null): HTMLElement[] {
  return menu ? Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')) : [];
}

export function DropdownMenu({
  label,
  children,
  items,
  align = 'end',
  triggerClassName = '',
  title,
  disabled = false,
}: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuId = useId();

  const close = useCallback(() => setOpen(false), []);
  const { popoverRef, popoverElementRef, triggerProps, consumeTriggerClick } = usePopover(open, close);
  useMenuPlacement(open, popoverElementRef, triggerRef, align);

  // Focus the first item on opening. A hidden popover's items can't take
  // focus, so this must follow `useMenuPlacement`, whose layout effect shows
  // the menu.
  useLayoutEffect(() => {
    if (open) enabledItems(popoverElementRef.current)[0]?.focus({ preventScroll: true });
  }, [open, popoverElementRef]);

  // A fixed-position menu would drift away from its trigger as the page
  // scrolls, so scrolling closes it. Captured, to catch scrolling
  // containers as well as the window.
  useEffect(() => {
    if (!open) return;
    window.addEventListener('scroll', close, { capture: true, passive: true });
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, { capture: true });
      window.removeEventListener('resize', close);
    };
  }, [open, close]);

  function toggle() {
    // A click that ends the gesture which just light-dismissed the menu
    // leaves it closed rather than reopening it.
    setOpen(!consumeTriggerClick() && !open);
  }

  function choose(item: DropdownMenuItem) {
    triggerRef.current?.focus();
    setOpen(false);
    item.onSelect();
  }

  function handleMenuKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    // Keep every key inside the menu: a draggable ancestor row would
    // otherwise start a keyboard drag on Enter or Space, and the meeting's
    // single-key shortcuts would fire as the user types.
    e.stopPropagation();
    const focusable = enabledItems(popoverElementRef.current);
    const index = focusable.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement | undefined;
    switch (e.key) {
      case 'ArrowDown':
        next = focusable[(index + 1) % focusable.length];
        break;
      case 'ArrowUp':
        next = focusable[(index - 1 + focusable.length) % focusable.length];
        break;
      case 'Home':
        next = focusable[0];
        break;
      case 'End':
        next = focusable.at(-1);
        break;
      case 'Escape':
        // Handled here rather than left to the popover's own Esc handling,
        // which doesn't return focus to the trigger in Safari (whose clicks
        // don't focus buttons).
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      default:
        return;
    }
    e.preventDefault();
    next?.focus();
  }

  // Pointer presses don't reach a draggable ancestor either, so pressing
  // the trigger or an item never starts a drag.
  const stopPointer = (e: PointerEvent) => e.stopPropagation();

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={toggle}
        onPointerDown={(e) => {
          triggerProps.onPointerDown();
          stopPointer(e);
        }}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={title}
        disabled={disabled}
        className={triggerClassName}
      >
        {children}
      </button>
      {open && (
        <div
          ref={popoverRef}
          id={menuId}
          popover="auto"
          role="menu"
          aria-label={label}
          onKeyDown={handleMenuKeyDown}
          onPointerDown={stopPointer}
          className="tcq-popover fixed min-w-40 rounded border border-stone-200 dark:border-stone-700
                     bg-white dark:bg-stone-800 shadow-lg py-1 text-left font-normal normal-case tracking-normal"
        >
          {items.map((item, i) =>
            item === 'separator' ? (
              <div
                key={`separator-${i}`}
                role="separator"
                className="my-1 border-t border-stone-200 dark:border-stone-700"
              />
            ) : (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                onClick={() => choose(item)}
                disabled={item.disabled}
                title={item.title}
                className={`block w-full text-left px-3 py-1.5 text-sm transition-colors cursor-pointer
                            hover:bg-stone-100 dark:hover:bg-stone-700 focus-visible:bg-stone-100 dark:focus-visible:bg-stone-700
                            disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent ${
                              item.variant === 'danger'
                                ? 'text-red-700 dark:text-red-400'
                                : 'text-stone-700 dark:text-stone-200'
                            }`}
              >
                {item.label}
              </button>
            ),
          )}
        </div>
      )}
    </>
  );
}
