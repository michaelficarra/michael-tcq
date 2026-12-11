/**
 * One of the meeting's tabs: its panel, and the tab's contents inside it.
 *
 * Every tab's panel is always there, carrying the `hidden` attribute while
 * another tab is shown, which hides it both from view and from the
 * accessibility tree. Mounting panels as tabs were switched raced with
 * `getByRole('tabpanel', { name: 'Log' })` in Firefox CI (see the `log
 * updates in real time as events occur` e2e test).
 *
 * Its contents are there only while it is shown, so that a change to the
 * meeting redraws only the tab on show, and only once the meeting has
 * loaded. A hidden tab keeps its contents while they hold a draft (see
 * `TabDraftsContext`), and they can tell when it is shown again with
 * `useTabHidden`.
 */

import type { HTMLAttributes, ReactNode } from 'react';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { TabDraftsProvider, useHasTabDrafts, useTabHidden } from '../contexts/TabDraftsContext.js';
import { TAB_LABELS, type Tab } from '../lib/meetingTabs.js';
import { TabBoundary } from './ErrorBoundary.js';

interface MeetingTabProps extends Omit<HTMLAttributes<HTMLDivElement>, 'id' | 'role' | 'hidden'> {
  tab: Tab;
  /** Whether another tab is shown. */
  hidden: boolean;
  children: ReactNode;
}

/** The panel of `tab`, with any other attributes for it, and its contents. */
export function MeetingTab({ tab, hidden, children, ...panel }: MeetingTabProps) {
  return (
    <div id={`panel-${tab}`} role="tabpanel" aria-label={TAB_LABELS[tab]} hidden={hidden} {...panel}>
      <TabDraftsProvider hidden={hidden}>
        <TabContents>{children}</TabContents>
      </TabDraftsProvider>
    </div>
  );
}

/** A tab's contents, while they should be there. */
function TabContents({ children }: { children: ReactNode }) {
  const { meeting } = useMeetingState();
  const hidden = useTabHidden();
  const hasDrafts = useHasTabDrafts();
  if (!meeting || (hidden && !hasDrafts)) return null;
  return <TabBoundary>{children}</TabBoundary>;
}
