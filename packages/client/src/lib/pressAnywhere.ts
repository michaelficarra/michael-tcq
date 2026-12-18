import type { MouseEvent } from 'react';

/**
 * The click handler of a line or bar that does what 1 of its controls does,
 * wherever it is clicked: the one marked `data-press-anywhere`, or else its
 * first button, or its first link if it has no button. A line with more than 1
 * button marks the one it stands for, as their order follows where the button
 * that goes ahead belongs (see "Choosing a button" in docs/DESIGN.md). Links
 * and other buttons in it keep their own clicks.
 *
 * It is for a line with tooltips in it, such as people's names, which a
 * pseudo-element stretched over the line from the button or link would cover.
 * Assistive technology finds the one control either way. The control itself is
 * clicked, so that whatever holds its clicks back, such as the Queue tab's
 * interaction lock, holds these back too.
 *
 * Give the line `select-none`, so that clicking it twice doesn't select its
 * text, and `cursor-pointer`.
 */
export function pressAnywhere(e: MouseEvent<HTMLElement>) {
  if ((e.target as Element).closest('a, button')) return;
  const line = e.currentTarget;
  const control =
    line.querySelector<HTMLElement>('[data-press-anywhere]') ?? line.querySelector('button') ?? line.querySelector('a');
  control?.click();
}
