/**
 * Tells whoever presses a control that can't be used why it can't. A tooltip
 * alone would reach neither touch nor keyboard users, and a button that does
 * nothing when pressed looks broken.
 *
 * `ActionButton` does this for buttons, which is what most callers want. This
 * is for controls of other kinds, such as a switch, and for what holds many
 * controls at once, such as `useInteractionLock`. Either way, the control must
 * be marked with `aria-disabled` rather than `disabled`, as a control that is
 * `disabled` takes neither clicks nor focus, so nothing could answer.
 *
 * The bubble is rendered by the caller, like `useCopyConfirmation`'s, next to
 * the control and so inside any dialog that it is in. Everything outside an
 * open modal dialog is inert, where a screen reader wouldn't announce it.
 */

import { useCallback, useEffect, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ReasonHint } from '../components/ReasonHint.js';
import type { Unavailable } from '../lib/unavailable.js';

/**
 * The least time the bubble shows for, in ms. Some controls are held only for a
 * moment, which can end just after the press.
 */
const MIN_SHOWN_MS = 1500;

/** What the bubble is showing. */
interface Shown {
  anchor: HTMLElement;
  reason: string;
  /** When it has shown for long enough to be read, in epoch ms. */
  readableUntil: number;
  /** Whether the control has been usable since, so that it now only shows for long enough to be read. */
  outdated: boolean;
}

/**
 * @param reason Why the control can't be used, if it can't. While the bubble is
 *   open, it follows this as it changes, and closes soon after the control can
 *   be used, or at once if it stops being usable again by then. That may be
 *   because it has just been used, and a bubble still saying to try again would
 *   have somebody do it twice.
 */
export function useReasonHint(reason: Unavailable): {
  /** Open the bubble, pointing at the control that was pressed. Does nothing without a reason to give. */
  explain: (anchor: HTMLElement) => void;
  /** The bubble while it is open, otherwise null. */
  hint: ReactNode;
} {
  const [shown, setShown] = useState<Shown | null>(null);

  const explain = useCallback(
    (anchor: HTMLElement) => {
      if (typeof reason === 'string') {
        setShown({ anchor, reason, readableUntil: Date.now() + MIN_SHOWN_MS, outdated: false });
      }
    },
    [reason],
  );
  const close = useCallback(() => setShown(null), []);

  // Adjusted while rendering, so that an old reason is never drawn with a new one.
  if (shown) {
    if (reason === undefined) {
      if (!shown.outdated) setShown({ ...shown, outdated: true });
    } else if (shown.outdated) setShown(null);
    else if (typeof reason === 'string' && reason !== shown.reason) setShown({ ...shown, reason });
  }

  useEffect(() => {
    if (!shown?.outdated) return;
    const timer = setTimeout(close, Math.max(shown.readableUntil - Date.now(), 0));
    return () => clearTimeout(timer);
  }, [shown, close]);

  // Keyed by the reason, so that a new one is placed for its own size.
  const hint = shown && <ReasonHint key={shown.reason} anchor={shown.anchor} reason={shown.reason} onClose={close} />;
  return { explain, hint };
}

/**
 * The same for an element that is a button only by its role, such as a handle
 * to drag something by, which the browser doesn't click when Enter or Space is
 * pressed on it.
 *
 * @returns The props that answer a press, none while the control can be used,
 *   and the bubble to render beside it.
 */
export function useReasonOnPress(reason: Unavailable): {
  pressProps: { onClick?: (e: MouseEvent<HTMLElement>) => void; onKeyDown?: (e: KeyboardEvent<HTMLElement>) => void };
  hint: ReactNode;
} {
  const { explain, hint } = useReasonHint(reason);
  if (reason === undefined) return { pressProps: {}, hint };
  return {
    pressProps: {
      // As in ActionButton, the later clicks of a double click say nothing.
      onClick: (e) => {
        if (e.detail <= 1) explain(e.currentTarget);
      },
      onKeyDown: (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        // Keeps Space from scrolling the page.
        e.preventDefault();
        if (!e.repeat) explain(e.currentTarget);
      },
    },
    hint,
  };
}
