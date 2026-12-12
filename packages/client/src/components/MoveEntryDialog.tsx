/**
 * The "Move to…" dialog of an agenda row's or queue entry's menu: picks a new
 * position for it from a list of every place it could go, as an alternative to
 * dragging it that works without a pointer, by touch, and over any distance.
 */

import { useId, useMemo, useState, type FormEvent } from 'react';
import { dialogAutoFocus } from '../hooks/useNativeDialog.js';
import type { EntryMoves, MovePlace } from '../lib/moves.js';
import { survivingPredecessor } from '../lib/survivingPredecessor.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { Dialog } from './Dialog.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';

interface MoveEntryDialogProps {
  /** The id of the entry being moved. The dialog is open while it is set and the entry can be moved. */
  entryId: string | null;
  /**
   * How the entry with an id can be moved, or null if it can't be, as once it
   * has gone. It must stay the same function until that changes, since the
   * dialog adjusts the place chosen each time it is given new moves.
   */
  movesOf: (id: string) => EntryMoves | null;
  /** Why Move can't be pressed for the moment, if it can't. */
  holdReason?: string;
  /** Called with the id of the place chosen. */
  onMove: (placeId: string) => void;
  onClose: () => void;
}

export function MoveEntryDialog({ entryId, movesOf, holdReason, onMove, onClose }: MoveEntryDialogProps) {
  const noteId = useId();
  const moves = useMemo(() => (entryId === null ? null : movesOf(entryId)), [entryId, movesOf]);

  // What the dialog last showed while it was open, which it goes on showing
  // through its closing animation, and the entry it is open for, null once it
  // closes. The place chosen starts where the entry is now. If that place
  // goes, because someone else removed the entry before it, the same place in
  // the list is now the nearest one before it that remains. All adjusted while
  // rendering.
  const [shown, setShown] = useState<{ entryId: string | null; moves: EntryMoves | null }>({
    entryId: null,
    moves: null,
  });
  const [placeId, setPlaceId] = useState('');
  if (entryId !== shown.entryId || (moves && moves !== shown.moves)) {
    setShown({ entryId, moves: moves ?? shown.moves });
    if (moves) {
      const { places, current } = moves;
      if (entryId !== shown.entryId) setPlaceId(current);
      else if (!places.some((place) => place.id === placeId)) {
        setPlaceId(survivingPredecessor(shown.moves?.places ?? [], places, placeId) ?? places[0].id);
      }
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (holdReason) return;
    onMove(placeId);
    onClose();
  }

  const title = shown.moves ? `Move ${plainDisplayText(shown.moves.name)}` : 'Move';
  const places = shown.moves?.places ?? [];
  const note = places.find((place) => place.id === placeId)?.note;

  return (
    <Dialog open={moves !== null} onClose={onClose} label={title} size="lg">
      <form onSubmit={handleSubmit}>
        <h2 className="text-lg font-semibold text-stone-800 dark:text-stone-200 mb-4 truncate">{title}</h2>
        <label className="block text-sm font-medium text-stone-700 dark:text-stone-300 mb-1" htmlFor="move-position">
          Position
        </label>
        <select
          id="move-position"
          ref={dialogAutoFocus}
          value={placeId}
          onChange={(e) => setPlaceId(e.target.value)}
          aria-describedby={note && noteId}
          className="w-full border border-field rounded px-2 py-1.5 text-sm
                     bg-white dark:bg-stone-800 dark:text-stone-100"
        >
          <PlaceOptions places={places} />
        </select>
        {/* Kept, empty, while the place chosen has no note but another has, so
            that the buttons stay where they are as the choice changes. */}
        {places.some((place) => place.note) && (
          <p
            id={noteId}
            aria-live="polite"
            className={`mt-2 min-h-5 text-[0.8125rem]/5 font-semibold ${note?.className ?? ''}`}
          >
            {note?.text}
          </p>
        )}
        <div className="flex justify-end gap-3 mt-5">
          <button type="button" onClick={onClose} className={textButton}>
            Cancel
          </button>
          {/* Not `disabled` while held, which would lose a keyboard user's
              place in the dialog. */}
          <button
            type="submit"
            aria-disabled={holdReason !== undefined}
            title={holdReason}
            className={`${primaryButton} px-4 py-1.5 aria-disabled:cursor-not-allowed aria-disabled:opacity-50
                        aria-disabled:hover:bg-teal-700`}
          >
            Move
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** The options for `places`, each run of them under one heading in a group with that label. */
function PlaceOptions({ places }: { places: readonly MovePlace[] }) {
  const runs: { group: string | undefined; places: MovePlace[] }[] = [];
  for (const place of places) {
    const run = runs.at(-1);
    if (run && run.group === place.group) run.places.push(place);
    else runs.push({ group: place.group, places: [place] });
  }
  return runs.map((run, i) => {
    const options = run.places.map((place) => (
      <option key={place.id} value={place.id}>
        {place.label}
      </option>
    ));
    return run.group === undefined ? (
      options
    ) : (
      <optgroup key={i} label={run.group}>
        {options}
      </optgroup>
    );
  });
}
