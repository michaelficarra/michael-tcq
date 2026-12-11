/**
 * The meeting page below its top bar, once the meeting has loaded: the four
 * tab panels in the page's scroller, the footer below whichever tab is open
 * (see MeetingFooter), and the dialogs the two share.
 *
 * The footer — the running poll's bar, the entry type buttons, and the chair
 * dock — is on every tab, so a participant can queue and a chair can run the
 * meeting from the Agenda, Log, or Help tab too. What its controls open
 * therefore can't live in the Queue tab, whose panel renders nothing while
 * hidden. This component holds what the panels and the footer share:
 *
 * - The poll setup form, which the entry buttons' Request Poll and the dock's
 *   Create Poll both open. It starts a poll for a chair and requests one for
 *   anyone else (see PollSetup's `mode`).
 * - The running poll's dialog, which opens for everyone as a poll starts,
 *   over whichever tab is open, and which the footer's bar brings back once
 *   hidden.
 * - The meeting's one poll-request guard (`usePollRequestGuard`), whose
 *   cooldown locks the Queue tab while its Poll Requests section shifts the
 *   layout, and the footer with it while that tab is open (on another tab,
 *   nothing shifts).
 * - The meeting's log, which the Log tab shows, the Agenda tab links its
 *   finished items to, and the Queue tab's now card exports once the meeting
 *   has concluded. It is fetched here so that it is fetched once.
 * - Restore Queue: the dock's menu item opens the Queue tab, then its
 *   restore panel (see `QueuePanelHandle`).
 */

import { Suspense, useCallback, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { queueBlockReason, type QueueEntryType } from '@tcq/shared';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import type { AgendaBesideState } from '../hooks/useAgendaBeside.js';
import { useMeetingLog } from '../hooks/useMeetingLog.js';
import { useNativeDialog } from '../hooks/useNativeDialog.js';
import type { NextSpeaker } from '../hooks/useNextSpeaker.js';
import { usePollRequestGuard } from '../hooks/usePollRequestGuard.js';
import { finishedItemIds } from '../lib/logSections.js';
import type { Tab } from '../lib/meetingTabs.js';
import { STOP_RUNNING_POLL_REASON } from '../lib/poll.js';
import { AgendaPanel } from './AgendaPanel.js';
import { TabBoundary } from './ErrorBoundary.js';
import { HelpPanel } from './HelpPanel.js';
import { LazyPollSetup } from './LazyPollSetup.js';
import { LogPanel } from './LogPanel.js';
import { MeetingFooter } from './MeetingFooter.js';
import { PollReactions } from './PollReactions.js';
import { QueuePanel, type QueuePanelHandle } from './QueuePanel.js';

interface MeetingBodyProps {
  /** The tab on show. */
  activeTab: Tab;
  /** Switch tab, as the tab bars do. */
  onTabChange: (tab: Tab) => void;
  /** Lay the page out for a projector (presentation mode). */
  presenting: boolean;
  /** The agenda beside the queue, or `null` while it can't be opened (see `useAgendaBeside`). */
  agendaBeside?: AgendaBesideState | null;
  /** Advancing to the next speaker, which the page shares between the chair dock and its shortcuts. */
  nextSpeaker: NextSpeaker;
  /** ID of a newly added queue entry that should open in edit mode. */
  autoEditEntryId: string | null;
  /** Add a queue entry with placeholder text and trigger auto-edit (see MeetingPage). */
  onAddEntry: (type: QueueEntryType) => void;
  /** Add one of the user's saved topics, finished, at its priority (see MeetingPage). */
  onSavedTopic: (text: string, type: QueueEntryType) => void;
  /** Called when the auto-edit has been consumed by the entry component. */
  onAutoEditConsumed: () => void;
}

export function MeetingBody({
  activeTab,
  onTabChange,
  presenting,
  agendaBeside = null,
  nextSpeaker,
  autoEditEntryId,
  onAddEntry,
  onSavedTopic,
  onAutoEditConsumed,
}: MeetingBodyProps) {
  const { meeting } = useMeetingState();
  const isChair = useIsChair();
  const pollRequestGuard = usePollRequestGuard();
  const queuePanelRef = useRef<QueuePanelHandle>(null);
  // The log is fetched separately from the realtime state to keep broadcasts
  // small, and refetched whenever the server says it has grown.
  const { entries: log } = useMeetingLog(meeting?.id);
  const loggedItemIds = useMemo(() => finishedItemIds(log), [log]);

  // Whether the poll setup form is open. Chairs use it to start a poll;
  // everyone else uses the same form to *request* one, so the dialog's label
  // and the submit action follow `isChair`.
  const [showPollSetup, setShowPollSetup] = useState(false);
  const openPollSetup = useCallback(() => setShowPollSetup(true), []);
  const pollSetupMode: 'start' | 'request' = isChair ? 'start' : 'request';
  // Either can happen while the form is open: another chair starts a poll, or
  // the queue closes. The server would then refuse it, so its submit button
  // says why instead.
  const startBlockReason = meeting?.poll && STOP_RUNNING_POLL_REASON;
  const requestBlockReason = meeting ? queueBlockReason(meeting, isChair) : undefined;
  const { dialogRef: pollSetupDialogRef, renderContents: showPollSetupContents } = useNativeDialog(showPollSetup, () =>
    setShowPollSetup(false),
  );

  // The start time of the running poll if this viewer has hidden it. Each
  // poll has its own start time, so the next poll opens for everyone, even
  // for someone who hid the last one.
  const [hiddenPollStart, setHiddenPollStart] = useState<string | null>(null);
  const runningPoll = meeting?.poll;
  const pollShown = runningPoll !== undefined && runningPoll.startTime !== hiddenPollStart;
  const showPoll = useCallback(() => setHiddenPollStart(null), []);
  // The dialog closes when the server stops the poll as well as when the
  // viewer hides it, so hiding notes the poll that is still running, if any.
  const hidePoll = () => setHiddenPollStart(runningPoll?.startTime ?? null);
  const { dialogRef: activePollDialogRef, renderContents: showActivePollContents } = useNativeDialog(
    pollShown,
    hidePoll,
  );

  /**
   * Open the Queue tab's restore panel, from the chair dock on any tab. The
   * tab is shown first, synchronously, so that its textarea is there to take
   * focus.
   */
  const openRestore = useCallback(() => {
    flushSync(() => onTabChange('queue'));
    queuePanelRef.current?.openRestore();
  }, [onTabChange]);

  return (
    <>
      {/*
        All four tab panels are always rendered; the inactive ones carry the
        `hidden` attribute, which both visually hides them and excludes them
        from the accessibility tree. Rendering them unconditionally avoids a
        mount/unmount race on tab switch that caused `getByRole('tabpanel',
        { name: 'Log' })` to intermittently fail to resolve in Firefox CI —
        see the `log updates in real time as events occur` e2e test.

        Every tab but Queue, which scrolls within its panel, scrolls here.
        Scrolling either down stows the phone's tab bar (see useStowOnScroll).
      */}
      <main data-tab-scroller="" className="flex-1 overflow-y-auto min-h-0">
        <TabBoundary tab="agenda" hidden={activeTab !== 'agenda'}>
          <AgendaPanel hidden={activeTab !== 'agenda'} loggedItemIds={loggedItemIds} />
        </TabBoundary>
        <TabBoundary tab="queue" hidden={activeTab !== 'queue'}>
          <QueuePanel
            ref={queuePanelRef}
            hidden={activeTab !== 'queue'}
            presenting={presenting}
            agendaBeside={agendaBeside}
            log={log}
            autoEditEntryId={autoEditEntryId}
            onAutoEditConsumed={onAutoEditConsumed}
            pollRequestGuard={pollRequestGuard}
          />
        </TabBoundary>
        <TabBoundary tab="log" hidden={activeTab !== 'log'}>
          <LogPanel hidden={activeTab !== 'log'} log={log} />
        </TabBoundary>
        <TabBoundary tab="help" hidden={activeTab !== 'help'}>
          <HelpPanel hidden={activeTab !== 'help'} showChairHelp={isChair} />
        </TabBoundary>
      </main>

      <MeetingFooter
        presenting={presenting}
        locked={activeTab === 'queue' && pollRequestGuard.coolingDown}
        nextSpeaker={nextSpeaker}
        onAddEntry={onAddEntry}
        onSavedTopic={onSavedTopic}
        onShowPoll={showPoll}
        onSetUpPoll={openPollSetup}
        onOpenRestore={openRestore}
      />

      {/* Poll setup modal — "Create poll" for chairs, "Request poll" for
          participants */}
      <dialog
        ref={pollSetupDialogRef}
        aria-label={pollSetupMode === 'request' ? 'Request poll' : 'Create poll'}
        className="tcq-dialog w-[min(28rem,calc(100vw-2rem))] max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-lg
                   border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-left
                   shadow-lg dark:shadow-stone-950/50"
      >
        {showPollSetupContents && (
          <Suspense fallback={<div className="p-6 text-stone-600 dark:text-stone-400">Loading&hellip;</div>}>
            <LazyPollSetup
              mode={pollSetupMode}
              submitDisabledReason={pollSetupMode === 'start' ? startBlockReason : requestBlockReason}
              onCancel={() => setShowPollSetup(false)}
              onSubmitted={() => setShowPollSetup(false)}
            />
          </Suspense>
        )}
      </dialog>

      {/* Active poll modal — opens for everyone as a poll starts, centred
          on wider screens and a sheet along the bottom edge on phones
          (.tcq-sheet). Each viewer can hide it until they choose to vote.
          While open it is a flex column of limited height, in which
          PollReactions scrolls its options. The dialog scrolls as a whole
          only in a window too short even for that. */}
      <dialog
        ref={activePollDialogRef}
        aria-label="Active poll"
        // In presentation mode the poll is a stage of its own, drawn at the
        // scale of the Queue tab's stage so the room can read it; its width
        // is on the spacing scale (36rem elsewhere) to grow with it.
        className={`tcq-dialog tcq-sheet w-[min(calc(var(--spacing)*144),calc(100vw-2rem))] max-h-[calc(100dvh-6rem)]
                   flex-col overflow-y-auto rounded-lg border border-stone-200 dark:border-stone-700 bg-white
                   dark:bg-stone-900 text-left shadow-lg open:flex dark:shadow-stone-950/50 ${presenting ? 'tcq-stage' : ''}`}
      >
        {showActivePollContents && <PollReactions onHide={hidePoll} />}
      </dialog>
    </>
  );
}
