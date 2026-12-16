/**
 * Keep the page from scrolling to whatever has the focus, if React gives it
 * that back while changing the page. Call this just before the change, in
 * `getSnapshotBeforeUpdate`, and what it returns just after, in
 * `componentDidUpdate`, which comes once React has done so.
 *
 * To move an element, React can take it out of the page and put it back, which
 * loses the focus in it. React then calls `focus()`, which scrolls to an element
 * that is out of view, and puts the scrolling back as it was. But Firefox and
 * Safari scroll there only later, and nothing done by then stops them, so the
 * call itself has to ask for no scrolling.
 */
export function refocusInPlace(): () => void {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement)) return () => {};
  // Hides the method of the same name that every element inherits.
  focused.focus = () => HTMLElement.prototype.focus.call(focused, { preventScroll: true });
  return () => Reflect.deleteProperty(focused, 'focus');
}
