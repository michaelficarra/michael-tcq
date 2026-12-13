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

/** A button drawn as text alone, such as a form's or dialog's Cancel. */
export const textButton =
  'text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100 ' +
  'transition-colors cursor-pointer';
