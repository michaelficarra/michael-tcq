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
 *  - lets a press outside dismiss the dialog, and Esc and the like, or only
 *    the latter, or neither, with the platform's `closedby`, plus a fallback for
 *    browsers that lack it (notably Safari);
 *  - gates the dialog's *contents* behind `renderContents`, which stays true
 *    through the exit transition and then drops to false. A dismissed modal
 *    must contribute no form controls to the DOM: Playwright's
 *    getByLabel/getByText match hidden elements, so leaving controls mounted
 *    while `display:none` would collide with unrelated queries across the suite.
 *
 * The `.tcq-dialog` class in index.css supplies the backdrop tint and the
 * entry/exit animation (`@starting-style` + `allow-discrete`).
 */

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefCallback } from 'react';

/**
 * The dialogs that are open, each with whether it gives way to the rest, and
 * what to call as that changes. The browser has no event for a dialog opening,
 * or for an open one being taken off the page.
 */
const openDialogs = new Map<HTMLDialogElement, { givesWay: boolean }>();
const watchers = new Set<() => void>();

/** Count `dialog` as open, and return a function that stops that. */
function countAsOpen(dialog: HTMLDialogElement, givesWay: boolean): () => void {
  openDialogs.set(dialog, { givesWay });
  watchers.forEach((changed) => changed());
  return () => {
    openDialogs.delete(dialog);
    watchers.forEach((changed) => changed());
  };
}

function watchDialogs(changed: () => void): () => void {
  watchers.add(changed);
  return () => watchers.delete(changed);
}

/** Whether any dialog is open, for one that gives way to others (see `NativeDialogOptions.givesWay`) to wait for. */
export function useDialogOpen(): boolean {
  return useSyncExternalStore(watchDialogs, () => [...openDialogs.values()].some(({ givesWay }) => !givesWay));
}

/**
 * Whether a dialog that is wanted `open` can be, for one that opens by itself,
 * rather than as something is pressed. It waits until no other is open, so as
 * not to take the focus from whoever is typing in that one, then stays open
 * whatever else opens.
 */
export function useOpenInTurn(open: boolean): boolean {
  const anyOpen = useSyncExternalStore(watchDialogs, () => openDialogs.size > 0);
  // Adjusted while rendering.
  const [isOpen, setIsOpen] = useState(false);
  const canOpen = open && (isOpen || !anyOpen);
  if (canOpen !== isOpen) setIsOpen(canOpen);
  return canOpen;
}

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
 * steps, so it is focused here instead. So is one that isn't in a dialog, for a
 * form that is in one only on phones (see `EditorForm`).
 */
export function dialogAutoFocus(el: HTMLElement | null): void {
  if (!el) return;
  const dialog = el.closest('dialog');
  if (dialog) el.setAttribute('autofocus', '');
  if (!dialog || dialog.open) el.focus();
}

/**
 * Like `dialogAutoFocus`, for a field that can open with text to carry on
 * from: the caret starts after the text. `useNativeDialog` keeps it there, or
 * wherever else it is set, as the dialog opens.
 */
export function dialogAutoFocusAtEnd(field: HTMLInputElement | HTMLTextAreaElement | null): void {
  field?.setSelectionRange(field.value.length, field.value.length);
  dialogAutoFocus(field);
}

/**
 * Props, to spread onto a modal dialog's title (as `DialogHeader` does), that
 * make it where focus starts as the dialog opens: for a dialog without a text
 * field to start in, whose first control would otherwise take focus, or one where
 * a stray Enter in that field would submit the form. A screen reader then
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

/**
 * What the user can do to dismiss a dialog besides pressing its own buttons, as
 * the platform's `closedby` attribute has it: press outside it or ask for it to
 * close, as Esc does; only ask; or neither.
 */
export type ClosedBy = 'any' | 'closerequest' | 'none';

export interface NativeDialogOptions {
  /** Defaults to `any`. */
  closedBy?: ClosedBy;
  /** Whether its caller decides when it may open over another dialog, so that `useDialogOpen` isn't to count it. */
  givesWay?: boolean;
}

export function useNativeDialog(
  open: boolean,
  onClose: () => void,
  { closedBy = 'any', givesWay = false }: NativeDialogOptions = {},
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
      const field = dialog.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        'textarea[autofocus], input[type="text"][autofocus]',
      );
      const selection =
        field && ([field.selectionStart, field.selectionEnd, field.selectionDirection ?? undefined] as const);
      dialog.showModal();
      if (selection) field.setSelectionRange(...selection);
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open, dialog]);

  useEffect(() => {
    if (dialog && open) return countAsOpen(dialog, givesWay);
  }, [open, dialog, givesWay]);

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

    // Set imperatively because React's typings don't yet know the attribute.
    dialog.setAttribute('closedby', closedBy);

    // Fallbacks for browsers lacking `closedby` (e.g. Safari), where every
    // modal dialog behaves as with "closerequest". For "any", a click whose
    // coordinates fall on the backdrop — the dialog itself is the target and
    // the point is outside its content box — closes it. For "none", Esc is
    // refused.
    const supportsClosedBy = 'closedBy' in HTMLDialogElement.prototype;
    if (!supportsClosedBy && closedBy === 'none') {
      const onCancel = (e: Event) => e.preventDefault();
      dialog.addEventListener('cancel', onCancel);
      cleanups.push(() => dialog.removeEventListener('cancel', onCancel));
    }
    if (!supportsClosedBy && closedBy === 'any') {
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
  }, [dialog, closedBy]);

  return { dialogRef, renderContents };
}
