/**
 * Hook that registers global keyboard shortcuts for the meeting page.
 *
 * Shortcuts are ignored when the user is typing in an input, textarea,
 * or contenteditable element, or has yet to stop typing since one was taken
 * from them (see useInterruptedTyping), or when shortcuts are disabled.
 *
 * While the button that does the same as a shortcut can't be used, the
 * shortcut presses it instead, so that it says why (see ActionButton).
 */

import { useLayoutEffect } from 'react';
import { isFormField } from '../lib/typing.js';
import { useInterruptedTyping } from './useInterruptedTyping.js';

export interface Shortcut {
  /** The key to listen for (e.g. 'n', '?', 'a'). */
  key: string;
  /** A short label for the action, shown beside its key in the `?` dialogue's grid. */
  description: string;
  /** Callback when the shortcut is triggered. */
  action: () => void;
  /** Category label for grouping in the help dialog. */
  category?: string;
  /** If true, this shortcut is only shown to chairs. */
  chairOnly?: boolean;
}

/**
 * The button on the page that does the same as the shortcut on `key`, if it
 * can't be used at the moment. Such buttons name their keys (see
 * `useKeyShortcutProps`).
 */
function unavailableButtonFor(key: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[aria-disabled="true"][aria-keyshortcuts=${JSON.stringify(key)}]`);
}

/**
 * Register global keyboard shortcuts. Shortcuts are suppressed when
 * focus is inside a text input, textarea, or contenteditable element, and for
 * the rest of what the user was typing if it is taken from them. Each press
 * acts once, however long the key is held.
 *
 * The listener is swapped in a layout effect so that it changes in the same
 * commit as the DOM. A passive effect runs in a later task, and a key pressed
 * in between would act on the previous render's shortcuts even though the
 * screen already shows the new ones.
 *
 * @param shortcuts - The list of shortcuts to register.
 * @param enabled - When false, no shortcut fires.
 */
export function useKeyboardShortcuts(shortcuts: Shortcut[], enabled: boolean) {
  const continuesTyping = useInterruptedTyping();

  useLayoutEffect(() => {
    if (!enabled) return;

    function handleKeyDown(e: KeyboardEvent) {
      // A native modal <dialog> (e.g. the Preferences modal) traps focus and
      // owns keyboard interaction — most importantly, Esc is a platform close
      // request. Bail out without preventing default so the dialog can handle
      // its own keys; calling preventDefault here would cancel that close
      // request and the modal could never be dismissed with Esc.
      if (document.querySelector('dialog[open]')) return;

      // Don't trigger shortcuts when typing in form fields
      if (isFormField(e.target)) return;

      // Don't trigger on modifier keys (Ctrl, Alt, Meta)
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      // Asked of every key, not only those with a shortcut, as each one shows
      // that the user is still typing.
      if (continuesTyping()) return;

      const shortcut = shortcuts.find((s) => s.key === e.key);
      if (!shortcut) return;

      // The browser repeats the event for as long as the key is held.
      e.preventDefault();
      if (e.repeat) return;
      const unavailableButton = unavailableButtonFor(shortcut.key);
      if (unavailableButton) unavailableButton.click();
      else shortcut.action();
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [shortcuts, enabled, continuesTyping]);
}

/** localStorage key for the shortcuts enabled preference. */
const STORAGE_KEY = 'tcq-keyboard-shortcuts-enabled';

/** Read the shortcuts enabled preference from localStorage. Defaults to true. */
export function getShortcutsEnabled(): boolean {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === null ? true : stored === 'true';
  } catch {
    return true;
  }
}

/** Persist the shortcuts enabled preference to localStorage. */
export function setShortcutsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(enabled));
  } catch {
    // Silently fail if localStorage is unavailable
  }
}
