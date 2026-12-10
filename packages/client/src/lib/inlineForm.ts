/**
 * Pieces shared by the agenda's inline forms for a new item or session (see
 * `InlineFormActions` for their buttons).
 */

import type { KeyboardEvent } from 'react';

/** Classes for a text or number field in an inline form. */
export const inlineInputClasses =
  'border border-stone-300 dark:border-stone-600 rounded px-2 py-1 text-sm dark:bg-stone-700 dark:text-stone-100 ' +
  'focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500';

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
