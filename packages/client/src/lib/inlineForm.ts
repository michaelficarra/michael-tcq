import type { KeyboardEvent } from 'react';
import { isComposing } from './typing.js';

/**
 * A keydown handler, for a whole form, that cancels it on Escape — unless
 * something inside the form already handled that Escape, as the presenter
 * combobox does when it closes its open suggestion list, or it was for an
 * input method.
 */
export function cancelOnEscape(onCancel: () => void) {
  return (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented || isComposing(e.nativeEvent)) return;
    e.preventDefault();
    onCancel();
  };
}

/**
 * A keydown handler, for a whole form in which Enter starts a new line, that
 * presses its submit button on Ctrl/Cmd+Enter, so that the button says why if it
 * can't be used.
 */
export function submitOnModifiedEnter(e: KeyboardEvent<HTMLFormElement>) {
  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  e.currentTarget.querySelector<HTMLButtonElement>('[type="submit"]')?.click();
}
