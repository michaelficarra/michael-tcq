/**
 * On phones, a sheet along the bottom of the screen for writing in, above the
 * keyboard (see `useKeyboardInset`): a queue entry's topic, the reason for a
 * point of order, an agenda item or session, the prologue or epilogue, or an
 * item's conclusion. Where each of those goes is too narrow there for its fields
 * and full-size buttons, and may be behind the keyboard, or the rows along the
 * foot of the page. So whatever the form belongs to hands it to the sheet (see
 * `FormSheetContext`), and goes on showing what everyone else sees.
 *
 * The meeting has 1 sheet, not 1 for each form, so that it stays as it is when
 * the queue entry being written is called: in a sheet of its own, the now
 * card's editor would slide up in place of the row's, and over anything that
 * had opened on top of it, such as a poll. It shows 1 form at a time, and keeps
 * to that until it is finished, or its tab is hidden. It doesn't open over a
 * dialog that was there first, which its user may be typing in, but once that
 * has closed, unless the form was opened from the dialog: the conclusion of an
 * item that a chair is ending is written over the dialog that ends it.
 *
 * It is a modal dialog, so it can be dismissed as any other can, and by a swipe
 * down. All of those do what Cancel does, except while the form holds a text
 * that only Cancel may discard (see `SheetedForm.keepsText`).
 */

import { Fragment, useCallback, useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { FormSheetContext, type HandToSheet, type SheetedForm } from '../contexts/FormSheetContext.js';
import { DEBOUNCE_MS } from '../hooks/useActionPause.js';
import { useKeyboardInset } from '../hooks/useKeyboardInset.js';
import { useDialogOpen } from '../hooks/useNativeDialog.js';
import { useSheetSwipe } from '../hooks/useSheetSwipe.js';
import { Dialog } from './Dialog.js';
import { FlagIcon } from './icons.js';
import { SheetHandle } from './SheetHandle.js';

interface FormSheetProviderProps {
  /** Whether to use the sheet, as on phones, rather than have each form drawn in place. */
  enabled: boolean;
  children: ReactNode;
}

/** Gives the meeting's tabs, `children`, the sheet to hand their forms to. */
export function FormSheetProvider({ enabled, children }: FormSheetProviderProps) {
  const [forms, setForms] = useState<readonly SheetedForm[]>([]);
  const handToSheet = useCallback<HandToSheet>((form) => {
    setForms((others) => [...others, form]);
    return () => setForms((all) => all.filter((other) => other !== form));
  }, []);

  return (
    <FormSheetContext value={enabled ? handToSheet : null}>
      {children}
      {enabled && <FormSheet forms={forms} />}
    </FormSheetContext>
  );
}

interface SheetNoteProps {
  id: string;
  /** On a line of its own below the sheet's title, rather than beside it if there is room. */
  below?: boolean;
  children: ReactNode;
}

/** What the sheet says about its form, beside or below the title. */
export function SheetNote({ id, below = false, children }: SheetNoteProps) {
  return (
    <p
      id={id}
      className={`min-w-0 text-sm wrap-anywhere text-stone-600 dark:text-stone-300 ${below ? 'basis-full' : ''}`}
    >
      {children}
    </p>
  );
}

/** The sheet, open while any of `forms` is. Always render it, as its closing animation needs an element to play on. */
function FormSheet({ forms }: { forms: readonly SheetedForm[] }) {
  // The form in the sheet, which it goes on showing as it animates closed. One
  // on a hidden tab gives way to one on show, and otherwise stays, so that a
  // save it is waiting on can finish. Adjusted while rendering.
  const [shown, setShown] = useState<SheetedForm | null>(null);
  const isShown = ({ id }: SheetedForm) => id === shown?.id;
  // The form that the sheet was open on when last rendered.
  const [wasOpenOn, setWasOpenOn] = useState<string | null>(null);
  const dialogOpen = useDialogOpen();
  // One that waits for a dialog to close doesn't hold up one opened from there.
  const ready = forms.filter(
    ({ id, hidden, overDialog }) => !hidden && (overDialog || id === wasOpenOn || !dialogOpen),
  );
  const current = ready.find(isShown) ?? ready.find(({ hadFocus }) => hadFocus) ?? ready[0] ?? forms.find(isShown);
  if (current && current !== shown) setShown(current);
  const open = current !== undefined && ready.includes(current);
  const keepsText = open && current.keepsText === true;

  // Tells each opening of a form from the one before. It stays the same as one
  // takes over from another for the same thing without a gap, so that the field
  // does too. A new field in place of the one being typed in would cut short a
  // word that an on-screen keyboard was composing, and couldn't have the focus
  // back from a dialog that had opened over the sheet.
  const [opening, setOpening] = useState({ count: 0, inUse: false });
  if (current && (!opening.inUse || current.id !== shown?.id)) {
    setOpening({ count: opening.count + 1, inUse: true });
  } else if (!current && opening.inUse) {
    setOpening({ ...opening, inUse: false });
  }

  // Whether the sheet has been open on this form for long enough that a press
  // is meant for it. A queue entry is added by a button along the foot of the
  // page, which some will double-click, and the second click could land on a
  // button that has just arrived there, or outside a sheet that is still
  // sliding up. Once something has been typed, there is no doubt.
  const [settled, setSettled] = useState(false);
  const settle = () => setSettled(true);
  const openOn = open ? current.id : null;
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
      // An element for each form, so that when one is dismissed while another
      // waits, the other's opens, rather than the one the browser has closed
      // being thought still open.
      key={shown?.id}
      open={open}
      onClose={cancel}
      label={shown?.title ?? ''}
      describedBy={shown?.describedBy}
      size="sm"
      padding=""
      givesWay
      closedBy={keepsText ? 'none' : settled ? 'any' : 'closerequest'}
      className="tcq-sheet flex-col open:flex"
    >
      {shown && (
        <SheetContents
          form={shown}
          opening={opening.count}
          finished={current === undefined}
          takesPresses={open && settled}
          takesKeys={open}
          onTyped={settle}
          onSwipe={keepsText ? () => {} : cancel}
        />
      )}
    </Dialog>
  );
}

interface SheetContentsProps {
  form: SheetedForm;
  /** Tells each opening of a form from the one before (see `FormSheet`). */
  opening: number;
  /** Whether the form has closed, and is only shown as the sheet animates away. */
  finished: boolean;
  /** Whether its buttons can be tapped yet, and whether they still can (see `FormSheet`). */
  takesPresses: boolean;
  /** The same for a press made with the keyboard, which can't be the second of a double tap. */
  takesKeys: boolean;
  onTyped: () => void;
  onSwipe: () => void;
}

function SheetContents({ form, opening, finished, takesPresses, takesKeys, onTyped, onSwipe }: SheetContentsProps) {
  const swipe = useSheetSwipe({ direction: 'down', onSwipe, follow: (header) => header.closest('dialog') });
  useKeyboardInset();

  // A click made with the keyboard, as Enter in a field makes on Save, has a
  // `detail` of 0. Neither kind may reach a form that has closed: pressing
  // Create again, as the sheet slides away, would add a second item.
  const swallowStrayClicks = (e: MouseEvent) => {
    if (e.detail === 0 ? takesKeys : takesPresses) return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div onChange={onTyped} onClickCapture={swallowStrayClicks} className="flex min-h-0 flex-col">
      <div {...swipe} className="shrink-0 touch-none px-4 pt-2 pb-3 select-none">
        <SheetHandle className="mb-3" />
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          {form.isPointOfOrder ? (
            <h2 className="flex items-center gap-2 text-lg font-semibold text-red-700 dark:text-red-400">
              <FlagIcon className="h-4 w-4" />
              {form.title}
            </h2>
          ) : (
            <h2 className="text-lg font-semibold text-stone-800 dark:text-stone-200">{form.title}</h2>
          )}
          {form.note}
        </div>
      </div>
      <Fragment key={opening}>{form.render(!finished)}</Fragment>
    </div>
  );
}
