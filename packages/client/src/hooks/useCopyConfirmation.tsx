/**
 * Copies text to the clipboard and shows a brief floating confirmation just
 * above (or below) an anchor element — the shared affordance behind every
 * copy-to-clipboard control: `CopyButton` (Copy Results, Copy link, and the
 * Copy Queue beside the Next Agenda Item dialog's warning), which anchors
 * the confirmation to itself, and the chair dock's Copy Queue menu
 * item, which can't, because it unmounts with its menu the moment it is
 * chosen; it anchors the confirmation to the menu's button instead.
 *
 * The confirmation is a native `popover="manual"` element promoted to the top
 * layer, so it escapes any clipping / `z-index` ancestor without a portal —
 * the same Popover-API foundation as the toasts and dropdown menus (see
 * docs/ARCHITECTURE.md). `manual` is the right state: it has no light-dismiss,
 * so it survives until our timer takes it down. It is placed as menus are (see
 * `useMenuPlacement`), but doesn't follow its anchor.
 *
 * `role="status"` (success) / `role="alert"` (failure) makes the outcome
 * audible to screen readers, mirroring the toast convention in ToastRegion.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useMenuPlacement } from './useMenuPlacement.js';
import type { MenuSide } from '../lib/menuPosition.js';

/** How long the confirmation stays up before it disappears, in ms. */
const CONFIRM_DURATION_MS = 1500;

/**
 * Copy text, then confirm beside an anchor element, on the side `placement`
 * names if there is room. The caller renders `confirmation` (null while hidden)
 * somewhere that outlives the control that copied, and passes `copy` the
 * element to anchor it to.
 */
export function useCopyConfirmation(placement: MenuSide = 'above'): {
  /** Copy `text`, then confirm (or report failure) beside `anchor`. */
  copy: (text: string, anchor: HTMLElement | null) => void;
  /** The confirmation popover while it shows, otherwise null. */
  confirmation: ReactNode;
} {
  // Whether the copy worked, while the confirmation says so; otherwise null.
  const [copied, setCopied] = useState<boolean | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const popoverRef = useRef<HTMLDivElement>(null);
  // The element the current confirmation is anchored to.
  const anchorRef = useRef<HTMLElement | null>(null);
  const shown = copied !== null;
  useMenuPlacement(shown, popoverRef, anchorRef, 'centre', { prefer: placement });

  // While the confirmation is up, dismiss it on a scroll that moves its
  // anchor, which would leave it detached. Following the anchor for the ~1.5s
  // it shows isn't worth it. Other scrolls leave the anchor in place and are
  // ignored. A browser makes one when something is added above what is being
  // read, to keep that where it is, and WebKit makes one right after a copy,
  // putting a text field back to its start as focus leaves it for the button.
  useEffect(() => {
    const anchor = anchorRef.current;
    if (!shown || !anchor) return;
    const start = anchor.getBoundingClientRect();
    const onScroll = () => {
      const { top, left } = anchor.getBoundingClientRect();
      // Less than a pixel is only the browser's rounding.
      if (Math.hypot(top - start.top, left - start.left) >= 1) setCopied(null);
    };
    window.addEventListener('scroll', onScroll, { capture: true });
    return () => window.removeEventListener('scroll', onScroll, { capture: true });
  }, [shown]);

  // Clear any pending auto-hide timer on unmount.
  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const copy = useCallback((text: string, anchor: HTMLElement | null) => {
    const confirm = (ok: boolean) => {
      anchorRef.current = anchor;
      setCopied(ok);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(null), CONFIRM_DURATION_MS);
    };
    // Promise.resolve tolerates clipboard mocks whose writeText returns undefined.
    Promise.resolve(navigator.clipboard.writeText(text)).then(
      () => confirm(true),
      () => confirm(false),
    );
  }, []);

  const confirmation = shown ? (
    <div
      ref={popoverRef}
      popover="manual"
      // Polite (status) on success, assertive (alert) on failure — the same
      // live-region split ToastRegion uses.
      role={copied ? 'status' : 'alert'}
      className={`tcq-popover pointer-events-none fixed rounded border px-2 py-1 text-xs font-medium whitespace-nowrap shadow-lg ${
        copied
          ? 'border-green-300 bg-green-50 text-green-800 dark:border-green-600/60 dark:bg-green-950 dark:text-green-200'
          : 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300'
      }`}
    >
      <span aria-hidden="true">{copied ? '✓' : '⚠'}</span> {copied ? 'Copied' : 'Copy failed'}
    </div>
  ) : null;

  return { copy, confirmation };
}
