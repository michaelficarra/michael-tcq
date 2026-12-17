/**
 * The "Move to…" dialog of an agenda row's or queue entry's menu: picks a new
 * position for it from a list of every place it could go, as an alternative to
 * dragging it that works without a pointer, by touch, and over any distance.
 * An agenda item that can be brought forward to come next has that to choose
 * first, as "Next", with the list below as "Somewhere else".
 */

import { useId, useMemo, useState, type FormEvent } from 'react';
import { isolate } from '@tcq/shared';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { dialogAutoFocus } from '../hooks/useNativeDialog.js';
import type { EntryMoves, MovePlace } from '../lib/moves.js';
import { survivingPredecessor } from '../lib/survivingPredecessor.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ActionButton } from './ui/ActionButton.js';
import { Dialog } from './ui/Dialog.js';
import { DialogHeader } from './ui/DialogHeader.js';
import { Field } from './ui/Field.js';
import { selectSize, textField } from './ui/inputStyles.js';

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
  /** Called with the id of the place chosen, and whether it was chosen as "Next". */
  onMove: (placeId: string, asNext: boolean) => void;
  onClose: () => void;
}

/**
 * A ref for what the dialog opens on: the list, or the title if there are radio
 * buttons above it. Either also takes the focus as the radio buttons come or go
 * while the dialog is open, since that replaces the list, which may have had it,
 * as may they. It stays on **Cancel** or **Move**.
 */
function focusUnlessOnButton(el: HTMLElement | null) {
  const focused = document.activeElement;
  if (focused?.matches('button') && el?.closest('dialog[open]')?.contains(focused)) return;
  dialogAutoFocus(el);
}

export function MoveEntryDialog({ entryId, movesOf, holdReason, onMove, onClose }: MoveEntryDialogProps) {
  const noteId = useId();
  const radioName = useId();
  const disconnected = useDisconnectedReason();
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
  // Whether "Next" is chosen rather than a place from the list. It is kept as
  // that, not as the place it stands for, which is another once the meeting
  // moves on. If the item then can't be brought forward any more, the choice
  // goes back to the list.
  const [asNext, setAsNext] = useState(false);
  if (entryId !== shown.entryId || (moves && moves !== shown.moves)) {
    setShown({ entryId, moves: moves ?? shown.moves });
    if (moves) {
      const { places, current, next } = moves;
      if (!next) setAsNext(false);
      else if (entryId !== shown.entryId) setAsNext(true);
      if (entryId !== shown.entryId) setPlaceId(current);
      else if (!places.some((place) => place.id === placeId)) {
        setPlaceId(survivingPredecessor(shown.moves?.places ?? [], places, placeId) ?? places[0].id);
      }
    }
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (asNext && next) onMove(next.placeId, true);
    else onMove(placeId, false);
    onClose();
  }

  const name = shown.moves && plainDisplayText(shown.moves.name);
  const title = name === null ? 'Move' : `Move “${isolate(name)}”`;
  const places = shown.moves?.places ?? [];
  const next = shown.moves?.next;
  const note = places.find((place) => place.id === placeId)?.note;

  // Focused as the dialog opens, unless there are radio buttons, as those are a
  // choice already made: it then opens on its title.
  const list = (labelled?: { id: string }) => (
    <select
      id={labelled?.id}
      ref={next ? undefined : focusUnlessOnButton}
      value={placeId}
      onChange={(e) => {
        setPlaceId(e.target.value);
        setAsNext(false);
      }}
      // Only without radio buttons is there room for a label above it.
      aria-label={labelled ? undefined : 'Position'}
      aria-describedby={note && noteId}
      className={`${textField} ${selectSize} w-full`}
    >
      <PlaceOptions places={places} />
    </select>
  );

  return (
    <Dialog open={moves !== null} onClose={onClose} label={title} size="lg">
      <form onSubmit={handleSubmit}>
        <DialogHeader
          label={title}
          // Only the name gives way, so that it is cut short at its own end, whichever side its script puts that on.
          title={
            name === null ? (
              title
            ) : (
              <span className="flex whitespace-pre">
                Move “<bdi className="truncate">{name}</bdi>”
              </span>
            )
          }
          focusTitle={next !== undefined}
          titleRef={focusUnlessOnButton}
        />
        {next ? (
          <fieldset
            className="min-w-0 divide-y divide-stone-200 rounded-control border border-stone-200 text-sm
                       dark:divide-stone-700 dark:border-stone-700"
          >
            <legend className="sr-only">Where to</legend>
            <label className="flex cursor-pointer items-baseline gap-2.5 px-3 py-2.5">
              <input
                type="radio"
                name={radioName}
                checked={asNext}
                onChange={() => setAsNext(true)}
                className="shrink-0 translate-y-0.5"
              />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold text-title">Next</span>{' '}
                <span className="block wrap-break-word text-body">{next.label}</span>
              </span>
            </label>
            <div>
              <label className="flex cursor-pointer items-baseline gap-2.5 px-3 pt-2.5 pb-1.5">
                <input
                  type="radio"
                  name={radioName}
                  checked={!asNext}
                  onChange={() => setAsNext(false)}
                  className="shrink-0 translate-y-0.5"
                />
                <span className="font-semibold text-title">Somewhere else</span>
              </label>
              {/* In line with the text beside the buttons. */}
              <div className="pr-3 pb-3 pl-8.5">{list()}</div>
            </div>
          </fieldset>
        ) : (
          <Field label="Position" className="">
            {list}
          </Field>
        )}
        {/* Kept, empty, while the place chosen has no note but another has, so
            that the buttons stay where they are as the choice changes. */}
        {places.some((place) => place.note) && (
          <p
            id={noteId}
            aria-live="polite"
            className={`mt-2 min-h-5 text-caption font-semibold ${note?.className ?? ''}`}
          >
            {note?.text}
          </p>
        )}
        <div className="flex justify-end gap-3 mt-4">
          <ActionButton onClick={onClose} look="text">
            Cancel
          </ActionButton>
          <ActionButton type="submit" unavailable={disconnected ?? holdReason} look="primary">
            Move
          </ActionButton>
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
