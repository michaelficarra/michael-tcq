/**
 * The form that everything written on one of the meeting's tabs is in, around
 * its fields: the keys that submit and cancel it, why the server refused what
 * was sent, and the buttons. It is drawn in one of 2 ways: in place, or in the
 * phone's sheet (see `FormSheet`).
 *
 * A queue entry's topic and the reason for a point of order use it through
 * `TopicEditor`, and the rest through `EditorForm`.
 */

import type { ReactNode, Ref } from 'react';
import { cancelOnEscape, submitOnModifiedEnter } from '../lib/inlineForm.js';
import { DialogError } from './ui/DialogError.js';
import { InlineFormActions } from './InlineFormActions.js';

interface EditorFrameProps {
  /** Whether it is in the sheet, whose own ways of closing cancel it (see `FormSheet`). */
  inSheet: boolean;
  ref?: Ref<HTMLFormElement>;
  /** The form's accessible name, where no heading says what it is. */
  label?: string;
  /** What submitting the form does, as its button says. */
  submitLabel: 'Create' | 'Save';
  /**
   * Whether its field takes a text of several lines. Enter then starts a new
   * line, and Ctrl/Cmd+Enter saves. Such a text can be long, so Esc does nothing
   * in place.
   */
  multiline?: boolean;
  /** Whether submitting it sends nothing, and so needs no connection. */
  sendsNothing?: boolean;
  /** Why the server refused what was sent, if the form is to say so (see `useSubmission`). */
  error: string | null;
  /** Classes for the form in place. */
  className?: string;
  onSubmit: () => void;
  onCancel: () => void;
  children: ReactNode;
}

export function EditorFrame({
  inSheet,
  ref,
  label,
  submitLabel,
  multiline = false,
  sendsNothing,
  error,
  className = '',
  onSubmit,
  onCancel,
  children,
}: EditorFrameProps) {
  let onKeyDown;
  if (multiline) onKeyDown = submitOnModifiedEnter;
  else if (!inSheet) onKeyDown = cancelOnEscape(onCancel);

  return (
    <form
      ref={ref}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
      onKeyDown={onKeyDown}
      aria-label={label}
      // In place, it is scrolled into view with the space that a row leaves around it.
      className={
        inSheet ? 'flex min-h-0 flex-col gap-3 px-4 pb-4' : `flex min-w-0 scroll-my-2 flex-col gap-2 ${className}`
      }
    >
      {children}
      <DialogError error={error} />
      <InlineFormActions
        submitLabel={submitLabel}
        multiline={multiline}
        sendsNothing={sendsNothing}
        onCancel={onCancel}
      />
    </form>
  );
}
