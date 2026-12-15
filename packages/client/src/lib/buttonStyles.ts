/**
 * The look of buttons. At a computer, a button with words on it has 1 of 2
 * sizes, `button` or `smallButton`, and 1 shape, whatever its colours. Callers
 * add only its place, and its colours too where no style below has them. Pills
 * and the sign-in buttons, whose looks are up to their providers, are apart
 * from these, as are buttons drawn as text alone (see `textButton`).
 */

/**
 * What both sizes share. A button without an outline, such as a filled one,
 * has a transparent border, so that it is as tall as the outlined ones beside
 * it.
 */
const SHAPE =
  'inline-flex items-center justify-center rounded-control border font-medium transition-colors cursor-pointer ' +
  'aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

/**
 * A button's usual size: 34px tall. That is its least height, with the label
 * centred in it, so that a key hint or an icon doesn't change it, while a label
 * that wraps, or that the reader has enlarged, still fits.
 */
export const button = `${SHAPE} min-h-8.5 gap-1.5 px-3.5 py-1 text-sm`;

/**
 * The size of a button that counts for less than what it is beside, such as 1
 * in a notice, a heading's row, or a row of a list: 26px tall, with smaller text.
 */
export const smallButton = `${SHAPE} min-h-6.5 gap-1 px-2.5 py-0.5 text-xs`;

/**
 * Added to a `button` in the bars at the bottom of a meeting. On phones, the
 * bars' buttons are tall enough for a fingertip. Their labels never wrap, as
 * the bars shorten them or fold them away instead (see `useStepsToFit`).
 */
export const inBar = 'whitespace-nowrap max-sm:min-h-9';

/** A button in those bars with an icon in place of words: a square, as tall as the others. */
export const barIconButton = `${SHAPE} size-8.5 shrink-0 max-sm:size-9`;

/**
 * Added to a `button` beside or below a text field, which on phones is taller
 * than the button would be (see `fieldSize` in inputStyles.ts). In a row that
 * stretches its buttons to the field's height, they don't need it.
 */
export const matchingField = 'max-sm:min-h-10.5';

/**
 * A `smallButton` on a point of order or a poll request, which are dealt with
 * while others speak. On phones, it is as large as the buttons in the bars.
 */
export const rowButton = `${smallButton} max-sm:min-h-9 max-sm:px-3 max-sm:text-sm`;

/** A button filled with a strong colour, which callers add, such as red for an action that deletes something. */
export const filledButton = `${button} border-transparent text-on-accent`;

/**
 * The teal button of a form's or dialog's main action, such as Save, Create,
 * or Join, dimmed while it can't be used (see ActionButton).
 */
export const primaryButton = `${filledButton} bg-teal-700 not-aria-disabled:hover:bg-teal-800`;

/**
 * The teal outline of a button for an action that counts for less than the
 * main one beside it, or that opens a form.
 */
export const outlineButton =
  `${button} border-teal-700 bg-white text-teal-700 not-aria-disabled:hover:bg-teal-50 aria-expanded:bg-teal-50 ` +
  'dark:border-teal-400 dark:bg-stone-800 dark:text-teal-300 dark:not-aria-disabled:hover:bg-stone-700 ' +
  'dark:aria-expanded:bg-stone-700';

/**
 * The grey outline of a button that shouldn't draw the eye from a main one, such
 * as the Cancel of a phone's sheet.
 */
export const neutralButton =
  `${button} border-stone-300 text-label not-aria-disabled:hover:bg-stone-100 dark:border-stone-600 ` +
  'dark:not-aria-disabled:hover:bg-stone-800';

/**
 * The small grey outline of a button in the row that heads a tab's contents, such
 * as Export. It is hidden in presentation mode, and on paper.
 */
export const headingButton =
  `${smallButton} shrink-0 border-stone-300 text-body hover:bg-stone-100 dark:border-stone-600 ` +
  'dark:hover:bg-stone-800 presentation-hidden';

/** The small amber outline of a button in an amber notice, for what the notice is about. */
export const noticeButton = `${smallButton} border-amber-400 hover:bg-amber-100 dark:border-amber-600 dark:hover:bg-amber-800/50`;

/** A button drawn as text alone, such as a form's or dialog's Cancel. */
export const textButton = 'text-sm text-body hover:text-title transition-colors cursor-pointer';
