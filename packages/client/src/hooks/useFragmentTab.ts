/**
 * The tab a page shows, kept in the URL's fragment (`#queue`), so that a link
 * can open the page at a tab, and so that the browser's Back and Forward
 * buttons can move between tabs.
 */

import { useCallback, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { focusPanel, tabOfFragment } from '../lib/meetingTabs.js';

/** How a page keeps its tab in the URL (see `useFragmentTab`). */
export interface FragmentTabOptions<T extends string> {
  /** The page's tabs, which a fragment can name. */
  tabs: readonly T[];
  /**
   * The tabs that the viewer may see, if not all of them. While the fragment
   * names another, `fallback` is shown in its place.
   */
  available?: readonly T[];
  /**
   * The tab shown while the fragment names none, as when there is no fragment.
   * If this changes before a tab has been chosen, so does the tab shown.
   */
  fallback: T;
  /**
   * How choosing a tab is recorded: as a new history entry (`push`), so that
   * Back returns to the tab before, or in place of the current one
   * (`replace`).
   */
  history: 'push' | 'replace';
  /**
   * What a change of fragment to one that names no tab does: shows
   * `fallback`, or leaves the page as it is (`ignore`).
   */
  onUnknown: 'fallback' | 'ignore';
}

/**
 * Show the tab that the URL's fragment names, or else `fallback`, and follow
 * the fragment as it changes. Returns the tab shown, and the function that
 * shows another, recording it in the URL. The URL is otherwise left as it is,
 * so the page's URL stays as it was opened, unless the fragment changes to
 * name a tab that the viewer may not see, which is replaced by the tab shown.
 *
 * A fragment may name a place within a tab, as `#help/now` does (see
 * `tabOfFragment`). If the fragment takes someone to another tab while their
 * focus is in the tab's panel, or on something else that goes with the tab, as
 * the speaker strip does, it moves into the new tab's panel (see `focusPanel`).
 */
export function useFragmentTab<T extends string>({
  tabs,
  available = tabs,
  fallback,
  history,
  onUnknown,
}: FragmentTabOptions<T>): [T, (tab: T) => void] {
  // Undefined until there is one: the fragment named none as the page opened,
  // and none has been chosen since.
  const [chosen, setChosen] = useState(() => tabOf(tabs, window.location.hash));
  const wanted = chosen ?? fallback;
  // A tab that the viewer may not see, as when an admin is switched to
  // another user, gives way to the fallback, and is shown again if they can.
  const shown = available.includes(wanted) ? wanted : fallback;

  const select = useCallback(
    (tab: T) => {
      if (tab === wanted) return;
      setChosen(tab);
      const url = `#${tab}`;
      if (history === 'push') window.history.pushState(null, '', url);
      else window.history.replaceState(null, '', url);
    },
    [wanted, history],
  );

  useEffect(() => {
    function handleHashChange() {
      const named = tabOf(tabs, window.location.hash);
      if (named === undefined && onUnknown === 'ignore') return;
      let next = named ?? fallback;
      if (!available.includes(next)) {
        next = fallback;
        window.history.replaceState(null, '', `#${next}`);
      }
      if (next === shown) return;
      const focused = document.activeElement;
      const focusInPanel = focused?.closest('[role="tabpanel"]') != null;
      flushSync(() => setChosen(next));
      if (focusInPanel || focused?.isConnected === false) focusPanel(next, focused);
    }
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, [tabs, available, shown, fallback, onUnknown]);

  return [shown, select];
}

/** The one of `tabs` that a URL fragment names, if any. */
function tabOf<T extends string>(tabs: readonly T[], fragment: string): T | undefined {
  return tabs.find((tab) => tab === tabOfFragment(fragment));
}
