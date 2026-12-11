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
 * The tab a URL fragment names, with or without its `#`: all of it up to any
 * `/`, after which a fragment names a place within the tab, as `#help/now`
 * names a section of the Help tab's guide and `#log/<agenda item id>` an
 * item's section of the Log. Both the meeting page and the home page read
 * their tab this way. The result may name no tab at all.
 */
export function tabOfFragment(fragment: string): string {
  return fragment.replace(/^#/, '').split('/', 1)[0];
}

/**
 * The click handler of a tab that links to its own fragment (`#queue`), which
 * a tab is so that a middle click or a modified click (Ctrl, Cmd, Shift, or
 * Alt) opens the view in a new browser tab or window. Those are left to the
 * browser; a middle click fires `auxclick`, not `click`, so never reaches
 * here. A plain click switches view in place.
 */
export function tabLinkClick<T extends string>(tab: T, onTabChange: (tab: T) => void) {
  return (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onTabChange(tab);
  };
}

/**
 * Move the focus into a tab's panel, for someone whose focus was in the panel
 * that it has just replaced, as when they follow a link to the other tab, or
 * go back. Reading and tabbing then carry on from the start of the panel,
 * unless the tab has put the focus somewhere in it itself, as the Log does for
 * a section that the URL names.
 *
 * The panel can take the focus only this once. If it always could, clicking
 * any text in it would focus it, and the arrow keys would then scroll what the
 * panel is in, rather than the part of the Queue tab that was clicked.
 */
export function focusPanel(tab: string) {
  const panel = document.getElementById(`panel-${tab}`);
  if (!panel || panel.contains(document.activeElement)) return;
  panel.tabIndex = -1;
  panel.focus({ preventScroll: true });
  panel.addEventListener('blur', () => panel.removeAttribute('tabindex'), { once: true });
}
