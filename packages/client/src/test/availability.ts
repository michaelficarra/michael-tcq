/**
 * Assertions on whether a control can be used. One that can't is marked with
 * `aria-disabled` rather than `disabled` (see ActionButton), which jest-dom's
 * `toBeDisabled` and `toBeEnabled` don't look at.
 */

import { expect } from 'vitest';

/** Expect that `control` can't be used, and, if `reason` is given, that its tooltip says so. */
export function expectUnavailable(control: HTMLElement, reason?: string): void {
  expect(control).toHaveAttribute('aria-disabled', 'true');
  // It must still take clicks and focus, or nobody could find out why.
  expect(control).not.toBeDisabled();
  if (reason !== undefined) expect(control).toHaveAttribute('title', reason);
}

/** Expect that `control`, which at other times can't be used, can be. */
export function expectAvailable(control: HTMLElement): void {
  expect(control).toHaveAttribute('aria-disabled', 'false');
  expect(control).toBeEnabled();
}

/** Expect that a bubble has opened to say `reason`, as when a control that can't be used is pressed. */
export function expectExplained(reason: string): void {
  // By its class, as other live regions, such as those that announce drags, share its role.
  const hint = document.querySelector('.tcq-reason-hint');
  expect(hint).toHaveAttribute('role', 'status');
  expect(hint).toHaveTextContent(reason);
}
