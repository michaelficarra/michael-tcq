/**
 * Keeps a row of controls on one line by having it shorten itself, a step at
 * a time, as its width runs out. The row's component decides what each step
 * gives up (a label shortened, a button folded into a menu), in order, and
 * draws the row with the first `steps` of them taken; this hook says how many
 * that is: the fewest with which the row fits, or all of them when none is
 * enough.
 *
 * The fit is measured rather than set by breakpoints, as the width a row
 * needs isn't known in advance: the app uses each platform's own UI font, and
 * a row's labels and key hints vary. Measuring happens before the browser
 * paints, so a step being tried is never seen.
 *
 * A row overflows, and so asks for a step, only if its contents refuse to
 * shrink or wrap while steps remain (`shrink-0`, `whitespace-nowrap`). Once
 * they have all been taken, let it wrap, or let what is left truncate, so
 * that nothing is ever out of reach. Measure an element without padding of
 * its own, as browsers differ on whether content overflowing into the padding
 * counts.
 *
 * Without layout, as in jsdom, every row fits and no steps are taken.
 */

import { useEffect, useLayoutEffect, useState, type RefCallback } from 'react';
import { flushSync } from 'react-dom';

/**
 * @param maxSteps How many steps the row can take; 0 turns the hook off.
 * @param content Identifies whatever changes the width the row needs, so that
 *   a change to it has the row measured afresh.
 * @returns A ref callback for the row's element, and the number of steps to
 *   draw it with.
 */
export function useStepsToFit(maxSteps: number, content: string): [RefCallback<HTMLElement>, number] {
  const [row, setRow] = useState<HTMLElement | null>(null);
  // A fresh object each time the row starts over, even from 0 steps, so that
  // the effect below measures it again.
  const [fit, setFit] = useState({ steps: 0, content });

  // Start over for new content, which may need less width than the old.
  // Adjusted during render, so the old fit is never drawn with it.
  if (fit.content !== content) setFit({ steps: 0, content });

  // Take one more step for as long as the row overflows. Each runs this
  // again, and all of them before the browser paints.
  useLayoutEffect(() => {
    if (row && fit.steps < maxSteps && row.scrollWidth > row.clientWidth) {
      // Measuring the DOM is what a layout effect is for, and the steps
      // aren't known until it is done.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setFit({ ...fit, steps: fit.steps + 1 });
    }
  }, [row, fit, maxSteps]);

  // Start over whenever the row's width changes, either way. `flushSync`
  // settles the steps within the observer's callback, which runs between
  // layout and paint.
  useEffect(() => {
    if (!row || typeof ResizeObserver === 'undefined') return;
    let width = row.clientWidth;
    const observer = new ResizeObserver(() => {
      // Taking a step can change the row's height, which is no reason to
      // start over.
      if (row.clientWidth === width) return;
      width = row.clientWidth;
      flushSync(() => setFit((current) => ({ ...current, steps: 0 })));
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, [row]);

  return [setRow, fit.steps];
}
