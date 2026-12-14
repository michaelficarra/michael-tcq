/** Tells keys that are typed into something from those that aren't. */

/**
 * The legacy `keyCode` of any key press that an input method is using. Safari
 * reports the Enter that confirms composed text, such as Japanese, only after
 * the composition has ended, with `isComposing` false, so this alone tells it
 * from an Enter that means something else.
 */
const KEY_IN_COMPOSITION = 229;

/** Whether the key press is for an input method, such as one for writing Japanese, rather than for the page. */
export function isComposing(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === KEY_IN_COMPOSITION;
}

/** Whether `target` is something that takes the keys pressed in it: a form's field, or other editable text. */
export function isFormField(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.matches('input, textarea, select') || target.isContentEditable);
}
