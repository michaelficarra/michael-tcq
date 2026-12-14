/**
 * The countdown of something that goes by itself, which stops while its user
 * is on it: a toast with an action (see `ToastRegion`), and a poll that has
 * closed (see `PollReactions`). Neither can then vanish just as they reach for
 * a button in it, or while they are reading it.
 *
 * `useCountdownHold` says whether the user is on it, `useCountdown` keeps the
 * time, and `CountdownBar` pictures what is left.
 */

import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent } from 'react';

/**
 * Call `onEnd` once the component has been mounted for `durationMs`, leaving
 * out whatever time it spends `paused`, or never if that is null. The duration
 * is the one given as it mounts.
 */
export function useCountdown(durationMs: number | null, paused: boolean, onEnd: () => void): void {
  // The latest callback, so that a new one doesn't restart the timer.
  const onEndRef = useRef(onEnd);
  useEffect(() => {
    onEndRef.current = onEnd;
  });

  // Pausing clears the timer, and keeps what was left of it for when it resumes.
  const remainingMsRef = useRef(durationMs);
  useEffect(() => {
    const remainingMs = remainingMsRef.current;
    if (remainingMs === null || paused) return;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => onEndRef.current(), remainingMs);
    return () => {
      window.clearTimeout(timer);
      remainingMsRef.current = Math.max(remainingMs - (Date.now() - startedAt), 0);
    };
  }, [paused]);
}

/** The props, for the element that the user may be on, by which `useCountdownHold` finds out. */
export interface CountdownHoldProps {
  onPointerMove: () => void;
  onPointerLeave: () => void;
  onFocus: (e: FocusEvent<HTMLElement>) => void;
  onBlur: () => void;
}

/**
 * Whether the user is pointing at the element with `holdProps`, or has keyboard
 * focus in it.
 *
 * @param counting Whether the countdown has begun, if the element was there
 *   before it. A pointer that has rested on it since before then may have been
 *   left there, so it doesn't count as pointing until it moves.
 */
export function useCountdownHold(counting = true): { held: boolean; holdProps: CountdownHoldProps } {
  const [pointerOver, setPointerOver] = useState(false);
  const [focusInside, setFocusInside] = useState(false);

  // Adjusted while rendering, so that the countdown never begins held.
  const [wasCounting, setWasCounting] = useState(counting);
  if (wasCounting !== counting) {
    setWasCounting(counting);
    setPointerOver(false);
  }

  // The browser doesn't always say that the focus has left the element if what
  // had it is removed, as the link to the Log is when another poll opens.
  const focusedRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!focusedRef.current?.contains(document.activeElement)) setFocusInside(false);
  }, [counting]);

  const holdProps = {
    onPointerMove: () => setPointerOver(counting),
    onPointerLeave: () => setPointerOver(false),
    onFocus: ({ target, currentTarget }: FocusEvent<HTMLElement>) => {
      focusedRef.current = currentTarget;
      // Only keyboard focus counts: a click also leaves focus on the button it
      // pressed, which would hold the countdown after the pointer has gone.
      // Nor does focus that only script can have put there, such as on the
      // title that a dialog opens on, as its user may not know that it's there.
      setFocusInside(target.matches(':focus-visible') && target.getAttribute('tabindex') !== '-1');
    },
    onBlur: () => setFocusInside(false),
  };
  return { held: pointerOver || focusInside, holdProps };
}
