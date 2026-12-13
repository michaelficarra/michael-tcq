/**
 * Queue tab panel — displays the now card (the current agenda item, speaker,
 * topic, and who is up next; see NowCard), any pending poll requests, and
 * the speaker queue, grouped by type under headers, which chairs can reorder,
 * and participants their own entries. While no agenda
 * item is current, the card says where the meeting stands, and the queue is
 * left out until a Point of Order is in it.
 *
 * The controls for entering the queue and running the meeting — the entry
 * type buttons and, for chairs, the chair dock — sit in the meeting's footer
 * (see MeetingFooter), below every tab rather than this one alone. Restore
 * Queue, chosen there, opens this tab's restore panel through the handle the
 * panel gives its `ref` (`QueuePanelHandle`).
 *
 * In a wide window, an abbreviated agenda can be open beside all of that, with
 * its own scrolling (see `useAgendaBeside` and AgendaBeside).
 *
 * On a phone (see `usePhoneLayout`), once the now card has scrolled away, a
 * strip summarising it (`NowStrip`) is pinned over the top of the content.
 *
 * In presentation mode the tab is drawn for a projector instead: the now
 * card and the head of the queue (see PresentedQueue), large, with no
 * controls.
 */

import { useState, useCallback, useImperativeHandle, useMemo, useRef, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { meetingNotRunningReason, type LogEntry } from '@tcq/shared';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { useTabDraft } from '../contexts/TabDraftsContext.js';
import { TopicDraftsContext, type TopicDraft, type TopicDrafts } from '../contexts/TopicDraftsContext.js';
import type { AgendaBesideState } from '../hooks/useAgendaBeside.js';
import { useDragHandles } from '../hooks/useDragHandles.js';
import { useOutOfView } from '../hooks/useOutOfView.js';
import { usePhoneLayout } from '../hooks/usePhoneLayout.js';
import type { PollRequestGuard } from '../hooks/usePollRequestGuard.js';
import { AgendaBeside } from './AgendaBeside.js';
import { NowCard } from './NowCard.js';
import { NOW_STRIP_HEIGHT_PX, NowStrip } from './NowStrip.js';
import { PollRequests } from './PollRequests.js';
import { PresentedQueue } from './PresentedQueue.js';
import { RestoreQueueForm } from './RestoreQueueForm.js';
import { SpeakerQueueList } from './SpeakerQueueList.js';

/** What the meeting page can ask of the Queue tab from outside it. */
export interface QueuePanelHandle {
  /**
   * Open the restore panel with its textarea focused, ready for the paste.
   * The tab must already be showing, for the textarea to take focus.
   */
  openRestore: () => void;
}

interface QueuePanelProps {
  /** The meeting's one guard on the poll-request actions, for the Poll Requests section (see `PollRequests`). */
  pollRequestGuard: PollRequestGuard;
  /** The agenda beside the queue, or `null` while it can't be opened (see `useAgendaBeside`). */
  agendaBeside?: AgendaBesideState | null;
  /** The meeting's log, oldest first (see `useMeetingLog`), which the now card exports. */
  log: readonly LogEntry[];
  /**
   * Lay the tab out for a room to read off a projector, as presentation
   * mode does: the now card and the head of the queue, large, with no
   * controls.
   */
  presenting?: boolean;
  /** Receives the panel's handle (see `QueuePanelHandle`). */
  ref?: Ref<QueuePanelHandle>;
}

export function QueuePanel({ pollRequestGuard, agendaBeside = null, log, presenting = false, ref }: QueuePanelProps) {
  const { meeting } = useMeetingState();
  const isChair = useIsChair();
  // The tab laid out for a phone, which presentation mode replaces with its
  // stage, as it does the wider layout.
  const phoneTab = usePhoneLayout() && !presenting;
  const reorderable = useDragHandles();

  // The scrolling content, in which a phone watches for the now card to
  // scroll away, to show the now strip in its place.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const nowCardAway = useOutOfView(phoneTab ? scroller : null, '[data-now-card]', NOW_STRIP_HEIGHT_PX);

  // Set while no agenda item is current (pre-start or concluded), in which
  // state Point of Order is the only addable entry type — for everyone — and
  // Restore Queue is unavailable altogether. An empty queue is then left out.
  const notRunningReason = meeting && meetingNotRunningReason(meeting.current);

  // Memoised so that unrelated meeting-state changes (poll updates, current
  // speaker advances, etc.) don't break referential equality on the array
  // passed to memo'd SortableQueueEntry children. The reference only changes
  // when the queue itself changes (entry add/remove/edit/reorder).
  const queue = meeting?.queue;
  const queuedSpeakers = useMemo(
    () => (queue ? queue.orderedIds.map((id) => queue.entries[id]).filter(Boolean) : []),
    [queue],
  );

  // Whether the restore queue textarea is open, and what has been pasted into
  // it, which is kept here, as the form may not be shown (see below).
  const [showRestore, setShowRestore] = useState(false);
  const restoreTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [restoreText, setRestoreText] = useState('');
  // Cancelling closes the paste but keeps its text, to open again, so the
  // text keeps the tab rendered while hidden, as an open form would.
  useTabDraft(showRestore || restoreText !== '');

  // Restore Queue is chair-only and unavailable while no agenda item is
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

  // The topics being written, in the queue's rows and the now card, between
  // which an entry takes its editor. Kept here so that they outlive either.
  const [topicDrafts] = useState<TopicDrafts>(() => new Map<string, TopicDraft>());

  // The tab renders this only once the meeting has loaded (see MeetingTab).
  if (!meeting) return null;

  // In the tab's panel, which is a positioned flex row (see MeetingBody).
  return (
    <TopicDraftsContext value={topicDrafts}>
      {phoneTab && nowCardAway && <NowStrip />}
      {agendaBeside?.open && <AgendaBeside entries={agendaBeside.entries} onToggle={agendaBeside.toggle} />}

      {/* On a phone, the scroll padding keeps a row scrolled into view (as one
          being edited is) clear of the now strip, which may cover the top.
          Scrolling it down stows the phone's tab bar (see useStowOnScroll).
          It is `relative` so that it clips the entries' absolutely positioned
          (`sr-only`) text, which would otherwise hang below it and make the
          page's own scroller scroll too. */}
      <div
        ref={setScroller}
        data-tab-scroller=""
        className={
          presenting
            ? 'relative flex-1 min-w-0 overflow-hidden'
            : 'tcq-poll-card-room relative flex-1 min-w-0 overflow-y-auto p-4 sm:p-6 space-y-6 max-sm:scroll-pt-16'
        }
      >
        {presenting ? (
          // --- Presentation mode: the stage ---
          // What a room needs from a projector, at a size it can read: the
          // now card over the head of the queue, filling the screen (see
          // `.tcq-stage` in index.css). The running poll's dialog (see
          // MeetingBody) is drawn at the same scale.
          <div className="tcq-stage flex h-full flex-col gap-3 px-6 pt-4 pb-3">
            <NowCard log={log} presenting />
            <PresentedQueue entries={queuedSpeakers} />
          </div>
        ) : (
          <>
            <NowCard agendaBeside={agendaBeside} log={log} />

            <PollRequests requestGuard={pollRequestGuard} />

            {/* --- Speaker Queue Section --- */}
            {(queuedSpeakers.length > 0 || !notRunningReason) && (
              <section aria-labelledby="queue-heading">
                {/* Wraps on narrow screens rather than squeezing the buttons. */}
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-1">
                  <h2
                    id="queue-heading"
                    className="text-sm font-bold uppercase tracking-wider text-stone-700 dark:text-stone-300 select-none whitespace-nowrap"
                  >
                    Speaker Queue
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
                  <p className="text-stone-600 dark:text-stone-300 italic text-sm">The queue is empty.</p>
                ) : (
                  <SpeakerQueueList entries={queuedSpeakers} reorderable={reorderable} />
                )}
              </section>
            )}
          </>
        )}
      </div>
    </TopicDraftsContext>
  );
}
