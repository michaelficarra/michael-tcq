/**
 * How to stop presenting, in a pill over the bottom of the screen that shows
 * as presentation mode starts, then fades. Nothing else on the screen says
 * how, and whoever is at the room's computer may have started it by accident.
 *
 * It names the keys, unless the device has touch alone and so may have none.
 * There it is a button. Touching the screen, on any device, brings it back as
 * a button, as a browser can be wrong about what a device has, and someone
 * without keys would otherwise have no way out.
 */

import { useEffect, useState } from 'react';
import { usePreferences } from '../contexts/PreferencesContext.js';
import { TOUCH_ONLY_MEDIA_QUERY } from '../hooks/useDragHandles.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { PRESENT_SHORTCUT_KEY } from '../lib/shortcutKeys.js';
import { ActionButton } from './ui/ActionButton.js';

/** How long the pill shows for, in ms, before it fades. */
const SHOWN_MS = 5000;
/** How long it takes to fade, in ms: at least as long as `.tcq-presenting-hint`'s transition. */
const FADE_MS = 300;

interface Appearance {
  form: 'keys' | 'button';
  phase: 'shown' | 'fading' | 'gone';
}

const PILL_CLASSES =
  'rounded-full bg-stone-800 px-[1.25em] py-[0.625em] whitespace-nowrap text-stone-50 shadow-lg dark:bg-stone-700';

export function PresentingHint({ onStop }: { onStop: () => void }) {
  const { shortcutsEnabled } = usePreferences();
  const touchOnly = useMediaQuery(TOUCH_ONLY_MEDIA_QUERY);
  const [{ form, phase }, setAppearance] = useState<Appearance>({
    form: touchOnly ? 'button' : 'keys',
    phase: 'shown',
  });
  // Counts the touches, each of which starts the pill's time again.
  const [touches, setTouches] = useState(0);

  // As a touch begins, rather than on a tap, which scrolling isn't.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') return;
      setAppearance({ form: 'button', phase: 'shown' });
      setTouches((n) => n + 1);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, []);

  useEffect(() => {
    if (phase === 'gone') return;
    const timer = window.setTimeout(
      () => setAppearance((current) => ({ ...current, phase: phase === 'shown' ? 'fading' : 'gone' })),
      phase === 'shown' ? SHOWN_MS : FADE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [phase, touches]);

  if (phase === 'gone') return null;
  return (
    <div
      data-fading={phase === 'fading' || undefined}
      className="tcq-presenting-hint fixed left-1/2 z-20 -translate-x-1/2"
    >
      {form === 'button' ? (
        // The same element however often the screen is touched: a tap on it is
        // itself a touch, and its click must find it still there.
        <ActionButton
          look="custom"
          onClick={onStop}
          className={`${PILL_CLASSES} min-h-11 cursor-pointer font-medium [--tcq-focus-ring:var(--color-teal-300)]`}
        >
          Stop presenting
        </ActionButton>
      ) : (
        <p role="status" className={PILL_CLASSES}>
          Press{' '}
          {shortcutsEnabled && (
            <>
              <kbd className="font-sans font-bold">{PRESENT_SHORTCUT_KEY.toUpperCase()}</kbd> or{' '}
            </>
          )}
          <kbd className="font-sans font-bold">Esc</kbd> to stop presenting
        </p>
      )}
    </div>
  );
}
