/**
 * Queue tab panel — displays any points of order (see PointsOfOrder), the now
 * card (the current agenda item, speaker, topic, and who is up next; see
 * NowCard), any pending poll requests, and the speaker queue, grouped by type
 * under headers, which chairs can reorder, and participants their own entries.
 * While no agenda item is current, the now card says where the meeting stands,
 * and there is no queue.
 *
 * The controls for entering the queue and running the meeting — the entry
 * type buttons and, for chairs, the chair dock — sit in the meeting's footer
 * (see MeetingFooter), below every tab rather than this one alone. Restore
 * queue, chosen there, opens this tab's restore panel through the handle the
 * panel gives its `ref` (`QueuePanelHandle`).
 *
 * In a wide window, an abbreviated agenda can be open beside all of that, with
 * its own scrolling (see `useAgendaBeside` and AgendaBeside).
 *
 * Once the points of order have scrolled away, a line for each is pinned over
 * the top of the content (`PointOfOrderOverlay`). On a phone (see
 * `usePhoneLayout`), the now card has a strip that does the same (`NowStrip`),
 * below those.
 *
 * Presentation mode shows the now card and the head of the queue instead,
 * drawn for a projector (see MeetingBody).
 */

import { useState, useCallback, useImperativeHandle, useMemo, useRef, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { meetingNotRunningReason, type LogEntry } from '@tcq/shared';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { usePointsOfOrder } from '../contexts/PointsOfOrderContext.js';
import { useTabDraft, useTabHidden } from '../contexts/TabDraftsContext.js';
import type { AgendaBesideState } from '../hooks/useAgendaBeside.js';
import { useDragHandles } from '../hooks/useDragHandles.js';
import { useOutOfView } from '../hooks/useOutOfView.js';
import { usePhoneLayout } from '../hooks/usePhoneLayout.js';
import type { PollRequestGuard } from '../hooks/usePollRequestGuard.js';
import { sectionHeading } from './ui/headingStyles.js';
import { queuedEntries } from '../lib/queueLayout.js';
import { AgendaBeside } from './AgendaBeside.js';
import { NowCard } from './NowCard.js';
import { NOW_STRIP_HEIGHT_PX, NowStrip } from './NowStrip.js';
import { PageContent } from './ui/PageFrame.js';
import { emptyText } from './ui/textStyles.js';
import { PointOfOrderOverlay, pointOfOrderLinesHeight, PointsOfOrderCard } from './PointsOfOrder.js';
import { PollRequests } from './PollRequests.js';
import { RestoreQueueForm } from './RestoreQueueForm.js';
import { SpeakerQueueList } from './SpeakerQueueList.js';

/** The gap, in CSS pixels, between what is pinned over the top of the tab and a row scrolled into view. */
const PINNED_GAP_PX = 8;

/** Scroll the tab's content back up to its cards. */
function scrollToTop(scroller: HTMLElement) {
  scroller.scrollTop = 0;
}

/** What the meeting page can ask of the Queue tab from outside it. */
export interface QueuePanelHandle {
  /**
   * Open the restore panel with its textarea focused, ready for the paste.
   * The tab must already be showing, for the textarea to take focus.
   */
  openRestore: () => void;
}

interface QueuePanelProps {
  /** The meeting's one guard on the poll-request actions, for the Poll requests section (see `PollRequests`). */
  pollRequestGuard: PollRequestGuard;
  /** The agenda beside the queue, or `null` while it can't be opened (see `useAgendaBeside`). */
  agendaBeside?: AgendaBesideState | null;
  /** The meeting's log, oldest first (see `useMeetingLog`), which the now card exports. */
  log: readonly LogEntry[];
  /** Receives the panel's handle (see `QueuePanelHandle`). */
  ref?: Ref<QueuePanelHandle>;
}

export function QueuePanel({ pollRequestGuard, agendaBeside = null, log, ref }: QueuePanelProps) {
  const { meeting } = useMeetingState();
  const isChair = useIsChair();
  const phoneTab = usePhoneLayout();
  const reorderable = useDragHandles();

  // The scrolling content, watched for either card to scroll away, to pin what
  // stands in for it over the top. What is pinned is taller with each point of
  // order, so each card counts as away once it is under where that will be. The
  // points of order's is there only while there are some, and the tab is on
  // show, so it isn't watched until then.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const pointCount = usePointsOfOrder().points.length;
  const tabHidden = useTabHidden();
  const linesHeight = pointOfOrderLinesHeight(pointCount, phoneTab);
  const pointsAway = useOutOfView(
    pointCount > 0 && !tabHidden ? scroller : null,
    '[data-points-of-order]',
    linesHeight,
  );
  const nowCardAway = useOutOfView(phoneTab ? scroller : null, '[data-now-card]', linesHeight + NOW_STRIP_HEIGHT_PX);
  const mostPinned = linesHeight + (phoneTab ? NOW_STRIP_HEIGHT_PX : 0);

  // Set while no agenda item is current (pre-start, paused, or concluded), when
  // nothing can be queued, or restored to the queue, so the queue is left out.
  const notRunningReason = meeting && meetingNotRunningReason(meeting.current);

  // Memoised so that unrelated meeting-state changes (poll updates, current
  // speaker advances, etc.) don't break referential equality on the array
  // passed to memo'd SortableQueueEntry children. The reference only changes
  // when the queue itself changes (entry add/remove/edit/reorder).
  const queue = meeting?.queue;
  const queuedSpeakers = useMemo(() => (queue ? queuedEntries(queue) : []), [queue]);

  // Whether the restore queue textarea is open, and what has been pasted into
  // it, which is kept here, as the form may not be shown (see below).
  const [showRestore, setShowRestore] = useState(false);
  const restoreTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [restoreText, setRestoreText] = useState('');
  // Cancelling closes the paste but keeps its text, to open again, so the
  // text keeps the tab rendered while hidden, as an open form would.
  useTabDraft(showRestore || restoreText !== '');

  // Restore queue is chair-only and unavailable while no agenda item is
  // current. Deriving this (rather than clearing `showRestore`) means a panel
  // left open when the meeting concludes collapses on its own, and reappears
  // with its draft intact if a new item is activated.
  const restoreAvailable = isChair && !notRunningReason;
  const restoreOpen = showRestore && restoreAvailable;

  /**
   * Open the restore panel (from the chair dock's Queue menu) with its
   * textarea focused, ready for the paste. Focused here rather than on mount
   * so that the panel reappearing by itself when a new item is activated
   * doesn't steal focus.
   */
  const openRestore = useCallback(() => {
    flushSync(() => setShowRestore(true));
    restoreTextareaRef.current?.focus();
  }, []);
  useImperativeHandle(ref, () => ({ openRestore }), [openRestore]);

  // The tab renders this only once the meeting has loaded (see MeetingTab).
  if (!meeting) return null;

  // In the tab's panel, which is a positioned flex row (see MeetingBody).
  return (
    <>
      {agendaBeside?.open && <AgendaBeside entries={agendaBeside.entries} onToggle={agendaBeside.toggle} />}

      <div className="relative flex min-w-0 flex-1 flex-col">
        {scroller && (pointsAway || nowCardAway) && (
          <div
            // The cards that these repeat are still there to be read.
            aria-hidden="true"
            data-pinned=""
            className="absolute inset-x-0 top-0 z-10 shadow-sm"
            // Beside the scroll bar, where it takes up room.
            style={{ right: scroller.offsetWidth - scroller.clientWidth }}
          >
            {pointsAway && <PointOfOrderOverlay phone={phoneTab} onShowCard={() => scrollToTop(scroller)} />}
            {nowCardAway && <NowStrip />}
          </div>
        )}

        {/* The scroll padding keeps a row scrolled into view (as one being
          edited is) clear of whatever may be pinned over the top.
          Scrolling it down stows the phone's tab bar (see useStowOnScroll).
          It is `relative` so that it clips the entries' absolutely positioned
          (`sr-only`) text, which would otherwise hang below it and make the
          page's own scroller scroll too. */}
        <PageContent
          ref={setScroller}
          data-tab-scroller=""
          className="tcq-poll-card-room relative flex-1 min-h-0 overflow-y-auto space-y-6"
          style={{ scrollPaddingTop: mostPinned > 0 ? mostPinned + PINNED_GAP_PX : undefined }}
        >
          <PointsOfOrderCard />

          <NowCard agendaBeside={agendaBeside} log={log} />

          <PollRequests requestGuard={pollRequestGuard} />

          {/* --- Speaker queue section --- */}
          {!notRunningReason && (
            <section aria-labelledby="queue-heading" data-focus-home="">
              {/* Wraps on narrow screens rather than squeezing the buttons. */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-1">
                <h2 id="queue-heading" className={`whitespace-nowrap select-none ${sectionHeading}`}>
                  Speaker queue
                </h2>
                {queuedSpeakers.length > 0 && (
                  <span className="text-sm text-stone-500 dark:text-stone-400 tabular-nums whitespace-nowrap">
                    {queuedSpeakers.length} {queuedSpeakers.length === 1 ? 'entry' : 'entries'}
                  </span>
                )}
              </div>

              {/* Restore queue textarea — chairs only, opened from the chair dock's
                Queue menu. */}
              {restoreOpen && (
                <RestoreQueueForm
                  text={restoreText}
                  onTextChange={setRestoreText}
                  textareaRef={restoreTextareaRef}
                  onClose={() => setShowRestore(false)}
                />
              )}

              {queuedSpeakers.length === 0 && !restoreOpen ? (
                <p className={emptyText}>The queue is empty.</p>
              ) : (
                <SpeakerQueueList entries={queuedSpeakers} reorderable={reorderable} />
              )}
            </section>
          )}
        </PageContent>
      </div>
    </>
  );
}
