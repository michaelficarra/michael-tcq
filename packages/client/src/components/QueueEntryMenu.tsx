/**
 * A queue entry's actions, behind a ⋯ button at the end of its row: Edit, the
 * ways to move it, the types a chair may change it to (its own type among them, checked and
 * greyed out, so the list reads the same for every entry), and Delete. One
 * menu instead of a row of text buttons keeps a long queue quiet, and lists
 * the type change as an explicit choice of named types rather than a click
 * on the type label that cycles through them.
 *
 * A menu button like the app's others (see `useMenuButton`).
 */

import { QUEUE_ENTRY_LABELS, type QueueEntryType } from '@tcq/shared';
import { DropdownMenuItems, type DropdownMenuEntry } from './ui/DropdownMenu.js';
import { EntryTypeIcon } from './entryTypes.js';
import { EllipsisHorizontalIcon } from './icons.js';
import { MenuItem, MenuPanel, MenuSeparator } from './ui/Menu.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useMenuButton } from '../hooks/useMenuButton.js';
import { subheading } from './ui/headingStyles.js';
import { ActionButton } from './ui/ActionButton.js';

interface QueueEntryMenuProps {
  /** The entry's topic as plain text, for the button's and menu's labels. */
  topic: string;
  /** The entry's current type, checked, and greyed out, among `types`. */
  type: QueueEntryType;
  /** Show Edit. */
  canEdit: boolean;
  /** Show Delete…. */
  canDelete: boolean;
  /**
   * Gives the items that move the entry (see `moveMenuEntries`), or omitted
   * when it has nowhere to go. Called only while the menu is open, as working
   * out where an entry may go walks the queue.
   */
  moveEntries?: () => DropdownMenuEntry[];
  /**
   * The types the viewer may give the entry, highest priority first. Offered
   * only when there is a choice, that is, more than one.
   */
  types: readonly QueueEntryType[];
  onEdit: () => void;
  /** Ask whether to delete the entry. */
  onDelete: () => void;
  onChangeType: (type: QueueEntryType) => void;
}

export function QueueEntryMenu({
  topic,
  type,
  canEdit,
  canDelete,
  moveEntries,
  types,
  onEdit,
  onDelete,
  onChangeType,
}: QueueEntryMenuProps) {
  // Everything here changes the entry, so without a connection, none of it can be used.
  const disconnected = useDisconnectedReason();
  const { open, close, buttonProps, menuProps } = useMenuButton('end');
  const label = `Actions for: ${topic}`;
  const canChangeType = types.length > 1;

  return (
    <>
      <ActionButton
        look="custom"
        {...buttonProps}
        aria-label={label}
        className="shrink-0 rounded-control p-1 text-stone-500 dark:text-stone-400 transition-colors cursor-pointer
                   hover:bg-stone-200/70 hover:text-title dark:hover:bg-stone-700"
      >
        <EllipsisHorizontalIcon className="h-5 w-5" />
      </ActionButton>
      {open && (
        <MenuPanel menuProps={menuProps} label={label} className="min-w-48">
          {canEdit && (
            // Edit focuses the editor that replaces the row, and the button
            // with it.
            <MenuItem
              unavailable={disconnected}
              onClick={() => {
                close({ returnFocus: false });
                onEdit();
              }}
            >
              Edit
            </MenuItem>
          )}
          {moveEntries && <DropdownMenuItems items={moveEntries()} unavailable={disconnected} close={close} />}
          {canChangeType && (
            <div role="group" aria-label="Change type">
              {(canEdit || moveEntries) && <MenuSeparator />}
              <p aria-hidden="true" className={`px-3 pt-1 pb-0.5 ${subheading}`}>
                Change type
              </p>
              {types.map((option) => {
                const current = option === type;
                return (
                  <MenuItem
                    key={option}
                    role="menuitemradio"
                    aria-checked={current}
                    unavailable={
                      disconnected ?? (current ? `The entry is already a ${QUEUE_ENTRY_LABELS[option]}` : undefined)
                    }
                    className={current ? 'font-semibold' : ''}
                    onClick={() => {
                      close();
                      onChangeType(option);
                    }}
                  >
                    <EntryTypeIcon type={option} />
                    {QUEUE_ENTRY_LABELS[option]}
                  </MenuItem>
                );
              })}
            </div>
          )}
          {canDelete && (
            <>
              {(canEdit || moveEntries || canChangeType) && <MenuSeparator />}
              <MenuItem
                tone="danger"
                unavailable={disconnected}
                onClick={() => {
                  close();
                  onDelete();
                }}
              >
                Delete…
              </MenuItem>
            </>
          )}
        </MenuPanel>
      )}
    </>
  );
}
