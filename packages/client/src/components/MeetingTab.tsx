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
 *
 * While the meeting is presented, a tab with a layout for a room shows that
 * instead (`stage`). Its contents then count as hidden, and so are there only
 * while they hold a draft, which presenting doesn't lose.
 *
 * The panel is a page of the app, with the padding that every page has, except
 * around a stage, which has its own (see `PageContent`).
 */

import type { ComponentProps, ReactNode } from 'react';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { TabDraftsProvider, useHasTabDrafts, useTabHidden } from '../contexts/TabDraftsContext.js';
import { TAB_LABELS, type Tab } from '../lib/meetingTabs.js';
import { TabBoundary } from './ErrorBoundary.js';
import { PageContent } from './ui/PageFrame.js';

interface MeetingTabProps extends Omit<ComponentProps<typeof PageContent>, 'id' | 'role' | 'hidden'> {
  tab: Tab;
  /** Whether another tab is shown. */
  hidden: boolean;
  /** The tab as a room sees it, while it is being presented (see PresentedStage). */
  stage?: ReactNode;
  children: ReactNode;
}

/** The panel of `tab`, with any other attributes for it, and its contents. */
export function MeetingTab({ tab, hidden, stage, layout, children, ...panel }: MeetingTabProps) {
  const staged = stage !== undefined;
  return (
    <PageContent
      id={`panel-${tab}`}
      role="tabpanel"
      aria-label={TAB_LABELS[tab]}
      hidden={hidden}
      layout={staged ? 'fill' : layout}
      {...panel}
    >
      {/* Before the contents, with which it can share element IDs (the now
          card's headings): a label refers to the first element with its ID. */}
      {staged && !hidden && <TabBoundary>{stage}</TabBoundary>}
      <TabDraftsProvider hidden={hidden || staged}>
        <TabContents staged={staged}>{children}</TabContents>
      </TabDraftsProvider>
    </PageContent>
  );
}

/** A tab's contents, while they should be there, out of sight while its stage is shown in their place. */
function TabContents({ staged, children }: { staged: boolean; children: ReactNode }) {
  const { meeting } = useMeetingState();
  const hidden = useTabHidden();
  const hasDrafts = useHasTabDrafts();
  if (!meeting || (hidden && !hasDrafts)) return null;
  // Always in this element, as moving in or out of it would lose the draft.
  // With `contents`, the panel lays them out as if it weren't there.
  return (
    <div hidden={staged} className="contents">
      <TabBoundary>{children}</TabBoundary>
    </div>
  );
}
