/**
 * Move the focus into `container`, an element that isn't a control, so that
 * reading and tabbing carry on from its start. It doesn't scroll there.
 *
 * Unless it could take the focus already, it can only this once. If it always
 * could, clicking any text in it would focus it, and the arrow keys would then
 * scroll what it is in, rather than the part of the page that was clicked.
 */
export function focusOnce(container: HTMLElement) {
  if (!container.hasAttribute('tabindex')) {
    container.tabIndex = -1;
    container.addEventListener('blur', () => container.removeAttribute('tabindex'), { once: true });
  }
  container.focus({ preventScroll: true });
}

/** Whether the focus is nowhere, or only on a container, rather than on a control that the user is at. */
export function isFocusFree(): boolean {
  const focused = document.activeElement;
  return !focused || focused === document.body || focused.matches('[role="tabpanel"], [data-focus-home]');
}
