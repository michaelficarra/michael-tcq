/**
 * Keeps people from doing something other than what they meant to, by ignoring
 * what they do for a moment:
 *
 * - **Debounce** (DEBOUNCE_MS): after each action, so that a double press does
 *   it once.
 * - **Cooldown** (COOLDOWN_MS): after somebody else changes what is on the
 *   page, which may be just as this person reaches for it. The caller decides
 *   which changes call for one.
 */

import { useCallback, useEffect, useRef, useState } from 'react';

export const DEBOUNCE_MS = 400;
const COOLDOWN_MS = 2000;

export interface ActionPause {
  /** Whether actions are being ignored, for either reason. */
  paused: boolean;
  coolingDown: boolean;
  /** Do `action`, unless paused, and debounce the next. */
  attempt: (action: () => void) => void;
  /**
   * Start a cooldown, or make the one under way last its full time from now.
   *
   * Call this from a layout effect. React renders what a layout effect changes
   * in the same task as the change that set it off, so the browser neither
   * draws the changed page nor handles a click on it until it is paused. Any
   * later, as from an ordinary effect or a timer, a click could get in first.
   */
  coolDown: () => void;
}

export function useActionPause(): ActionPause {
  // When the cooldown ends, in epoch ms, or 0 if there is none.
  const [cooldownUntil, setCooldownUntil] = useState(0);
  const coolDown = useCallback(() => setCooldownUntil(Date.now() + COOLDOWN_MS), []);

  // Keyed on when the cooldown ends, so that extending it moves the timer, and
  // no other render can hold it up.
  useEffect(() => {
    if (cooldownUntil === 0) return;
    const timer = setTimeout(() => setCooldownUntil(0), Math.max(cooldownUntil - Date.now(), 0));
    return () => clearTimeout(timer);
  }, [cooldownUntil]);

  const [debouncing, setDebouncing] = useState(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(debounceTimerRef.current), []);

  const lastActionRef = useRef(0);
  const attempt = useCallback(
    (action: () => void) => {
      const now = Date.now();
      // The time rather than `debouncing`, which a second press in the same
      // task would be too early to see.
      if (now < cooldownUntil || now - lastActionRef.current < DEBOUNCE_MS) return;
      lastActionRef.current = now;
      action();

      setDebouncing(true);
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = setTimeout(() => setDebouncing(false), DEBOUNCE_MS);
    },
    [cooldownUntil],
  );

  const coolingDown = cooldownUntil > 0;
  return { paused: coolingDown || debouncing, coolingDown, attempt, coolDown };
}
