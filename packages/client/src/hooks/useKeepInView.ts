/**
 * Keeps all of a form that is drawn in place in view while its user writes in
 * it. The browser brings only the field and its caret into view, and not the
 * buttons below it, which the rows along the foot of the page would otherwise
 * hide when the form opens low on the page, or its field grows.
 *
 * Give the returned ref to the form, and `grownBy`, whatever can make the form
 * taller as it changes, such as the text of a field that grows with it. Nothing
 * scrolls unless the focus is in the form, so a change made by somebody else
 * doesn't take the page from a user who has moved on.
 */

import { useLayoutEffect, useRef, type RefObject } from 'react';

export function useKeepInView(grownBy: unknown): RefObject<HTMLFormElement | null> {
  const formRef = useRef<HTMLFormElement>(null);
  // By now the field has the focus, if it is to have it, and is as tall as its text.
  useLayoutEffect(() => {
    const form = formRef.current;
    if (form?.contains(document.activeElement)) form.scrollIntoView({ block: 'nearest' });
  }, [grownBy]);
  return formRef;
}
