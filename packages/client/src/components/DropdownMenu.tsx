/**
 * The general-purpose menu button: a trigger, and a menu of actions given as a
 * list of labels and handlers (see `useMenuButton`, which it shares with the
 * menus that draw their own items). Used for the menu beside the agenda's Add
 * item button and its per-row ⋯ menus.
 */

import type { ReactNode } from 'react';
import { useMenuButton } from '../hooks/useMenuButton.js';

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

export function DropdownMenu({
  label,
  children,
  items,
  align = 'end',
  triggerClassName = '',
  title,
  disabled = false,
}: DropdownMenuProps) {
  const { open, close, buttonProps, menuProps } = useMenuButton(align);

  return (
    <>
      <button {...buttonProps} aria-label={label} title={title} disabled={disabled} className={triggerClassName}>
        {children}
      </button>
      {open && (
        <div
          {...menuProps}
          aria-label={label}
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
                onClick={() => {
                  close();
                  item.onSelect();
                }}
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
