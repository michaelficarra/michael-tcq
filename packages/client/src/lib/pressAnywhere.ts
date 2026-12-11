import type { MouseEvent } from 'react';

/**
 * The click handler of a line or bar that does what its first button does,
 * wherever it is clicked. Links and other buttons in it keep their own clicks.
 *
 * It is for a line with tooltips in it, such as people's names, which a
 * pseudo-element stretched over the line from the button would cover. Assistive
 * technology finds the one button either way. The button itself is clicked, so
 * that whatever holds its clicks back, such as the Queue tab's interaction
 * lock, holds these back too.
 *
 * Give the line `select-none`, so that clicking it twice doesn't select its
 * text, and `cursor-pointer`.
 */
export function pressAnywhere(e: MouseEvent<HTMLElement>) {
  if ((e.target as Element).closest('a, button')) return;
  e.currentTarget.querySelector('button')?.click();
}
