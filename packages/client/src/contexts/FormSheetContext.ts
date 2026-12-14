/**
 * On phones, the way from a form on one of the meeting's tabs, or for the dialog
 * that ends an agenda item, to the sheet that it is written in (see `FormSheet`).
 * Whatever the form belongs to decides whether it is open, as it does on wider
 * screens, and keeps what is typed in it, but hands the form over rather than
 * drawing it.
 */

import { createContext, useContext, type ReactNode } from 'react';

/** An open form, as whatever it belongs to hands it over. */
export interface SheetedForm {
  /**
   * What the form is for. The sheet, and the field in it, stay as they are when
   * one form takes over from another for the same thing, as when a queue entry
   * whose topic is being written is called.
   */
  id: string;
  /** Whether it is in a place that isn't showing. The sheet waits for that to come back (see `useTabHidden`). */
  hidden: boolean;
  /**
   * Whether the focus was in it when the window narrowed and took it from its
   * place on the page. The sheet then shows it before any other form.
   */
  hadFocus?: boolean;
  /**
   * Whether it was opened from a dialog, which the sheet then opens over. Any
   * other form waits until no dialog is open.
   */
  overDialog?: boolean;
  /** What the sheet is headed, and named to assistive technology. */
  title: string;
  /** Whether it is for a point of order, whose heading is in red, with a flag. */
  isPointOfOrder?: boolean;
  /** What the sheet says beside or below its title (see `SheetNote`). */
  note?: ReactNode;
  /** The ID of the note, if the sheet as a whole should be described by it. */
  describedBy?: string;
  /**
   * Whether the form holds text that only its own buttons may discard. Nothing
   * else dismisses the sheet then: neither Esc, nor a tap outside, nor a swipe.
   */
  keepsText?: boolean;
  /**
   * Draws the form: its fields and its buttons. `open` is false once the form
   * has closed, and is only shown as the sheet animates away.
   */
  render: (open: boolean) => ReactNode;
  /** Close the form, giving up on it. */
  onCancel: () => void;
}

/** Hands a form to the sheet, and returns a function that takes it back. */
export type HandToSheet = (form: SheetedForm) => () => void;

/** Null where there is no sheet, as on wider screens, where each form is drawn in place. */
export const FormSheetContext = createContext<HandToSheet | null>(null);

/** Whether forms are drawn in the phone's sheet, rather than in place. */
export function useFormsInSheet(): boolean {
  return useContext(FormSheetContext) !== null;
}
