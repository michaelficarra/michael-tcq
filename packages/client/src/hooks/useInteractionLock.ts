/**
 * An interaction lock on part of the page: while it holds, every activation
 * (click, pointer-down or drag, Enter or Space) of an interactive element
 * inside the element the returned props are spread on is swallowed, and
 * answered with the reason (see `useReasonHint`). Text fields are left out, so
 * typing isn't interrupted, nor is submitting what was typed with Enter, and
 * so are open dialogs, which sit in the top layer and don't move. Controls
 * that can't be used anyway are left to give their own reason, which will
 * outlast the lock.
 *
 * It is the JS half of the lock, for a brief cooldown after the layout
 * changes by someone else's hand (see `usePollRequestGuard` and
 * `usePointOfOrderGuard`); the `[data-interaction-locked]` rule in index.css,
 * keyed on the attribute these props set, is the visual half. For a poll
 * request, the Queue tabpanel and, while that tab is open, the meeting's
 * footer each spread them, and for a point of order, the scroller that holds
 * every tab. So a control is held only as a descendant of one of those
 * elements, in the DOM and in React. A menu inside any of them is therefore
 * rendered in place, never portalled.
 */

import { useCallback, type KeyboardEvent, type MouseEvent, type ReactNode, type SyntheticEvent } from 'react';
import { useReasonHint } from './useReasonHint.js';

/**
 * Elements whose activation the lock swallows. Includes dnd-kit drag handles
 * (role="button"). Text inputs are left out on purpose so typing isn't
 * interrupted.
 */
const INTERACTIVE_SELECTOR =
  'button, a[href], [role="button"], select, summary, input[type="checkbox"], input[type="radio"]';

/**
 * Whether a click on `control` is how the browser submits a form as its user
 * presses Enter in one of its fields: the pointer had no part in it, and it is
 * the field that has the focus.
 */
function isSubmittedFromField(e: SyntheticEvent, control: HTMLElement): boolean {
  if (e.type !== 'click' || (e as MouseEvent).detail > 0 || !(control instanceof HTMLButtonElement)) return false;
  const { activeElement } = document;
  return control.type === 'submit' && activeElement !== control && control.form?.contains(activeElement) === true;
}

/** The props that apply the lock to an element and its descendants. */
export interface InteractionLockProps {
  'data-interaction-locked': true | undefined;
  'aria-busy': true | undefined;
  onClickCapture: (e: SyntheticEvent) => void;
  onPointerDownCapture: (e: SyntheticEvent) => void;
  onKeyDownCapture: (e: SyntheticEvent) => void;
}

/** @param reason Why the lock holds, while it does. */
export function useInteractionLock(reason: string | undefined): {
  lockProps: InteractionLockProps;
  /** The bubble that gives the reason, while it is open, to render beside the element. */
  hint: ReactNode;
} {
  const { explain, hint } = useReasonHint(reason);
  const locked = reason !== undefined;

  const swallowWhileLocked = useCallback(
    (e: SyntheticEvent) => {
      if (!locked) return;
      const target = e.target as Element | null;
      if (!target || target.closest('dialog')) return;
      if (e.type === 'keydown') {
        const key = (e as KeyboardEvent).key;
        if (key !== 'Enter' && key !== ' ') return;
      }
      const control = target.closest<HTMLElement>(INTERACTIVE_SELECTOR);
      if (!control || control.ariaDisabled === 'true' || isSubmittedFromField(e, control)) return;
      e.preventDefault();
      e.stopPropagation();

      // Once for each press: a click, but not the later ones of a double
      // click, or a key, which is stopped before it becomes a click.
      const pressed =
        e.type === 'click' ? (e as MouseEvent).detail <= 1 : e.type === 'keydown' && !(e as KeyboardEvent).repeat;
      if (pressed) explain(control);
    },
    [locked, explain],
  );

  const lockProps = {
    'data-interaction-locked': locked || undefined,
    'aria-busy': locked || undefined,
    onClickCapture: swallowWhileLocked,
    onPointerDownCapture: swallowWhileLocked,
    onKeyDownCapture: swallowWhileLocked,
  } as const;
  return { lockProps, hint };
}
