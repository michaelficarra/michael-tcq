import type { KeyboardEvent } from 'react';

/**
 * A keydown handler, for a whole form, that cancels it on Escape — unless
 * something inside the form already handled that Escape, as the presenter
 * combobox does when it closes its open suggestion list.
 */
export function cancelOnEscape(onCancel: () => void) {
  return (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    onCancel();
  };
}
