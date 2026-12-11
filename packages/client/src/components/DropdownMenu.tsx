/**
 * The general-purpose menu button: a trigger, and a menu of actions given as a
 * list of labels and handlers (see `useMenuButton`, which it shares with the
 * menus that draw their own items). Used for the menu beside the agenda's Add
 * item button and its per-row ⋯ menus.
 */

import type { ReactNode } from 'react';
import { useMenuButton } from '../hooks/useMenuButton.js';
import { MenuItem, MenuPanel, MenuSeparator } from './Menu.js';

/** One action in a menu. */
interface DropdownMenuItem {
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
}

export function DropdownMenu({ label, children, items, align = 'end', triggerClassName = '' }: DropdownMenuProps) {
  const { open, close, buttonProps, menuProps } = useMenuButton(align);

  return (
    <>
      <button {...buttonProps} aria-label={label} className={triggerClassName}>
        {children}
      </button>
      {open && (
        <MenuPanel menuProps={menuProps} label={label} className="min-w-40">
          {items.map((item, i) =>
            item === 'separator' ? (
              <MenuSeparator key={`separator-${i}`} />
            ) : (
              <MenuItem
                key={item.label}
                tone={item.variant}
                onClick={() => {
                  close();
                  item.onSelect();
                }}
                disabled={item.disabled}
                title={item.title}
              >
                {item.label}
              </MenuItem>
            ),
          )}
        </MenuPanel>
      )}
    </>
  );
}
