/**
 * Drives a native modal `<dialog>` from React state, for the `Dialog`
 * component, which every modal in the app is drawn in.
 *
 * The caller owns an `open` boolean (its source of truth) and renders a single
 * always-mounted `<dialog class="tcq-dialog">`. This hook:
 *
 *  - mirrors `open` onto `showModal()` / `close()`, putting the dialog in the
 *    top layer so the platform handles focus trapping, focus restoration, and
 *    Esc / back-gesture dismissal for free;
 *  - bridges every platform-driven close (Esc, back gesture, light dismiss, the
 *    Safari fallback) back into React via `onClose`;
 *  - enables light dismiss with `closedby="any"` plus a JS outside-click
 *    fallback for browsers that lack it (notably Safari), unless the caller
 *    turns it off with `lightDismiss`;
 *  - gates the dialog's *contents* behind `renderContents`, which stays true
 *    through the exit transition and then drops to false. A dismissed modal
 *    must contribute no form controls to the DOM: Playwright's
 *    getByLabel/getByText match hidden elements, so leaving controls mounted
 *    while `display:none` would collide with unrelated queries across the suite.
 *
 * The `.tcq-dialog` class in index.css supplies the backdrop tint and the
 * entry/exit animation (`@starting-style` + `allow-discrete`).
 */

import { useCallback, useEffect, useRef, useState, type RefCallback } from 'react';

/**
 * Ref callback that marks an element as a modal dialog's initial focus target.
 *
 * Use this instead of React's `autoFocus` prop inside a `useNativeDialog`
 * dialog. `autoFocus` only calls `.focus()` imperatively during commit, but the
 * subsequent `showModal()` (run in a passive effect) re-applies the dialog
 * focusing steps and lands on the *first focusable* element — overriding it.
 * Those steps do honour the real `autofocus` content attribute, which React's
 * prop never emits, so we set it directly. Pass a stable (module-level)
 * reference so the ref callback isn't re-invoked on every render.
 *
 * An element that mounts once its dialog is already open, as lazily loaded
 * contents do after their `<Suspense>` fallback, comes too late for those
 * steps, so it is focused here instead.
 */
export function dialogAutoFocus(el: HTMLElement | null): void {
  if (!el) return;
  el.setAttribute('autofocus', '');
  if (el.closest('dialog')?.open) el.focus();
}

/**
 * Like `dialogAutoFocus`, for a field that can open with text to carry on
 * from: the caret starts after the text. `useNativeDialog` keeps it there, or
 * wherever else it is set, as the dialog opens.
 */
export function dialogAutoFocusAtEnd(field: HTMLTextAreaElement | null): void {
  field?.setSelectionRange(field.value.length, field.value.length);
  dialogAutoFocus(field);
}

/**
 * Props, to spread onto a modal dialog's title, that make it where focus
 * starts as the dialog opens: for a dialog without a text field to start in,
 * whose first control would otherwise take focus. A screen reader then
 * announces the dialog by its title, no control is ringed as if chosen, a
 * stray Space or Enter does nothing, and the first Tab reaches the first
 * control. `tabIndex: -1` makes the title focusable from script alone.
 *
 * Give the title `outline-none` too. It isn't a control, so it shouldn't draw
 * the focus ring, which browsers show on a dialog opened from the keyboard.
 */
export const dialogTitleFocus = { ref: dialogAutoFocus, tabIndex: -1 } as const;

export interface UseNativeDialog {
  /** Attach to the `<dialog>` element's `ref`. */
  dialogRef: RefCallback<HTMLDialogElement>;
  /**
   * Render the dialog's contents only while this is true (open, or animating
   * closed). Wrap the children: `{renderContents && (<>…</>)}`.
   */
  renderContents: boolean;
}

export interface NativeDialogOptions {
  /** Whether a press outside the dialog dismisses it, as it does unless this is false. */
  lightDismiss?: boolean;
}

export function useNativeDialog(
  open: boolean,
  onClose: () => void,
  { lightDismiss = true }: NativeDialogOptions = {},
): UseNativeDialog {
  // Track the <dialog> node as state (set by a callback ref) rather than a
  // plain ref, so the effects below re-run when the element actually mounts.
  // The element can mount *after* the hook first runs — e.g. a dialog inside a
  // panel that renders nothing until its data loads — and a one-shot effect
  // reading a ref would miss it and never wire up its listeners.
  const [dialog, setDialog] = useState<HTMLDialogElement | null>(null);
  const dialogRef = useCallback<RefCallback<HTMLDialogElement>>((node) => setDialog(node), []);

  // Keep the latest onClose without re-running the setup effect when callers
  // pass an inline arrow (which changes identity every render). Updated in an
  // effect (not during render) so it stays a pure read in the event handler.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  // Contents render while open or animating closed. `isClosing` is adjusted
  // during render (React's "store info from previous renders" pattern), not in
  // an effect, so the contents stay mounted on the very render that hides the
  // modal — otherwise they'd unmount before the exit transition could play.
  const [isClosing, setIsClosing] = useState(false);
  const [wasOpen, setWasOpen] = useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    setIsClosing(!open);
  }
  const renderContents = open || isClosing;

  // Mirror open/close state onto the native dialog. showModal() enters the top
  // layer; close() runs the exit animation via the CSS transition.
  useEffect(() => {
    if (!dialog) return;
    if (open && !dialog.open) {
      // Safari puts the caret at the start of the field that `showModal()`
      // focuses, after the field's focus event, so what was selected can only
      // be put back now.
      const field = dialog.querySelector<HTMLTextAreaElement>('textarea[autofocus]');
      const selection = field && ([field.selectionStart, field.selectionEnd, field.selectionDirection] as const);
      dialog.showModal();
      if (selection) field.setSelectionRange(...selection);
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, dialog]);

  // Once the exit transition finishes, drop the contents from the DOM. The
  // timeout is a safety net for environments where no `transitionend` fires
  // (e.g. transitions disabled), so the contents can't get stuck mounted.
  useEffect(() => {
    if (!isClosing || !dialog) return;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      setIsClosing(false);
    };
    const onTransitionEnd = (e: TransitionEvent) => {
      if (e.target === dialog) finish();
    };
    dialog.addEventListener('transitionend', onTransitionEnd);
    const timer = window.setTimeout(finish, 300);
    return () => {
      dialog.removeEventListener('transitionend', onTransitionEnd);
      window.clearTimeout(timer);
    };
  }, [isClosing, dialog]);

  // Wire up dismissal behaviour once the dialog is mounted.
  useEffect(() => {
    if (!dialog) return;
    const cleanups: Array<() => void> = [];

    // Every platform-driven close (Esc, back gesture, light dismiss, and the
    // fallback below) surfaces as a `close` event — funnel them back into the
    // caller's source of truth. The event is queued, so a dialog that closes and
    // quickly reopens receives it while open, when it is out of date.
    const onCloseEvent = () => {
      if (!dialog.open) onCloseRef.current();
    };
    dialog.addEventListener('close', onCloseEvent);
    cleanups.push(() => dialog.removeEventListener('close', onCloseEvent));

    // `closedby="any"` = light dismiss + close requests, and "closerequest" =
    // the latter alone. Set imperatively because React's typings don't yet
    // know the attribute.
    dialog.setAttribute('closedby', lightDismiss ? 'any' : 'closerequest');

    // Fallback light dismiss for browsers lacking `closedby` (e.g. Safari): a
    // click whose coordinates fall on the backdrop — the dialog itself is the
    // target and the point is outside its content box — closes it.
    const supportsClosedBy = 'closedBy' in HTMLDialogElement.prototype;
    if (lightDismiss && !supportsClosedBy) {
      const onClick = (e: MouseEvent) => {
        if (e.target !== dialog) return;
        const r = dialog.getBoundingClientRect();
        const inside =
          r.top <= e.clientY && e.clientY <= r.top + r.height && r.left <= e.clientX && e.clientX <= r.left + r.width;
        if (!inside) dialog.close();
      };
      dialog.addEventListener('click', onClick);
      cleanups.push(() => dialog.removeEventListener('click', onClick));
    }

    return () => cleanups.forEach((fn) => fn());
  }, [dialog, lightDismiss]);

  return { dialogRef, renderContents };
}
