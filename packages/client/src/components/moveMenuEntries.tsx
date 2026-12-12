/**
 * The items that move an entry from its ⋯ menu, which the agenda's rows and
 * the queue's entries share: Move to…, which opens the Move dialog (see
 * MoveEntryDialog), and, for an entry in a group, straight to either end of
 * it. An end that the entry can't go to is disabled, saying why, so that the
 * items stay in the same places in every entry's menu.
 */

import type { GroupEnd, GroupEnds } from '../lib/moves.js';
import type { DropdownMenuEntry } from './DropdownMenu.js';
import { ArrowDownToBarIcon, ArrowUpToBarIcon } from './icons.js';

interface EntryMoveHandlers {
  onMoveTo: () => void;
  /** The ends of the entry's group, and what moves it to one. Omitted for an entry without a group. */
  toEnd?: { ends: GroupEnds; onMove: (end: GroupEnd) => void };
}

export function moveMenuEntries({ onMoveTo, toEnd }: EntryMoveHandlers): DropdownMenuEntry[] {
  const entries: DropdownMenuEntry[] = [{ label: 'Move to…', onSelect: onMoveTo }];
  if (!toEnd) return entries;
  const { ends, onMove } = toEnd;
  for (const end of ['top', 'bottom'] as const) {
    const iconClasses = 'h-3.5 w-auto';
    const blocked = ends.blocked[end];
    entries.push({
      label: `To the ${end} of ${ends.group}`,
      // As high as the label's text, and nearer to it than a wider icon would be.
      icon: (
        <span aria-hidden="true" className="-mr-0.5 shrink-0">
          {end === 'top' ? (
            <ArrowUpToBarIcon className={iconClasses} />
          ) : (
            <ArrowDownToBarIcon className={iconClasses} />
          )}
        </span>
      ),
      onSelect: () => onMove(end),
      disabled: blocked !== null,
      title: blocked ?? undefined,
    });
  }
  return entries;
}
