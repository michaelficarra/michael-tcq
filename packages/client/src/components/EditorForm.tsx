/**
 * The form that the editors of the Agenda and Log tabs share, around their
 * fields (see `EditorFrame`). On phones, the conclusion of an item that a chair
 * is ending uses it too (see `ConclusionSheet`).
 *
 * On wider screens it is drawn in place, and scrolls so that all of it is in
 * view. On phones it is in the sheet that queue topics are written in too (see
 * `FormSheet`), and draws nothing in place. Either way, the editor that renders
 * this stays where it is, and what is typed stays in the editor's own state, so
 * that the text is still there after a look at another tab, or once the phone
 * has been turned on its side, which takes the form from one to the other.
 */

import { useCallback, useContext, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { FormSheetContext } from '../contexts/FormSheetContext.js';
import { useTabHidden } from '../contexts/TabDraftsContext.js';
import { useKeepInView } from '../hooks/useKeepInView.js';
import { EditorFrame } from './EditorFrame.js';
import { SheetNote } from './FormSheet.js';

interface EditorFormProps {
  /** What the sheet is headed. */
  title: string;
  /** What else the sheet says about the form, such as which agenda item it is for. */
  note?: ReactNode;
  /** The form's accessible name in place, where no heading says what it is. */
  label?: string;
  /** What submitting the form does, as its button says. */
  submitLabel: 'Create' | 'Save';
  /**
   * Whether its field takes a text of several lines. Enter then starts a new
   * line, and Ctrl/Cmd+Enter saves. Such a text can be long, so Esc does nothing
   * in place, and in the sheet nothing but Cancel discards a `changed` one.
   */
  multiline?: boolean;
  /** Whether the text isn't as it was when the form opened. Only a `multiline` form need say. */
  changed?: boolean;
  /** Why the server refused what was sent, if the form is to say so (see `useSubmission`). */
  error: string | null;
  /** What can make the form taller as it changes (see `useKeepInView`). */
  grownBy?: unknown;
  /** Whether it is out of sight for now, though its tab is showing. */
  hidden?: boolean;
  /**
   * Whether it was opened from a dialog, which submitting it hands the text back
   * to. The sheet then opens over that dialog, and submitting needs no
   * connection, as it sends nothing.
   */
  forDialog?: boolean;
  /** Classes for the form in place. */
  className?: string;
  onSubmit: () => void;
  onCancel: () => void;
  /** The fields. The first should focus itself as it appears (see `dialogAutoFocusAtEnd`). */
  children: ReactNode;
}

export function EditorForm({
  title,
  note,
  label,
  submitLabel,
  multiline = false,
  changed = false,
  error,
  grownBy,
  hidden = false,
  forDialog = false,
  className,
  onSubmit,
  onCancel,
  children,
}: EditorFormProps) {
  const handToSheet = useContext(FormSheetContext);
  // A new one each time the form opens, so that the sheet starts it afresh.
  const id = useId();
  const noteId = useId();
  const tabHidden = useTabHidden();
  const inPlaceRef = useKeepInView(grownBy);
  const hadFocusRef = useRef(false);
  const placeRef = useCallback(
    (form: HTMLFormElement | null) => {
      inPlaceRef.current = form;
      // React runs this while the form is still on the page.
      return () => {
        hadFocusRef.current = form?.contains(document.activeElement) === true;
        inPlaceRef.current = null;
      };
    },
    [inPlaceRef],
  );

  const frame = { submitLabel, multiline, sendsNothing: forDialog, error, onSubmit, onCancel };

  // After every render, as what is typed is in `children`. In a layout effect,
  // the sheet is drawn in the same task as the change, before React puts back
  // what a controlled field last had.
  useLayoutEffect(() =>
    handToSheet?.({
      id,
      hidden: hidden || tabHidden,
      hadFocus: hadFocusRef.current,
      overDialog: forDialog,
      title,
      note: note !== undefined && (
        <SheetNote id={noteId} below>
          {note}
        </SheetNote>
      ),
      describedBy: note !== undefined ? noteId : undefined,
      keepsText: multiline && changed,
      render: () => (
        <EditorFrame {...frame} inSheet>
          {multiline ? (
            children
          ) : (
            // The sheet is only so tall, so the fields scroll, to keep the
            // buttons in view. The padding is room for their focus rings,
            // which scrolling would otherwise cut off.
            <div className="-mx-4 -my-1 min-h-0 overflow-y-auto px-4 py-1">{children}</div>
          )}
        </EditorFrame>
      ),
      onCancel,
    }),
  );

  if (handToSheet) return null;
  return (
    <EditorFrame {...frame} inSheet={false} ref={placeRef} label={label} className={className}>
      {children}
    </EditorFrame>
  );
}
