/**
 * The look of the buttons that forms and dialogs share, short of their
 * padding, which depends on where they are, as with `textField` (see
 * inputStyles.ts).
 */

/**
 * The teal button of a form's or dialog's main action, such as Save, Create,
 * or Join, dimmed while disabled.
 */
export const primaryButton =
  'rounded bg-teal-700 text-sm font-medium text-white transition-colors ' +
  'enabled:cursor-pointer enabled:hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50';

/** A button drawn as text alone, such as a form's or dialog's Cancel. */
export const textButton =
  'text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100 ' +
  'transition-colors cursor-pointer';
