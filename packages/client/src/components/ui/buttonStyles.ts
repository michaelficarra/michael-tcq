/**
 * How buttons look. A button says what it is for with a `look`, and where it is
 * with a `size`, and the rest follows, so that buttons alike in both are alike
 * on the screen. `ActionButton` takes the 2 as props. `buttonClasses` is for
 * what is drawn as a button but is another element, such as a link.
 *
 * If no look fits, add one here, saying what it is for, instead of styling a
 * button where it is used. `custom` is for what only happens to be a `<button>`,
 * such as a poll's options, and for a colour that has only 1 use.
 */

/** Looks with the shape of a button, and their colours. */
const FILLED_LOOKS = {
  /** The main action of a form, a dialog, or a bar, such as Save or Next speaker. There is at most 1 in each. */
  primary:
    'border-transparent bg-teal-700 text-on-accent not-aria-disabled:hover:bg-teal-800 ' +
    '[--tcq-surface:var(--color-teal-700)]',
  /** In place of `primary`, for an action that deletes something, or ends it for everybody. */
  danger: 'border-transparent bg-danger text-on-accent not-aria-disabled:hover:bg-danger-hover',
  /**
   * In place of `danger`, for an action that overwrites something. The high
   * contrast dark theme's amber-800 is a tint, for text to be read on.
   */
  overwrite:
    'border-transparent bg-amber-700 text-on-accent not-aria-disabled:hover:bg-amber-800 ' +
    'contrast-more:dark:not-aria-disabled:hover:bg-amber-100',
  /** An action that counts for less than the main one beside it, or that opens a form. */
  outline:
    'border-teal-700 bg-white text-teal-700 not-aria-disabled:hover:bg-teal-50 aria-expanded:bg-teal-50 ' +
    'dark:border-teal-400 dark:bg-stone-800 dark:text-teal-300 dark:not-aria-disabled:hover:bg-stone-700 ' +
    'dark:aria-expanded:bg-stone-700',
  /** Any other action, which shouldn't draw the eye. */
  neutral:
    'border-stone-300 bg-white not-aria-disabled:hover:bg-stone-100 dark:border-stone-600 dark:bg-stone-900 ' +
    'dark:not-aria-disabled:hover:bg-stone-800',
  /** An action on a point of order, or that raises one. */
  urgent:
    'border-red-300 bg-white text-red-700 not-aria-disabled:hover:bg-urgent-hover dark:border-red-800 ' +
    'dark:bg-stone-900 dark:text-red-400',
  /**
   * In place of `urgent`, on a point of order drawn on `bg-urgent-strong`, as
   * the chairs see one: the fill's colours, the other way round. The high
   * contrast dark theme's red-50 is bright, as its fill is.
   */
  'on-urgent':
    'border-transparent bg-on-accent text-urgent-strong not-aria-disabled:hover:bg-red-50 ' +
    'contrast-more:dark:not-aria-disabled:hover:bg-red-950',
  /** What an amber notice offers to do about itself. Its label has the notice's own colour. */
  notice: 'border-amber-400 not-aria-disabled:hover:bg-notice-hover dark:border-amber-600',
};

/** Looks of buttons drawn as text alone, which are no taller than their text. */
const TEXT_LOOKS = {
  /** The way out of a form or a dialog, such as Cancel. */
  text: 'text-body not-aria-disabled:hover:text-title',
  /** In place of `text`, for an action that deletes something, or turns it down: red under the pointer. */
  'text-danger': 'text-body not-aria-disabled:hover:text-red-700 dark:not-aria-disabled:hover:text-red-400',
  /** An action that adds to what it is below or beside, such as Add option, or a link that leads on from it. */
  link:
    'font-medium text-teal-700 not-aria-disabled:hover:text-teal-800 not-aria-disabled:hover:underline ' +
    'contrast-underline dark:text-teal-400 dark:not-aria-disabled:hover:text-teal-300',
};

/** The ✕ that closes what it is in the corner of, if that has nothing to confirm. Its label is ✕, named Close. */
const CLOSE =
  'flex size-8 shrink-0 items-center justify-center rounded-control text-lg leading-none text-stone-500 ' +
  'hover:bg-stone-100 hover:text-title dark:text-stone-400 dark:hover:bg-stone-800';

/** What every button does while it is pressed, or can't be. */
const BEHAVIOUR = 'cursor-pointer transition-colors aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

/**
 * The shape of a button. One without an outline, such as a filled one, has a
 * transparent border, so that it is as tall as the outlined ones beside it.
 */
const SHAPE = 'inline-flex items-center justify-center rounded-control border font-medium';

/**
 * 34px tall. That is its least height, with the label centred in it, so that a
 * key hint or an icon doesn't change it, while a label that wraps, or that the
 * reader has enlarged, still fits.
 */
const REGULAR = `${SHAPE} min-h-8.5 gap-1.5 px-3.5 py-1 text-sm`;

/** 26px tall, with smaller text. */
const SMALL = `${SHAPE} min-h-6.5 gap-1 px-2.5 py-0.5 text-xs`;

/** The sizes, by where a button is. At a computer, there are only 2, and an icon's square. */
const SIZES = {
  /** In a dialog, or on the page. */
  regular: REGULAR,
  /** Where it counts for less than what it is beside: in a notice, a heading's row, or a row of a list. */
  small: SMALL,
  /**
   * In the bars at the bottom of a meeting. On phones, it is tall enough for a
   * fingertip. Its label never wraps, as the bars shorten it or fold it away
   * instead (see `useStepsToFit`).
   */
  bar: `${REGULAR} whitespace-nowrap max-sm:min-h-9`,
  /** In those bars, with an icon in place of words: a square, as tall as the others. */
  'bar-icon': `${SHAPE} size-8.5 shrink-0 max-sm:size-9`,
  /**
   * On a point of order or a poll request, which are dealt with while others
   * speak: small, but as large on phones as the buttons in the bars.
   */
  row: `${SMALL} max-sm:min-h-9 max-sm:px-3 max-sm:text-sm`,
  /**
   * Beside or below a text field, which on phones is taller than a button (see
   * `fieldSize` in inputStyles.ts). In a row that stretches its buttons to the
   * field's height, `regular` will do.
   */
  field: `${REGULAR} max-sm:min-h-10.5`,
  /** At the foot of the sheet that forms are in on phones, above the keyboard. */
  sheet: `${REGULAR} max-sm:min-h-11`,
};

/** A small neutral button's label is fainter too, as it counts for less. */
const NEUTRAL_LABEL: Record<ButtonSize, string> = {
  regular: 'text-label',
  small: 'text-body',
  bar: 'text-label',
  'bar-icon': 'text-label',
  row: 'text-body',
  field: 'text-label',
  sheet: 'text-label',
};

export type ButtonSize = keyof typeof SIZES;

/** What a button is for, and where it is. */
export type ButtonStyle =
  | { look: keyof typeof FILLED_LOOKS; size?: ButtonSize }
  | { look: keyof typeof TEXT_LOOKS; size?: 'regular' | 'small' }
  | { look: 'close'; size?: undefined }
  /** Colours of its own, which it adds. It has a button's shape only if it is given a size. */
  | { look: 'custom'; size?: ButtonSize };

export type ButtonLook = ButtonStyle['look'];

const isTextLook = (look: ButtonLook): look is keyof typeof TEXT_LOOKS => look in TEXT_LOOKS;

/** The classes of a button, to which its caller adds only its place, and the colours of a `custom` one. */
export function buttonClasses(look: ButtonLook, size?: ButtonSize): string {
  if (look === 'custom') return size ? `${SIZES[size]} ${BEHAVIOUR}` : '';
  if (look === 'close') return `${CLOSE} ${BEHAVIOUR}`;
  if (isTextLook(look)) return `${TEXT_LOOKS[look]} ${size === 'small' ? 'text-xs' : 'text-sm'} ${BEHAVIOUR}`;
  const label = look === 'neutral' ? NEUTRAL_LABEL[size ?? 'regular'] : '';
  return `${SIZES[size ?? 'regular']} ${BEHAVIOUR} ${FILLED_LOOKS[look]} ${label}`;
}
