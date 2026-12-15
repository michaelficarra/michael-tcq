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
 * light up green — keeping the emphasis on errors rather than success. The
 * red/green tokens match the error palette used by ToastRegion.
 */
export const inputValidation = [
  'user-invalid:border-red-500 user-invalid:bg-red-50',
  'dark:user-invalid:border-red-400 dark:user-invalid:bg-red-900/20',
  'required:user-valid:border-green-600 dark:required:user-valid:border-green-500',
].join(' ');

/**
 * The look of every text or number field, short of its width and padding,
 * which depend on where it is.
 */
export const textField =
  'border border-field rounded-control text-sm dark:bg-stone-700 dark:text-stone-100 contrast-more:dark:bg-stone-900';

/**
 * What a field in the phone's sheet (see `FormSheet`) has besides: room for a
 * fingertip, and 16px text. iOS zooms the page into a field with smaller text
 * as it takes the focus, and while the page is zoomed, the sheet can't tell
 * where the keyboard is (see `useKeyboardInset`). The variant matters:
 * `text-base` alone loses to `textField`'s `text-sm`, which comes later in the
 * built stylesheet.
 */
export const phoneField = 'max-sm:px-3 max-sm:py-2 max-sm:text-base';
