/**
 * Whether any of `element` is in view within `scroller`, going only by how far
 * up or down it is, as tabs scroll no other way.
 */
export function isPartlyInView(element: Element, scroller: Element): boolean {
  const view = scroller.getBoundingClientRect();
  const { top, bottom } = element.getBoundingClientRect();
  return bottom > view.top && top < view.bottom;
}
