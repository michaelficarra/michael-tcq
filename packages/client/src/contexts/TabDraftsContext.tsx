/**
 * Keeps what a user has typed on one of the meeting's tabs while they look at
 * another.
 *
 * A hidden tab renders nothing, so that a change to the meeting redraws only
 * the tab on show. But a form's text lives in the form, and would go with it.
 * So each open form counts itself among its tab's drafts (`useTabDraft`,
 * which `useSubmission` calls for every form that sends something), and a
 * hidden tab with any drafts stays rendered, out of sight (`useHasTabDrafts`).
 * What it renders can tell when the tab is shown again with `useTabHidden`.
 */

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

/** Adds 1 to the tab's open forms, or takes 1 away. It never changes, so a form needn't render when the count does. */
const CountDraftContext = createContext<(change: 1 | -1) => void>(() => {});
const HasDraftsContext = createContext(false);
const HiddenContext = createContext(false);

/** Counts the open forms of the tab inside it, which is `hidden` or shown. */
export function TabDraftsProvider({ hidden, children }: { hidden: boolean; children: ReactNode }) {
  const [drafts, setDrafts] = useState(0);
  const count = useCallback((change: 1 | -1) => setDrafts((n) => n + change), []);
  return (
    <CountDraftContext value={count}>
      <HasDraftsContext value={drafts > 0}>
        <HiddenContext value={hidden}>{children}</HiddenContext>
      </HasDraftsContext>
    </CountDraftContext>
  );
}

/** Keeps the tab this is in rendered for as long as `open`. Does nothing outside a tab. */
// eslint-disable-next-line react-refresh/only-export-components
export function useTabDraft(open: boolean): void {
  const count = useContext(CountDraftContext);
  useEffect(() => {
    if (!open) return;
    count(1);
    return () => count(-1);
  }, [open, count]);
}

/** Whether the tab this is in has a form open, so must stay rendered while hidden. */
// eslint-disable-next-line react-refresh/only-export-components
export function useHasTabDrafts(): boolean {
  return useContext(HasDraftsContext);
}

/**
 * Whether the tab this is in is hidden: what it renders is there while it is
 * only if that holds a draft. False outside a tab.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function useTabHidden(): boolean {
  return useContext(HiddenContext);
}
