/**
 * Notices when a text field is taken from somebody who is typing in it, so that
 * the rest of their sentence doesn't run as keyboard shortcuts, or press
 * whatever has the focus next, as a closing dialog gives it back to a button.
 *
 * Somebody else's action can close an editor at any moment, as when a chair
 * advances the agenda, which clears the queue. Whoever is typing may not look
 * up until the end of the sentence, and one stray key is enough to interrupt
 * the whole meeting with a point of order.
 *
 * Typing is therefore taken to go on, wherever the focus is, until there has
 * been a pause, or the user does something that says they have finished. Nothing
 * here looks for the field to go. That wouldn't be enough: a closing dialog
 * moves the focus straight away, but stays on the page, with its field, while it
 * animates.
 */

import { useCallback, useEffect, useRef } from 'react';
import { isComposing, isFormField } from '../lib/typing.js';

/**
 * How long a pause ends the typing. People writing in a second language pause
 * for nearly 2 seconds, on average, before a new sentence, and for much less
 * before a word.
 */
const TYPING_PAUSE_MS = 2000;

/** The keys that press a button, or follow a link, that has the focus. */
const PRESSING_KEYS: readonly string[] = [' ', 'Enter'];

/**
 * Keeps the rest of an interrupted sentence from pressing anything, and returns
 * a function to call with each key pressed outside a text field, which says
 * whether the key is more of what the user was typing in one. If it is, the
 * pause is counted from that key, as a sentence can take far longer than the
 * pause to finish.
 */
export function useInterruptedTyping(): () => boolean {
  // When the user last typed, by `performance.now()`, which a change to the
  // computer's clock doesn't affect, or null if they have finished since.
  const typedAtRef = useRef<number | null>(null);

  const continuesTyping = useCallback(() => {
    const now = performance.now();
    if (typedAtRef.current === null || now - typedAtRef.current >= TYPING_PAUSE_MS) return false;
    typedAtRef.current = now;
    return true;
  }, []);

  useEffect(() => {
    const finish = () => {
      typedAtRef.current = null;
    };
    const onInput = (e: Event) => {
      // Ticking a checkbox or choosing from a list also makes an `input` event,
      // but not one of this kind.
      if (e instanceof InputEvent) typedAtRef.current = performance.now();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isComposing(e)) return;
      // Where Enter starts a new line instead of submitting, the `input` event
      // that follows says that the typing goes on. On the page, it may have been
      // meant as a new line in the field that went.
      if (e.key === 'Escape' || e.key === 'Tab' || (e.key === 'Enter' && isFormField(e.target))) finish();
      if (PRESSING_KEYS.includes(e.key) && !isFormField(e.target) && continuesTyping()) e.preventDefault();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!isFormField(e.target)) finish();
    };

    // Captured, to come before the shortcuts, and before anything that stops the
    // event on its way.
    window.addEventListener('input', onInput, { capture: true });
    window.addEventListener('keydown', onKeyDown, { capture: true });
    window.addEventListener('pointerdown', onPointerDown, { capture: true });
    return () => {
      window.removeEventListener('input', onInput, { capture: true });
      window.removeEventListener('keydown', onKeyDown, { capture: true });
      window.removeEventListener('pointerdown', onPointerDown, { capture: true });
    };
  }, [continuesTyping]);

  return continuesTyping;
}
