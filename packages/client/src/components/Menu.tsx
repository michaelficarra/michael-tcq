/**
 * The parts of every menu that a menu button opens (see `useMenuButton`): its
 * panel, its items, and the rules between groups of them.
 */

import type { ComponentProps, ReactNode } from 'react';
import type { useMenuButton } from '../hooks/useMenuButton.js';
import { ActionButton, type ActionButtonProps } from './ActionButton.js';

interface MenuPanelProps {
  /** The menu's props, from `useMenuButton`. */
  menuProps: ReturnType<typeof useMenuButton>['menuProps'];
  /** The menu's accessible name, where its button's isn't enough. */
  label?: string;
  /** Its width limits, such as `min-w-44`, which suit its items. */
  className?: string;
  children: ReactNode;
}

/** The panel of an open menu, in the top layer beside its button. */
export function MenuPanel({ menuProps, label, className = '', children }: MenuPanelProps) {
  return (
    <div
      {...menuProps}
      aria-label={label}
      className={`tcq-popover fixed rounded-panel border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-800
                  shadow-lg py-1 text-left font-normal normal-case tracking-normal ${className}`}
    >
      {children}
    </div>
  );
}

/**
 * How an item's text is drawn: as an action, as one that destroys something,
 * or as one about the menu itself, such as editing what it lists.
 */
type MenuItemTone = 'default' | 'danger' | 'quiet';

const TONE_CLASSES: Record<MenuItemTone, string> = {
  default: 'text-stone-700 dark:text-stone-200',
  danger: 'text-red-700 dark:text-red-400',
  quiet: 'text-stone-600 dark:text-stone-400 italic',
};

/**
 * Every item's look: highlighted while hovered or focused from the keyboard,
 * and dimmed while it can't be used.
 */
const ITEM_CLASSES =
  'flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors ' +
  'cursor-pointer not-aria-disabled:hover:bg-stone-100 dark:not-aria-disabled:hover:bg-stone-700 ' +
  'focus-visible:bg-stone-100 dark:focus-visible:bg-stone-700 ' +
  'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

type MenuItemProps = {
  tone?: MenuItemTone;
  /** One of a group of choices (`menuitemradio`), rather than an action. */
  role?: 'menuitem' | 'menuitemradio';
} & (
  | ({ href?: undefined } & Omit<ActionButtonProps, 'role' | 'type'>)
  | ({ href: string } & Omit<ComponentProps<'a'>, 'role'>)
);

/** An item of a menu: an `ActionButton`, or a link when given an `href`. */
export function MenuItem({ tone = 'default', role = 'menuitem', className = '', ...props }: MenuItemProps) {
  const classes = `${ITEM_CLASSES} ${TONE_CLASSES[tone]} ${className}`;
  if (props.href !== undefined) return <a {...props} role={role} className={classes} />;
  return <ActionButton {...props} role={role} className={classes} />;
}

/** A rule between groups of a menu's items. */
export function MenuSeparator() {
  return <div role="separator" className="my-1 border-t border-stone-200 dark:border-stone-700" />;
}
