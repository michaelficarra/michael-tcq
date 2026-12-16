/**
 * Validation styling for native form controls (<input>,
 * <textarea>, <select>). Centralising the variant string keeps the
 * invalid/valid feedback identical across every form and gives a single place
 * to tune it — append it to each control's existing class string.
 *
 * Feedback uses the native `:user-invalid` / `:user-valid` pseudo-classes
 * (Baseline 2023), so error/success styling appears only *after* the user has
 * committed to a value (blur) or attempted to submit — never prematurely while
 * typing or on first paint. The `aria-invalid` attribute is mirrored separately
 * by `useAriaInvalidSync`; the styling here is purely CSS.
 *
 * Green confirmation is scoped to `required:` fields so optional inputs never
 * light up green — keeping the emphasis on errors rather than success. A field
 * whose value the browser accepts, but the server has refused, has none either:
 * give it `data-refused` for as long as the server's message is shown. The
 * red/green tokens match the error palette used by ToastRegion.
 */
export const inputValidation = [
  'user-invalid:border-red-500 user-invalid:bg-field-invalid',
  'dark:user-invalid:border-red-400',
  'not-data-refused:required:user-valid:border-green-600 dark:not-data-refused:required:user-valid:border-green-500',
].join(' ');

/**
 * The look of every text or number field, short of its width, which depends on
 * where it is, and its size (see `fieldSize`). With `selectSize`, it is the look
 * of a list of choices too.
 */
export const textField = 'border border-field rounded-control bg-field text-sm text-field';

/**
 * What a field has besides on phones: room for a fingertip, and 16px text. iOS
 * zooms the page into a field with smaller text as it takes the focus, and
 * while the page is zoomed, the sheet that forms are in there can't tell where
 * the keyboard is (see `useKeyboardInset`). The variant matters: `text-base`
 * alone loses to `textField`'s `text-sm`, which comes later in the built
 * stylesheet.
 */
const phoneField = 'max-sm:py-2 max-sm:text-base';

/**
 * The size of every field that text is typed into: with 1 line, 34px tall, and
 * 42px on phones.
 */
export const fieldSize = `px-3 py-1.5 ${phoneField}`;

/**
 * The same size for a `<select>`, whose height browsers work out in ways of
 * their own unless it is given. They also add some space before its text, which
 * is then in line with that of the fields above and below.
 */
export const selectSize = 'h-8.5 px-2 max-sm:h-10.5 max-sm:text-base';

/** The label above a field (see `Field`), or above a text that is edited elsewhere. */
export const fieldLabel = 'text-sm font-medium text-label';
