/**
 * The "Move to…" dialog of an agenda row's menu: picks a new position for
 * an item or session from a list of every place it could go, as an
 * alternative to dragging it that works without a pointer.
 */

import { useState, type FormEvent } from 'react';
import type { AgendaEntry } from '@tcq/shared';
import { isSession } from '@tcq/shared';
import { useNativeDialog, dialogAutoFocus } from '../hooks/useNativeDialog.js';
import { survivingPredecessor } from '../lib/survivingPredecessor.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';

/** The longest name an option shows before truncating it. */
const MAX_OPTION_NAME_LENGTH = 80;

/** Value of the "At the start" option; every other option's value is an entry id. */
const AT_START = '';

interface MoveEntryDialogProps {
  /** The id of the entry being moved; the dialog is open while it is set. */
  entryId: string | null;
  agenda: AgendaEntry[];
  /** Each agenda item's 1-based number, as the list shows it. */
  itemNumbers: Map<string, number>;
  /** Called with where the entry goes: after the entry with this id, or first when null. */
  onMove: (afterId: string | null) => void;
  onClose: () => void;
}

/** `name` as plain text, shortened to fit in an option. */
function optionName(name: string): string {
  const plain = plainDisplayText(name);
  return plain.length > MAX_OPTION_NAME_LENGTH ? `${plain.slice(0, MAX_OPTION_NAME_LENGTH - 1)}…` : plain;
}

export function MoveEntryDialog({ entryId, agenda, itemNumbers, onMove, onClose }: MoveEntryDialogProps) {
  const { dialogRef, renderContents } = useNativeDialog(entryId !== null, onClose);

  // The entry last opened for, kept through the closing animation after
  // `entryId` clears, and the position chosen for it, which starts where
  // the entry is now. Both are set while rendering each time the dialog
  // opens.
  const [prevEntryId, setPrevEntryId] = useState<string | null>(null);
  const [shownId, setShownId] = useState<string | null>(null);
  const [afterId, setAfterId] = useState(AT_START);
  if (entryId !== prevEntryId) {
    setPrevEntryId(entryId);
    if (entryId !== null) {
      setShownId(entryId);
      const index = agenda.findIndex((e) => e.id === entryId);
      setAfterId(index > 0 ? agenda[index - 1].id : AT_START);
    }
  }

  const entry = agenda.find((e) => e.id === shownId);
  const others = agenda.filter((e) => e.id !== shownId);

  // When another chair deletes the entry chosen to move after, the same place
  // in the agenda is now after whichever entry came before it. The entry being
  // moved is passed over, as it can't go after itself. Adjusted while
  // rendering, against the agenda last seen.
  const [seenAgenda, setSeenAgenda] = useState(agenda);
  if (agenda !== seenAgenda) {
    setSeenAgenda(agenda);
    if (afterId !== AT_START && !others.some((e) => e.id === afterId)) {
      setAfterId(survivingPredecessor(seenAgenda, others, afterId) ?? AT_START);
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onMove(afterId === AT_START ? null : afterId);
    onClose();
  }

  const title = entry ? `Move ${plainDisplayText(entry.name)}` : 'Move';

  return (
    <dialog
      ref={dialogRef}
      aria-label={title}
      className="tcq-dialog w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-stone-200 dark:border-stone-700
                 bg-white dark:bg-stone-900 p-6 text-left shadow-lg dark:shadow-stone-950/50"
    >
      {renderContents && entry && (
        <form onSubmit={handleSubmit}>
          <h2 className="text-lg font-semibold text-stone-800 dark:text-stone-200 mb-4 truncate">{title}</h2>
          <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1" htmlFor="move-position">
            Position
          </label>
          <select
            id="move-position"
            ref={dialogAutoFocus}
            value={afterId}
            onChange={(e) => setAfterId(e.target.value)}
            className="w-full border border-field rounded px-2 py-1.5 text-sm
                       bg-white dark:bg-stone-800 dark:text-stone-100"
          >
            <option value={AT_START}>At the start</option>
            {others.map((e) => (
              <option key={e.id} value={e.id}>
                {isSession(e)
                  ? `After session ${optionName(e.name)}`
                  : `After ${itemNumbers.get(e.id)}. ${optionName(e.name)}`}
              </option>
            ))}
          </select>
          <div className="flex justify-end gap-3 mt-5">
            <button
              type="button"
              onClick={onClose}
              className="text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="bg-teal-700 hover:bg-teal-800 text-white px-4 py-1.5 rounded text-sm font-medium cursor-pointer"
            >
              Move
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
