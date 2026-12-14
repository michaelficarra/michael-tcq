/**
 * Presentation mode, for showing the meeting on a projector: whether the page
 * is presenting, and how it starts and stops. It takes the browser's
 * fullscreen with it where the browser allows, and goes on without it where
 * it doesn't, as on an iPhone.
 *
 * Esc always stops it. A browser in fullscreen takes that key for itself, and
 * says only that it has left fullscreen, so this listens for both. Unlike the
 * `f` shortcut, Esc works while shortcuts are turned off, as it is then the
 * only key that does.
 */

import { useCallback, useEffect, useState } from 'react';
import { isComposing } from '../lib/typing.js';

export interface PresentationMode {
  presenting: boolean;
  /** Start presenting, or stop. */
  toggle: () => void;
  stop: () => void;
}

/** @param ready Whether there is a meeting to present yet. Presenting before there is takes effect once there is. */
export function usePresentationMode(ready: boolean): PresentationMode {
  const [on, setOn] = useState(false);

  const stop = useCallback(() => setOn(false), []);

  const toggle = useCallback(() => {
    if (on) {
      stop();
      return;
    }
    setOn(true);
    document.documentElement.requestFullscreen?.().catch(() => {});
  }, [on, stop]);

  useEffect(() => {
    if (!on) return;
    const onFullscreenChange = () => {
      if (!document.fullscreenElement) setOn(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isComposing(event)) return;
      // An open dialog closes instead.
      if (!document.querySelector('dialog[open]')) stop();
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('keydown', onKeyDown);
      // However presenting ends, as when Back leaves the meeting's page.
      // Refused when the page isn't in fullscreen.
      document.exitFullscreen?.().catch(() => {});
    };
  }, [on, stop]);

  return { presenting: on && ready, toggle, stop };
}
