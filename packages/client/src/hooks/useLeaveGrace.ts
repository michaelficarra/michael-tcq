/**
 * Puts a bubble away once the pointer has left both it and what it is about,
 * as a `Tooltip` goes, and the list that a stack of avatars opens
 * (`AvatarStack`). The 2 are a gap apart, so the pointer is given a moment to
 * cross from one to the other: the bubble goes only if the pointer hasn't
 * reached either again by then.
 */

import { useCallback, useEffect, useRef } from 'react';

/**
 * How long the pointer has to reach the bubble, or what it is about, in ms.
 * Long enough to go round whatever is between them, where the bubble is
 * narrower than what it is about.
 */
export const LEAVE_GRACE_MS = 300;

/**
 * @param onGone Puts the bubble away.
 * @returns `leave`, to call as the pointer leaves either, and `stay`, to call
 *   as it reaches either. Both are always the same functions.
 */
export function useLeaveGrace(onGone: () => void): { leave: () => void; stay: () => void } {
  const timerRef = useRef<number | undefined>(undefined);
  // The latest, without making new functions of `leave` and `stay`.
  const onGoneRef = useRef(onGone);
  useEffect(() => {
    onGoneRef.current = onGone;
  });
  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const stay = useCallback(() => window.clearTimeout(timerRef.current), []);
  const leave = useCallback(() => {
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => onGoneRef.current(), LEAVE_GRACE_MS);
  }, []);
  return { leave, stay };
}
