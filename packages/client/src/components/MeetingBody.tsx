/**
 * The meeting page below its top bar, once the meeting has loaded: the four
 * tab panels in the page's scroller, any points of order and whoever is speaking
 * above every tab but Queue (see TopStrips), the footer below whichever tab is
 * open (see MeetingFooter), and the dialogs the panels and the footer share.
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
 * - The running poll, which opens for everyone as it starts, on whichever tab
 *   is open, and which the footer's bar brings back once hidden. On wider
 *   screens it is a card beside the tab's content, which stays in use (see
 *   PollCard). A phone has no room beside the content, and a room watching a
 *   projector needs the poll large, so there it is a modal dialog. Either
 *   stays for a while once the poll closes, with its results, for whoever
 *   still had it open.
 * - The meeting's one poll-request guard (`usePollRequestGuard`), whose
 *   cooldown locks the Queue tab while its Poll Requests section shifts the
 *   layout, and the footer with it while that tab is open (on another tab,
 *   nothing shifts).
 * - The meeting's log, which the Log tab shows, the Agenda tab links its
 *   finished items to, and the Queue tab's now card exports once the meeting
 *   has concluded. It is fetched here so that it is fetched once.
 * - Restore Queue: the dock's menu item opens the Queue tab, then its
 *   restore panel (see `QueuePanelHandle`).
 * - The points of order, which the Queue tab has in a card and the others have
 *   above them, and the raiser's field for the reason, which moves between
 *   those as they change tab (see `PointsOfOrderContext`). When somebody else's
 *   comes or goes, every tab moves, so a cooldown holds whichever is open, but
 *   not the footer, which stays where it is.
 * - The drafts of the queue topics and reasons being written (see
 *   `TopicDraftsContext`), and the sheet that phones write those in, and
 *   whatever else is edited on a tab (see `FormSheet`).
 *
 * In presentation mode, the Agenda and Queue tabs show stages drawn for a
 * projector in place of their usual contents (see PresentedStage).
 */

import {
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { flushSync } from 'react-dom';
import { meetingNotRunningReason, queueBlockReason, type QueueEntryType } from '@tcq/shared';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import { PointsOfOrderProvider, usePointsOfOrder } from '../contexts/PointsOfOrderContext.js';
import { TopicDraftsContext, type TopicDraft, type TopicDrafts } from '../contexts/TopicDraftsContext.js';
import { useActionPause } from '../hooks/useActionPause.js';
import type { AgendaBesideState } from '../hooks/useAgendaBeside.js';
import { Countdown } from '../hooks/useCountdown.js';
import { useInteractionLock } from '../hooks/useInteractionLock.js';
import { useMeetingLog } from '../hooks/useMeetingLog.js';
import { UNDO_TOAST_MS, type NextSpeaker } from '../hooks/useNextSpeaker.js';
import { usePhoneLayout } from '../hooks/usePhoneLayout.js';
import { POLL_REQUEST_COOLDOWN_REASON, usePollRequestGuard } from '../hooks/usePollRequestGuard.js';
import { usePublishedHeight } from '../hooks/usePublishedHeight.js';
import type { AddableType } from '../lib/addable.js';
import { finishedItemIds } from '../lib/logSections.js';
import { focusPanel, type Tab } from '../lib/meetingTabs.js';
import { STOP_RUNNING_POLL_REASON } from '../lib/poll.js';
import { Dialog } from './Dialog.js';
import { AgendaPanel } from './AgendaPanel.js';
import { FormSheetProvider } from './FormSheet.js';
import { HelpPanel } from './HelpPanel.js';
import { LazyPollSetup } from './LazyPollSetup.js';
import { LogPanel } from './LogPanel.js';
import { MeetingFooter } from './MeetingFooter.js';
import { MeetingTab } from './MeetingTab.js';
import { NowCard } from './NowCard.js';
import { SpeakerStrip } from './NowStrip.js';
import { PointOfOrderLines, PointOfOrderStatus, PointsOfOrderCard } from './PointsOfOrder.js';
import { PollCard } from './PollCard.js';
import { PollReactions } from './PollReactions.js';
import { PresentedAgenda } from './PresentedAgenda.js';
import { PresentedQueue } from './PresentedQueue.js';
import { PresentedStage } from './PresentedStage.js';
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
  /** Add a queue entry with placeholder text and trigger auto-edit (see MeetingPage). */
  onAddEntry: (type: QueueEntryType) => void;
  /** Raise a point of order, and let the user write its reason (see MeetingPage). */
  onRaisePointOfOrder: () => void;
  /** Add one of the user's saved topics, finished, at its priority (see MeetingPage). */
  onSavedTopic: (text: string, type: AddableType) => void;
}

export function MeetingBody(props: MeetingBodyProps) {
  const phone = usePhoneLayout();
  const [topicDrafts] = useState<TopicDrafts>(() => new Map<string, TopicDraft>());
  return (
    <TopicDraftsContext value={topicDrafts}>
      <FormSheetProvider enabled={phone}>
        <PointsOfOrderProvider presenting={props.presenting}>
          <MeetingBodyContents {...props} phone={phone} />
        </PointsOfOrderProvider>
      </FormSheetProvider>
    </TopicDraftsContext>
  );
}

/**
 * What is above every tab but Queue, in a row of the page of its own: any points
 * of order, then whoever is speaking. While there is neither, it has no height, and
 * its shadow nothing to show.
 */
function TopStrips({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  usePublishedHeight(ref, '--tcq-top-strips-height');
  return (
    <div ref={ref} className="relative z-10 shrink-0 bg-white shadow-sm dark:bg-stone-900">
      {children}
    </div>
  );
}

function MeetingBodyContents({
  phone,
  activeTab,
  onTabChange,
  presenting,
  agendaBeside = null,
  nextSpeaker,
  onAddEntry,
  onRaisePointOfOrder,
  onSavedTopic,
}: MeetingBodyProps & { phone: boolean }) {
  const { meeting, closedPoll } = useMeetingState();
  const isChair = useIsChair();
  const pollRequestGuard = usePollRequestGuard();
  // Single action-taking cooldown for the whole Queue tab. When the Poll
  // Requests section changes by someone else's hand, everything below it
  // moves, and any interactive element could end up under the cursor — so
  // rather than locking a hand-picked set of controls, swallow every
  // activation on the panel for the cooldown (see `useInteractionLock`).
  const lockReason = pollRequestGuard.coolingDown ? POLL_REQUEST_COOLDOWN_REASON : undefined;
  const { lockProps: queueLock, hint: queueLockHint } = useInteractionLock(lockReason);
  // The same for all of the tabs, which a point of order moves.
  const { lockProps: tabsLock, hint: tabsLockHint } = useInteractionLock(usePointsOfOrder().cooldownReason);
  const queuePanelRef = useRef<QueuePanelHandle>(null);
  // The log is fetched separately from the realtime state to keep broadcasts
  // small, and refetched whenever the server says it has grown.
  const { entries: log, status: logStatus } = useMeetingLog(meeting?.id);
  const loggedItemIds = useMemo(() => finishedItemIds(log), [log]);

  // The tabs that scroll in `<main>` share its scroll position, so a tab would
  // otherwise open as far down as the last one was. A layout effect, so that
  // it runs before the effects in which a tab scrolls itself as it opens, to
  // the current agenda item or to the section that the URL names.
  const mainRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    mainRef.current!.scrollTop = 0;
  }, [activeTab]);

  // Whether the poll setup form is open. Chairs use it to start a poll;
  // everyone else uses the same form to *request* one, so the dialog's label
  // and the submit action follow `isChair`.
  const [showPollSetup, setShowPollSetup] = useState(false);
  const openPollSetup = useCallback(() => setShowPollSetup(true), []);
  const pollSetupMode: 'start' | 'request' = isChair ? 'start' : 'request';
  // Any of these can happen while the form is open: another chair starts a poll,
  // or pauses or concludes the meeting, or the queue closes. The server would
  // then refuse it, so its submit button says why instead.
  const startBlockReason = meeting?.poll
    ? STOP_RUNNING_POLL_REASON
    : meeting
      ? meetingNotRunningReason(meeting.current)
      : undefined;
  const requestBlockReason = meeting ? queueBlockReason(meeting, isChair) : undefined;

  // The start time of the latest poll if this viewer has put it away: hidden
  // it while it ran, or closed its results, which its countdown does for them
  // if they don't. Each poll has its own start time, so the next poll opens
  // for everyone, even for someone who hid the last one.
  const [hiddenPollStart, setHiddenPollStart] = useState<string | null>(null);
  const runningPoll = meeting?.poll;
  const latestPoll = runningPoll ?? closedPoll;
  const pollShown = latestPoll !== null && latestPoll.startTime !== hiddenPollStart;
  const showPoll = () => setHiddenPollStart(null);
  const hidePoll = () => setHiddenPollStart(latestPoll?.startTime ?? null);

  // A closed poll stays for as long as a chair has to undo Next Speaker from its
  // toast. The time is kept here, as the poll is drawn afresh if the meeting is
  // presented, or the window narrows to a phone's width, meanwhile.
  const [closing, setClosing] = useState(() => ({ poll: closedPoll, countdown: new Countdown(UNDO_TOAST_MS) }));
  // Adjusted while rendering.
  if (closing.poll !== closedPoll) setClosing({ poll: closedPoll, countdown: new Countdown(UNDO_TOAST_MS) });

  // A poll opens by itself, over whatever this viewer may be about to press, so
  // it takes no votes until they have had a moment to see it. One that they
  // bring back themselves takes them at once.
  const { coolingDown: votesHeld, coolDown: holdVotes } = useActionPause();
  const runningPollStart = runningPoll?.startTime;
  useLayoutEffect(() => {
    if (runningPollStart !== undefined) holdVotes();
  }, [runningPollStart, holdVotes]);

  const pollAsCard = !phone && !presenting;
  const pollTitleRef = useRef<HTMLHeadingElement>(null);
  const voteRef = useRef<HTMLButtonElement>(null);
  const beforePollRef = useRef<HTMLElement>(null);
  /**
   * Show or hide the poll's card, which its bar gives way to and replaces.
   * Either takes away the button that was pressed, so if focus goes with it,
   * what arrives in its place takes it over. Nothing replaces the card of a
   * poll that has closed, so focus goes back to where it was before the card,
   * unless it had already left: that card also goes by itself, when its viewer
   * may be doing something else.
   */
  const swapCardAndBar = (showOrHide: () => void, arrivingRef: RefObject<HTMLElement | null>) => {
    const hadFocus = document.activeElement !== document.body;
    flushSync(showOrHide);
    if (document.activeElement !== document.body) return;
    if (arrivingRef.current) arrivingRef.current.focus();
    else if (hadFocus) beforePollRef.current?.focus({ preventScroll: true });
  };

  /** Open the Log in place of a closed poll, whose link to it goes with the poll, and take the focus there. */
  const openLogFromPoll = () => {
    const link = document.activeElement;
    flushSync(() => {
      hidePoll();
      onTabChange('log');
    });
    focusPanel('log', link);
  };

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
      <PointOfOrderStatus />
      {/* The Queue tab has cards that say more, and so, while presenting, does the Agenda tab. */}
      {activeTab !== 'queue' && !(presenting && activeTab === 'agenda') && (
        <TopStrips>
          <PointOfOrderLines phone={phone} presenting={presenting} />
          {!presenting && <SpeakerStrip />}
        </TopStrips>
      )}

      {/*
        Every tab but Queue, which scrolls within its panel, scrolls here.
        Scrolling either down stows the phone's tab bar (see useStowOnScroll).
      */}
      <main
        ref={mainRef}
        data-tab-scroller=""
        className="flex-1 overflow-y-auto min-h-0 print:overflow-visible"
        {...tabsLock}
      >
        <MeetingTab
          tab="agenda"
          hidden={activeTab !== 'agenda'}
          stage={presenting ? <PresentedAgenda /> : undefined}
          // The stage fills the page's scroller, and scrolls within itself.
          className={presenting ? 'h-full' : 'tcq-poll-card-room p-4 sm:p-6'}
        >
          <AgendaPanel loggedItemIds={loggedItemIds} />
        </MeetingTab>
        <MeetingTab
          tab="queue"
          hidden={activeTab !== 'queue'}
          // What a room needs of the queue: what is happening now, and who is
          // to come.
          stage={
            presenting ? (
              <PresentedStage>
                <PointsOfOrderCard presenting />
                <NowCard log={log} presenting />
                <PresentedQueue />
              </PresentedStage>
            ) : undefined
          }
          // Exactly as tall as the page's scroller, so the panel scrolls its
          // own content in an inner element, beside which the agenda scrolls
          // on its own, and over the top of which the now strip is positioned
          // (hence `relative`) without scrolling away with it.
          className="relative h-full flex"
          {...queueLock}
        >
          <QueuePanel ref={queuePanelRef} agendaBeside={agendaBeside} log={log} pollRequestGuard={pollRequestGuard} />
          {queueLockHint}
        </MeetingTab>
        {/* As wide as the minutes, and with the contents list beside them, as wide as both, the gap between them, and
            the padding. Below `lg`, the list is in a dialog instead, which opening mustn't widen the minutes. */}
        <MeetingTab
          tab="log"
          hidden={activeTab !== 'log'}
          className="tcq-poll-card-room mx-auto max-w-3xl p-4 lg:has-[nav]:max-w-[68.5rem] sm:p-6 print:max-w-none! print:p-0"
        >
          <LogPanel log={log} status={logStatus} presenting={presenting} />
        </MeetingTab>
        <MeetingTab
          tab="help"
          hidden={activeTab !== 'help'}
          className="tcq-poll-card-room p-4 sm:p-6 max-w-3xl mx-auto"
        >
          <HelpPanel showChairHelp={isChair} />
        </MeetingTab>
      </main>
      {tabsLockHint}

      {pollAsCard && (
        <PollCard
          open={pollShown}
          onHide={() => swapCardAndBar(hidePoll, voteRef)}
          onOpenLog={openLogFromPoll}
          countdown={closing.countdown}
          votesHeld={votesHeld}
          titleRef={pollTitleRef}
          cameFromRef={beforePollRef}
        />
      )}

      <MeetingFooter
        presenting={presenting}
        lockReason={activeTab === 'queue' ? lockReason : undefined}
        nextSpeaker={nextSpeaker}
        onAddEntry={onAddEntry}
        onRaisePointOfOrder={onRaisePointOfOrder}
        onSavedTopic={onSavedTopic}
        pollCardOpen={pollAsCard && pollShown}
        onShowPoll={pollAsCard ? () => swapCardAndBar(showPoll, pollTitleRef) : showPoll}
        voteRef={voteRef}
        onSetUpPoll={openPollSetup}
        onOpenRestore={openRestore}
      />

      {/* Poll setup modal — "Create poll" for chairs, "Request poll" for
          participants */}
      <Dialog
        open={showPollSetup}
        onClose={() => setShowPollSetup(false)}
        label={pollSetupMode === 'request' ? 'Request poll' : 'Create poll'}
        size="md"
        padding=""
      >
        <Suspense fallback={<div className="p-6 text-stone-600 dark:text-stone-400">Loading&hellip;</div>}>
          <LazyPollSetup
            mode={pollSetupMode}
            submitDisabledReason={pollSetupMode === 'start' ? startBlockReason : requestBlockReason}
            onCancel={() => setShowPollSetup(false)}
            onSubmitted={() => setShowPollSetup(false)}
          />
        </Suspense>
      </Dialog>

      {/* The poll's modal, in place of the card: a sheet along the bottom
          edge on phones (.tcq-sheet), and centred in presentation mode.
          While open it is a flex column of limited height, in which
          PollReactions scrolls its options. The dialog scrolls as a whole
          only in a window too short even for that. */}
      {!pollAsCard && (
        <Dialog
          open={pollShown}
          onClose={hidePoll}
          label={runningPoll ? 'Active poll' : 'Closed poll'}
          size="xl"
          padding=""
          // In presentation mode the poll is a stage of its own, drawn at the
          // scale of the presented tabs so the room can read it.
          className={`tcq-sheet flex-col open:flex ${presenting ? 'tcq-stage' : ''}`}
        >
          <PollReactions
            onHide={hidePoll}
            onOpenLog={openLogFromPoll}
            countdown={closing.countdown}
            votesHeld={votesHeld}
          />
        </Dialog>
      )}
    </>
  );
}
