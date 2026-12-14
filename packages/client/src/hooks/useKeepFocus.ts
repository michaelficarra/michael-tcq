/**
 * Finds somewhere for the keyboard focus when the control that has it leaves
 * the page, as when a chair calls the entry that somebody is about to +1.
 * The browser would leave it nowhere, so whoever uses the keyboard, or has the
 * page read out, would lose their place.
 *
 * Elements marked `data-focus-home` can take it: the rows of a list, the rows
 * of buttons along the bottom of the page, the queue, and dialogs. In order of
 * preference, it goes to:
 *
 * - if the control was in a row, or another home, that has gone with it, or was
 *   one itself, the home that now has its place: whatever replaced it, or else
 *   the next one beside it, or the one before;
 * - the nearest home that the control was in;
 * - the open tab's panel.
 *
 * A dialog gives the focus back, as it closes, to what had it when it opened. If
 * that has gone in the meantime, or was in a dialog that has closed as well, the
 * focus goes to the open tab's panel.
 *
 * Whatever replaces or removes a control, and knows better where the focus
 * belongs, moves it there itself as it does so. This comes after, and then
 * finds nothing to do.
 */

import { useEffect } from 'react';
import { focusOnce } from '../lib/focusOnce.js';

const HOME = '[data-focus-home]';

/** The element or fragment at the top of what `node` is in. Once something has left the page, that is the part that left. */
function topOf(node: Node): Node {
  let top = node;
  while (top.parentNode) top = top.parentNode;
  return top;
}

/** Whether nothing that `home` is in hides it, as a closed dialog, which stays on the page, hides what it holds. */
function isShown(home: Element): boolean {
  return !home.closest('dialog:not([open]), [hidden]');
}

/** The first home among `node`, if it is still on the page, and the siblings after it, or before it. */
function homeAmong(node: Node | null, sibling: 'nextSibling' | 'previousSibling'): HTMLElement | null {
  for (let candidate = node?.isConnected ? node : null; candidate; candidate = candidate[sibling]) {
    if (candidate instanceof HTMLElement && candidate.matches(HOME) && isShown(candidate)) return candidate;
  }
  return null;
}

/** Where the focus belongs, now that `lost`, which had it, has left the page as `records` say. */
function homeFor(lost: Element, records: readonly MutationRecord[]): HTMLElement | null {
  for (let part = topOf(lost); ;) {
    const record = records.findLast((r) => [...r.removedNodes].includes(part));
    if (!record) return null;
    const { target, nextSibling, previousSibling } = record;
    if (!target.isConnected) {
      // What it was in has left as well.
      part = topOf(target);
      continue;
    }
    // What replaced it, if anything, is now the first thing after what was
    // before it.
    const replacement =
      part instanceof Element && part.matches(HOME)
        ? (homeAmong(previousSibling?.nextSibling ?? nextSibling, 'nextSibling') ??
          homeAmong(nextSibling, 'nextSibling') ??
          homeAmong(previousSibling, 'previousSibling'))
        : null;
    if (replacement) return replacement;
    const around = target instanceof Element ? target.closest<HTMLElement>(HOME) : null;
    return around && isShown(around) ? around : null;
  }
}

/** Move the focus to `home`, or else to the open tab's panel. */
function focusHome(home: HTMLElement | null) {
  const target = home ?? document.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])');
  if (target) focusOnce(target);
}

/** Keeps the keyboard focus somewhere on the page, for as long as the component is on it. */
export function useKeepFocus(): void {
  useEffect(() => {
    // What has the focus, or had it until it left the page.
    let focused: Element | null = null;
    // What had it as each open dialog took it, or null if nothing did.
    const openers = new WeakMap<HTMLDialogElement, Element | null>();

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as Element;
      const dialog = target.closest('dialog');
      if (dialog && !openers.has(dialog)) openers.set(dialog, focused);
      focused = target;
    };
    // Browsers differ in whether they say that the focus has gone from
    // something that leaves the page, and those that do say so just before it
    // goes. So this waits to see whether it is still there, in which case the
    // user took the focus away themselves.
    const onFocusOut = (e: FocusEvent) => {
      const left = e.target as Element;
      queueMicrotask(() => {
        if (focused === left && left.isConnected && document.activeElement !== left) focused = null;
      });
    };

    const onClose = (e: Event) => {
      const dialog = e.target;
      if (!(dialog instanceof HTMLDialogElement)) return;
      const opener = openers.get(dialog);
      openers.delete(dialog);
      // One that is still there has the focus, unless it has been moved since.
      if (!opener || (opener.isConnected && isShown(opener))) return;
      // A dialog keeps the focus that it couldn't give back for as long as it is
      // still being animated away.
      const { activeElement } = document;
      if (!activeElement || activeElement === document.body || dialog.contains(activeElement)) focusHome(null);
    };

    const observer = new MutationObserver((records) => {
      if (!focused || focused.isConnected) return;
      const lost = focused;
      focused = null;
      if (document.activeElement && document.activeElement !== document.body) return;
      focusHome(homeFor(lost, records));
    });

    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    // The event doesn't bubble.
    document.addEventListener('close', onClose, { capture: true });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('close', onClose, { capture: true });
      observer.disconnect();
    };
  }, []);
}
