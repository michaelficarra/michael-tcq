/**
 * The meeting page's views, which the top bar's tabs (`NavBar`) and, on a
 * phone, the bottom tab bar (`BottomTabBar`) switch between. MeetingPage
 * keeps the current one in the URL's fragment (`#queue`).
 */

import type { MouseEvent } from 'react';

export type Tab = 'agenda' | 'queue' | 'log' | 'help';

/** Every view, in the order the tabs list them, which the 1–4 keys follow. */
export const TABS: readonly Tab[] = ['agenda', 'queue', 'log', 'help'];

/** The name of each view, as its tab shows it. */
export const TAB_LABELS: Record<Tab, string> = { agenda: 'Agenda', queue: 'Queue', log: 'Log', help: 'Help' };

/**
 * The click handler of a tab that links to its own fragment (`#queue`), which
 * a tab is so that a middle click or a modified click (Ctrl, Cmd, Shift, or
 * Alt) opens the view in a new browser tab or window. Those are left to the
 * browser; a middle click fires `auxclick`, not `click`, so never reaches
 * here. A plain click switches view in place.
 */
export function tabLinkClick(tab: Tab, onTabChange: (tab: Tab) => void) {
  return (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onTabChange(tab);
  };
}
