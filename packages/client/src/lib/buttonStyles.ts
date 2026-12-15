/**
 * The look of the buttons that forms and dialogs share, short of their
 * padding, which depends on where they are, as with `textField` (see
 * inputStyles.ts).
 */

/**
 * The teal button of a form's or dialog's main action, such as Save, Create,
 * or Join, dimmed while it can't be used (see ActionButton).
 */
export const primaryButton =
  'rounded bg-teal-700 text-sm font-medium text-on-accent transition-colors ' +
  'cursor-pointer not-aria-disabled:hover:bg-teal-800 aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

/**
 * The teal outline of a button for an action that counts for less than the
 * main one beside it, or that opens a form.
 */
export const outlineButton =
  'rounded border border-teal-700 bg-white text-sm font-medium text-teal-700 transition-colors cursor-pointer ' +
  'not-aria-disabled:hover:bg-teal-50 aria-expanded:bg-teal-50 aria-disabled:cursor-not-allowed ' +
  'aria-disabled:opacity-50 dark:border-teal-400 dark:bg-stone-800 dark:text-teal-300 ' +
  'dark:not-aria-disabled:hover:bg-stone-700 dark:aria-expanded:bg-stone-700';

/**
 * The grey outline of a button that shouldn't draw the eye from a main one, such
 * as the Cancel of a phone's sheet.
 */
export const neutralButton =
  'rounded border border-stone-300 text-sm font-medium text-stone-700 transition-colors dark:border-stone-600 ' +
  'dark:text-stone-200 cursor-pointer not-aria-disabled:hover:bg-stone-100 dark:not-aria-disabled:hover:bg-stone-800 ' +
  'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

/**
 * The small grey outline of a button in the row that heads a tab's contents, such
 * as Export. It is hidden in presentation mode, and on paper.
 */
export const headingButton =
  'shrink-0 text-xs border border-stone-300 dark:border-stone-600 rounded px-2 py-0.5 text-stone-600 ' +
  'dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors cursor-pointer presentation-hidden';

/** A button drawn as text alone, such as a form's or dialog's Cancel. */
export const textButton =
  'text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100 ' +
  'transition-colors cursor-pointer';
