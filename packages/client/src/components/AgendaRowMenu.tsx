/**
 * The ⋯ menu of an agenda row, for item and session rows alike: the actions
 * chairs can take on the row, among them adding an item or session just
 * below it, and moving it.
 */

import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { DropdownMenu, type DropdownMenuEntry } from './DropdownMenu.js';
import { EllipsisHorizontalIcon } from './icons.js';
import { moveMenuEntries } from './moveMenuEntries.js';
import type { GroupEnd, GroupEnds } from '../lib/moves.js';
import { AGENDA_FULL } from '../lib/unavailable.js';

/** What a form for a new entry adds. */
export type NewEntryKind = 'item' | 'session';

/** Opens the form for a new entry just after the entry with `afterId`, or first when it is null. */
export type InsertHandler = (kind: NewEntryKind, afterId: string | null) => void;

/** Classes for the ⋯ button of a row's menu, which shows while the row is hovered or focused. */
export const ROW_ACTIONS_TRIGGER_CLASSES =
  'tcq-row-actions shrink-0 inline-flex items-center justify-center w-7 h-7 rounded-control ' +
  'text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700 cursor-pointer transition-opacity';

interface RowMenuProps {
  /** The trigger's accessible name. */
  label: string;
  entryId: string;
  agendaFull: boolean;
  onEdit: () => void;
  /**
   * Whether an item has a queue saved with it, what opens the editor to add or
   * change one, and why that can't be done, if it can't. Omitted for a session,
   * which never has one.
   */
  savedQueue?: { exists: boolean; onEdit: (id: string) => void; unavailable: string | undefined };
  onInsert: InsertHandler;
  onMove: (id: string) => void;
  /** The ends of an item's group, and what moves it to one. Omitted for a session (see `agendaGroups`). */
  toEnd?: { ends: GroupEnds; onMove: (end: GroupEnd) => void };
  /** Omitted where the entry can't be deleted. */
  onDelete?: () => void;
  /** Whether `onDelete` asks for confirmation first, which the action's label says with an ellipsis. */
  confirmsDelete: boolean;
}

/** The ⋯ menu of an agenda row: the actions chairs can take on it. */
export function RowMenu({
  label,
  entryId,
  agendaFull,
  onEdit,
  savedQueue,
  onInsert,
  onMove,
  toEnd,
  onDelete,
  confirmsDelete,
}: RowMenuProps) {
  // Everything here changes the agenda, so without a connection, none of it can be used.
  const disconnected = useDisconnectedReason();
  const unavailable = agendaFull ? AGENDA_FULL : undefined;
  const items: DropdownMenuEntry[] = [
    { label: 'Edit', onSelect: onEdit },
    ...(savedQueue
      ? [
          {
            label: savedQueue.exists ? 'Edit saved queue…' : 'Add saved queue…',
            onSelect: () => savedQueue.onEdit(entryId),
            unavailable: savedQueue.unavailable,
          },
        ]
      : []),
    { label: 'Add item below', onSelect: () => onInsert('item', entryId), unavailable },
    { label: 'Add session below', onSelect: () => onInsert('session', entryId), unavailable },
    ...moveMenuEntries({ onMoveTo: () => onMove(entryId), toEnd }),
  ];
  if (onDelete) {
    items.push('separator', { label: confirmsDelete ? 'Delete…' : 'Delete', variant: 'danger', onSelect: onDelete });
  }
  return (
    <DropdownMenu label={label} items={items} unavailable={disconnected} triggerClassName={ROW_ACTIONS_TRIGGER_CLASSES}>
      <EllipsisHorizontalIcon />
    </DropdownMenu>
  );
}
