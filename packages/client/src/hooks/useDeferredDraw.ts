/**
 * Puts off drawing something that takes a while, so that the page can show at
 * once that it is on its way, and respond to whatever is pressed meanwhile.
 */

import { useDeferredValue, useEffect, useState } from 'react';

/**
 * How long drawing may be put off, in ms. React draws what is deferred in short
 * stretches, and starts again whenever anything else on the page changes, as
 * the speaker's timer does every second. A phone too slow to finish in between
 * would draw nothing until React itself gave up deferring, after 5 seconds.
 */
export const MAX_DEFERRAL_MS = 500;

/**
 * Whether to draw it yet, once it is `ready` to be drawn: false for the first
 * render in which it is, then true in another, which is deferred for up to
 * `MAX_DEFERRAL_MS` and then done in one go.
 */
export function useDeferredDraw(ready: boolean): boolean {
  const deferred = useDeferredValue(ready, false);
  const [overdue, setOverdue] = useState(false);
  const waiting = ready && !deferred && !overdue;

  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setOverdue(true), MAX_DEFERRAL_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  return ready && !waiting;
}
