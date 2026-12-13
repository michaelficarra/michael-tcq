import { useCallback, useEffectEvent, useLayoutEffect, useRef } from 'react';

/** Finds the button that opens the menu of a row, or of whatever else `place` is. */
export function menuButtonIn(place: HTMLElement | null): HTMLElement | null {
  return place?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? null;
}

/**
 * Gives the keyboard focus back to the button that opened an editor in its own
 * place, such as a row's ⋯, from which Edit did, once the editor has closed and
 * taken the focus with it. `find` finds the button, which is a new one by then.
 *
 * Returns a function to call as the button opens the editor. One that opened
 * some other way, as a new queue entry's does, has no button here to go back to.
 */
export function useReturnFocus(editing: boolean, find: () => HTMLElement | null): () => void {
  const owedRef = useRef(false);
  const giveBack = useEffectEvent(() => {
    if (!owedRef.current) return;
    owedRef.current = false;
    if (document.activeElement === document.body) find()?.focus({ preventScroll: true });
  });
  useLayoutEffect(() => {
    if (!editing) giveBack();
  }, [editing]);
  return useCallback(() => {
    owedRef.current = true;
  }, []);
}
