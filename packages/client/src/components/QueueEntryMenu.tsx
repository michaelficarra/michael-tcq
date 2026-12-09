/**
 * A queue entry's actions, behind a ⋯ button at the end of its row: Edit,
 * the types a chair may change it to (its own type among them, checked but
 * disabled, so the list reads the same for every entry), and Delete. One
 * menu instead of a row of text buttons keeps a long queue quiet, and lists
 * the type change as an explicit choice of named types rather than a click
 * on the type label that cycles through them.
 *
 * The menu is a native `popover="auto"` (see `usePopover`), placed beside
 * its button by `useMenuPlacement`, like the saved-topics menu.
 */

import { useRef, useState } from 'react';
import { QUEUE_ENTRY_LABELS, type QueueEntryType } from '@tcq/shared';
import { EntryTypeIcon } from './entryTypes.js';
import { EllipsisHorizontalIcon } from './icons.js';
import { useMenuPlacement } from '../hooks/useMenuPlacement.js';
import { usePopover } from '../hooks/usePopover.js';

interface QueueEntryMenuProps {
  /** The entry's topic as plain text, for the button's and menu's labels. */
  topic: string;
  /** The entry's current type, checked, and disabled, among `types`. */
  type: QueueEntryType;
  /** Show Edit. */
  canEdit: boolean;
  /** Show Delete. */
  canDelete: boolean;
  /**
   * The types the viewer may give the entry, highest priority first. Offered
   * only when there is a choice, that is, more than one.
   */
  types: readonly QueueEntryType[];
  onEdit: () => void;
  onDelete: () => void;
  onChangeType: (type: QueueEntryType) => void;
}

const ITEM_CLASSES = `flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm transition-colors
  enabled:cursor-pointer enabled:hover:bg-stone-100 dark:enabled:hover:bg-stone-700 disabled:cursor-not-allowed
  disabled:opacity-50 focus:outline-none focus-visible:bg-stone-100 dark:focus-visible:bg-stone-700`;

export function QueueEntryMenu({
  topic,
  type,
  canEdit,
  canDelete,
  types,
  onEdit,
  onDelete,
  onChangeType,
}: QueueEntryMenuProps) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const { popoverRef, popoverElementRef, triggerProps, consumeTriggerClick } = usePopover(open, () => setOpen(false));
  useMenuPlacement(open, popoverElementRef, buttonRef, 'end');
  const label = `Actions for: ${topic}`;
  const canChangeType = types.length > 1;

  function toggleMenu() {
    // If this click is the tail of the gesture that just light-dismissed the
    // open menu, leave it closed rather than reopen it.
    if (consumeTriggerClick()) {
      setOpen(false);
      return;
    }
    setOpen(!open);
  }

  /** Close the menu, returning focus to its button, and then act. */
  function choose(action: () => void) {
    buttonRef.current?.focus();
    setOpen(false);
    action();
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggleMenu}
        {...triggerProps}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className="shrink-0 rounded p-1 text-stone-500 dark:text-stone-400 transition-colors cursor-pointer
                   hover:bg-stone-200/70 hover:text-stone-800 dark:hover:bg-stone-700 dark:hover:text-stone-100
                   focus:outline-none focus:ring-2 focus:ring-teal-500 presentation-hidden"
      >
        <EllipsisHorizontalIcon className="h-5 w-5" />
      </button>
      {open && (
        <div
          ref={popoverRef}
          popover="auto"
          role="menu"
          aria-label={label}
          className="tcq-popover fixed min-w-48 rounded border border-stone-200 dark:border-stone-700
                     bg-white dark:bg-stone-800 py-1 text-stone-700 dark:text-stone-200 shadow-lg"
        >
          {canEdit && (
            // Edit focuses the editor that replaces the row, so it doesn't
            // go through `choose`, whose focus would be lost with the row.
            <button
              type="button"
              role="menuitem"
              className={ITEM_CLASSES}
              onClick={() => {
                setOpen(false);
                onEdit();
              }}
            >
              Edit
            </button>
          )}
          {canChangeType && (
            <div role="group" aria-label="Change type">
              {canEdit && <div role="separator" className="my-1 border-t border-stone-200 dark:border-stone-700" />}
              <p
                aria-hidden="true"
                className="px-3 pt-1 pb-0.5 text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400"
              >
                Change type
              </p>
              {types.map((option) => {
                const current = option === type;
                return (
                  <button
                    key={option}
                    type="button"
                    role="menuitemradio"
                    aria-checked={current}
                    disabled={current}
                    aria-disabled={current}
                    title={current ? `The entry is already a ${QUEUE_ENTRY_LABELS[option]}` : undefined}
                    className={`${ITEM_CLASSES} ${current ? 'font-semibold' : ''}`}
                    onClick={() => choose(() => onChangeType(option))}
                  >
                    <EntryTypeIcon type={option} />
                    {QUEUE_ENTRY_LABELS[option]}
                  </button>
                );
              })}
            </div>
          )}
          {canDelete && (
            <>
              {(canEdit || canChangeType) && (
                <div role="separator" className="my-1 border-t border-stone-200 dark:border-stone-700" />
              )}
              <button
                type="button"
                role="menuitem"
                className={`${ITEM_CLASSES} text-red-700 dark:text-red-400`}
                onClick={() => {
                  setOpen(false);
                  onDelete();
                }}
              >
                Delete
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
