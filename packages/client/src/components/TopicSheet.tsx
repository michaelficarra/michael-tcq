/**
 * On phones, a sheet along the bottom of the screen for writing a queue
 * entry's topic, above the keyboard (see `useKeyboardInset`). An entry's row is
 * too narrow there for the field and its buttons, so the row and the now card
 * hand their editors to the sheet (see `TopicSheetContext`), and go on showing
 * the entry as everyone else sees it.
 *
 * The sheet names the type of the entry. Beside that, it reminds the author of
 * a new entry that they have their place already, so needn't hurry, or says
 * whose entry is being edited.
 *
 * The reason for a point of order is written in it too, over whichever tab is
 * open.
 *
 * The meeting has 1 sheet, not 1 for each entry, so that it stays as it is
 * when the entry being written is called: in a sheet of its own, the now
 * card's editor would slide up in place of the row's, and over anything that
 * had opened on top of it, such as a poll. It shows 1 editor at a time, and
 * keeps to the same entry until that is finished, or its tab is hidden.
 *
 * It is a modal dialog, so it can be dismissed as any other can, and by a swipe
 * down. All of those do what Cancel does.
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { userKey } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useTabDraft, useTabHidden } from '../contexts/TabDraftsContext.js';
import {
  TopicSheetContext,
  useTopicSheet,
  type HandToSheet,
  type SheetedEditor,
} from '../contexts/TopicSheetContext.js';
import { DEBOUNCE_MS } from '../hooks/useActionPause.js';
import { useKeyboardInset } from '../hooks/useKeyboardInset.js';
import { useSheetSwipe } from '../hooks/useSheetSwipe.js';
import { ADDABLE_LABELS } from '../lib/addable.js';
import { calledHint } from '../lib/calledHint.js';
import { nameIn } from '../lib/userNames.js';
import { Dialog } from './Dialog.js';
import { FlagIcon } from './icons.js';
import { SheetHandle } from './SheetHandle.js';
import { TopicEditor } from './TopicEditor.js';

interface TopicSheetProviderProps {
  /** Whether to use the sheet, as on phones, rather than have each editor drawn in place. */
  enabled: boolean;
  children: ReactNode;
}

/** Gives the meeting's tabs, `children`, the sheet to hand their editors to. */
export function TopicSheetProvider({ enabled, children }: TopicSheetProviderProps) {
  const [editors, setEditors] = useState<readonly SheetedEditor[]>([]);
  const handToSheet = useCallback<HandToSheet>((editor) => {
    setEditors((others) => [...others, editor]);
    return () => setEditors((all) => all.filter((other) => other !== editor));
  }, []);

  return (
    <TopicSheetContext value={enabled ? handToSheet : null}>
      {children}
      {enabled && <TopicSheet editors={editors} />}
    </TopicSheetContext>
  );
}

interface SheetedTopicEditorProps extends Omit<SheetedEditor, 'opening' | 'hidden'> {
  /** The entry's row, or the now card's account of it. A point of order is always in sight, so gives none. */
  placeRef?: RefObject<HTMLElement | null>;
}

/**
 * Stands for an open editor in the row or card that it belongs to, and hands it
 * to the sheet for as long as it is mounted. Draws nothing itself. Outside the
 * tabs, as a point of order's is, it counts as on show.
 */
export function SheetedTopicEditor({ placeRef, entry, called, onSaved, onCancel }: SheetedTopicEditorProps) {
  const handToSheet = useTopicSheet();
  const opening = useId();
  const hidden = useTabHidden();
  // The sheet closes while the tab is hidden, and its editor with it, but what
  // was typed is kept.
  useTabDraft(true);

  // In a layout effect, the sheet is drawn in the same task as the row or the
  // card, so that no key can be pressed between one editor and the next.
  useLayoutEffect(
    () => handToSheet?.({ opening, entry, called, hidden, onSaved, onCancel }),
    [handToSheet, opening, entry, called, hidden, onSaved, onCancel],
  );

  // To be in sight once the sheet closes. An editor drawn in place is brought
  // into view as its field takes the focus. Not in a layout effect, which runs
  // before the ref of an element around this one is set.
  useEffect(() => {
    placeRef?.current?.scrollIntoView({ block: 'nearest' });
  }, [placeRef]);

  return null;
}

/** The sheet, open while any of `editors` is. Always render it, as its closing animation needs an element to play on. */
function TopicSheet({ editors }: { editors: readonly SheetedEditor[] }) {
  // The editor in the sheet, which it goes on showing as it animates closed.
  // One on a hidden tab gives way to one on show, and otherwise stays, so that
  // a save it is waiting on can finish. Adjusted while rendering.
  const [shown, setShown] = useState<SheetedEditor | null>(null);
  const choose = (from: readonly SheetedEditor[]) => from.find(({ entry }) => entry.id === shown?.entry.id) ?? from[0];
  const current = choose(editors.filter(({ hidden }) => !hidden)) ?? choose(editors);
  if (current && current !== shown) setShown(current);
  const open = current !== undefined && !current.hidden;

  // Whether the sheet has been open on this entry for long enough that a press
  // is meant for it. An entry is added by a button along the foot of the page,
  // which some will double-click, and the second click could land on a button
  // that has just arrived there, or outside a sheet that is still sliding up.
  // Once something has been typed, there is no doubt.
  const [settled, setSettled] = useState(false);
  const settle = () => setSettled(true);
  const openOn = open ? current.entry.id : null;
  const [wasOpenOn, setWasOpenOn] = useState(openOn);
  if (wasOpenOn !== openOn) {
    setWasOpenOn(openOn);
    setSettled(false);
  }
  useEffect(() => {
    if (openOn === null) return;
    const timer = setTimeout(() => setSettled(true), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [openOn]);

  // The dialog also reports closing when it is the sheet that closed it.
  const cancel = () => {
    if (open) current.onCancel();
  };

  return (
    <Dialog
      // An element for each entry, so that when one is dismissed while another
      // waits, the other's opens, rather than the one the browser has closed
      // being thought still open.
      key={shown?.entry.id}
      open={open}
      onClose={cancel}
      label={shown ? ADDABLE_LABELS[shown.entry.type] : ''}
      size="sm"
      padding=""
      lightDismiss={settled}
      className="tcq-sheet flex-col open:flex"
    >
      {shown && (
        <SheetContents
          editor={shown}
          finished={current === undefined}
          settled={settled}
          onTyped={settle}
          onCancel={cancel}
        />
      )}
    </Dialog>
  );
}

interface SheetContentsProps {
  editor: SheetedEditor;
  /** Whether the editor has closed, and is only shown as the sheet animates away. */
  finished: boolean;
  /** Whether its buttons can be tapped yet (see `TopicSheet`). */
  settled: boolean;
  onTyped: () => void;
  onCancel: () => void;
}

function SheetContents({ editor, finished, settled, onTyped, onCancel }: SheetContentsProps) {
  const { meeting, user } = useMeetingState();
  const noteId = useId();
  const swipe = useSheetSwipe({ direction: 'down', onSwipe: onCancel, follow: (header) => header.closest('dialog') });
  useKeyboardInset();

  const { entry, called } = editor;
  const { type } = entry;
  const isOwn = user !== null && entry.userId === userKey(user);
  // Someone who has been called is told so beneath the field, where the now
  // card tells them on wider screens, in place of the note beside the title.
  const hint = called && isOwn && type !== 'point-of-order' ? calledHint(type) : null;
  let note;
  if (type === 'point-of-order') {
    note = entry.pending ? 'The meeting can see that you’ve raised one.' : 'Editing your point of order';
  } else if (isOwn) {
    note = entry.pending ? 'You’re already in the queue' : 'Editing your entry';
  } else {
    note = `Editing ${nameIn(meeting?.users ?? {}, entry.userId)}’s entry`;
  }
  const noteClasses = 'text-sm text-stone-600 dark:text-stone-300';

  const swallowUntilSettled = (e: MouseEvent) => {
    // A click made with the keyboard, as Enter in the field makes on Save, has
    // a `detail` of 0, and can't be the second of a double tap.
    if (settled || e.detail === 0) return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div onChange={onTyped} onClickCapture={swallowUntilSettled} className="flex min-h-0 flex-col">
      <div {...swipe} className="shrink-0 touch-none px-4 pt-2 pb-3 select-none">
        <SheetHandle className="mb-3" />
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          {type === 'point-of-order' ? (
            <h2 className="flex items-center gap-2 text-lg font-semibold text-red-700 dark:text-red-400">
              <FlagIcon className="h-4 w-4" />
              {ADDABLE_LABELS[type]}
            </h2>
          ) : (
            <h2 className="text-lg font-semibold text-stone-800 dark:text-stone-200">{ADDABLE_LABELS[type]}</h2>
          )}
          {!hint && (
            <p id={noteId} className={`min-w-0 wrap-anywhere ${noteClasses}`}>
              {note}
            </p>
          )}
        </div>
      </div>
      <TopicEditor
        key={editor.opening}
        entry={entry}
        place="sheet"
        open={!finished}
        describedBy={noteId}
        onSaved={editor.onSaved}
        onCancel={onCancel}
      >
        {hint && (
          <p id={noteId} className={`shrink-0 ${noteClasses}`}>
            {hint}
          </p>
        )}
      </TopicEditor>
    </div>
  );
}
