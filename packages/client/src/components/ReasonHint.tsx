/**
 * The bubble that says why a control can't be used, pointing at the control.
 * Raised by `useReasonHint`, which see, when somebody presses one.
 *
 * It is a native `popover="manual"`, for the top layer, like the toasts and
 * the "Copied" confirmation. `manual`, because light dismiss would close it on
 * the second press of a double click. So it closes itself instead, through
 * `onClose`: on a press anywhere but on its control, on any key but one
 * pressed on its control, when the focus moves to something else, and on Esc.
 * Nobody is made to read it in a hurry, so it has no timer of its own.
 */

import { useEffect, useMemo, useRef } from 'react';
import { useMenuPlacement } from '../hooks/useMenuPlacement.js';

interface ReasonHintProps {
  /** The control it is about, which it points at. */
  anchor: HTMLElement;
  reason: string;
  /** Called when it should close. It must stay the same function while the bubble is open. */
  onClose: () => void;
}

export function ReasonHint({ anchor, reason, onClose }: ReasonHintProps) {
  const hintRef = useRef<HTMLDivElement>(null);
  const anchorRef = useMemo(() => ({ current: anchor }), [anchor]);
  // Above, as the control is often in a row along the bottom of the screen
  // with another row below it. It follows the control, rather than closing,
  // when something scrolls or the window resizes, as on a phone either can
  // come of the very press that opened it, which puts the keyboard away.
  useMenuPlacement(true, hintRef, anchorRef, 'centre', { follow: true, prefer: 'above' });

  useEffect(() => {
    const isOn = (element: HTMLElement | null, e: Event) => element !== null && element.contains(e.target as Node);
    const onPointerDown = (e: Event) => {
      // A press on the bubble closes it only with the click at its end.
      // Otherwise the bubble would be gone by then, and the click would go to
      // whatever was behind it.
      if (!isOn(anchor, e) && !isOn(hintRef.current, e)) onClose();
    };
    const onFocusIn = (e: Event) => {
      if (!isOn(anchor, e)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') {
        // The key may be a shortcut for another control, which would raise a
        // bubble of its own beside this one, or for this one, which then raises
        // this again.
        if (!isOn(anchor, e)) onClose();
        return;
      }
      // Cancelled, and kept from everything else, so that the dialog or menu
      // that the control is in stays open.
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    // Captured, to come before the handlers of whatever is pressed.
    window.addEventListener('pointerdown', onPointerDown, { capture: true });
    window.addEventListener('focusin', onFocusIn, { capture: true });
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, { capture: true });
      window.removeEventListener('focusin', onFocusIn, { capture: true });
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, [anchor, onClose]);

  return (
    <div
      ref={hintRef}
      popover="manual"
      role="status"
      // It is rendered beside its control, inside whatever holds that, such as
      // a row that can be dragged, or pressed anywhere, so it keeps its
      // presses to itself.
      onPointerDown={(e) => e.stopPropagation()}
      // Leaves the focus on the control.
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className="tcq-popover tcq-reason-hint w-max max-w-[min(23rem,calc(100vw-1rem))] cursor-default rounded-panel border
                 border-stone-800 bg-stone-800 px-3 py-2 text-left text-sm font-normal tracking-normal text-pretty
                 whitespace-normal text-stone-50 normal-case shadow-lg select-none dark:border-stone-600
                 dark:bg-stone-700 dark:text-stone-100"
    >
      {reason}
    </div>
  );
}
