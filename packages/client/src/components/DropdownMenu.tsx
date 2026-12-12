/**
 * The general-purpose menu button: a trigger, and a menu of actions given as a
 * list of labels and handlers (see `useMenuButton`, which it shares with the
 * menus that draw their own items). Used for the menu beside the agenda's Add
 * item button and its per-row ⋯ menus. A menu that draws some items of its own
 * can list the rest in the same way, with `DropdownMenuItems`.
 */

import type { ReactNode } from 'react';
import { useMenuButton } from '../hooks/useMenuButton.js';
import { MenuItem, MenuPanel, MenuSeparator } from './Menu.js';

/** One action in a menu. */
interface DropdownMenuItem {
  label: string;
  /** Drawn before the label. */
  icon?: ReactNode;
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

interface DropdownMenuItemsProps {
  items: readonly DropdownMenuEntry[];
  /** Closes the menu, returning focus to its button, before an action is taken (see `useMenuButton`). */
  close: () => void;
}

/** The items of an open menu, given as a list. */
export function DropdownMenuItems({ items, close }: DropdownMenuItemsProps) {
  return items.map((item, i) =>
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
        {item.icon}
        {item.label}
      </MenuItem>
    ),
  );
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
          <DropdownMenuItems items={items} close={close} />
        </MenuPanel>
      )}
    </>
  );
}
