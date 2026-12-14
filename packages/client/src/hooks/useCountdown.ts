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
 * The time left of a countdown. Keep it somewhere that lasts for as long as the
 * countdown does, so that what is drawn of it can be drawn afresh meanwhile
 * without starting it again. Reading it causes no renders.
 */
export class Countdown {
  readonly durationMs: number;
  /** When it was made, in epoch ms. */
  readonly madeAt = Date.now();
  /** The time left as it last started or stopped, in ms. */
  private leftMs: number;
  /** When it last started, in epoch ms, or null while it is stopped. */
  private startedAt: number | null = null;

  constructor(durationMs: number) {
    this.durationMs = durationMs;
    this.leftMs = durationMs;
  }

  get remainingMs(): number {
    return this.startedAt === null ? this.leftMs : Math.max(this.leftMs - (Date.now() - this.startedAt), 0);
  }

  start(): void {
    this.stop();
    this.startedAt = Date.now();
  }

  stop(): void {
    this.leftMs = this.remainingMs;
    this.startedAt = null;
  }
}

/**
 * Run `countdown`, if there is one, while the component is mounted and it isn't
 * `paused`, and call `onEnd` once it has none left.
 */
export function useCountdown(countdown: Countdown | null, paused: boolean, onEnd: () => void): void {
  // The latest callback, so that a new one doesn't restart the timer.
  const onEndRef = useRef(onEnd);
  useEffect(() => {
    onEndRef.current = onEnd;
  });

  useEffect(() => {
    if (countdown === null || paused) return;
    countdown.start();
    const timer = window.setTimeout(() => onEndRef.current(), countdown.remainingMs);
    return () => {
      window.clearTimeout(timer);
      countdown.stop();
    };
  }, [countdown, paused]);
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
