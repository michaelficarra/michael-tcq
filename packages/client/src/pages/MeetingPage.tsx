/**
 * Meeting page — the main view when a user has joined a meeting.
 *
 * Connects to the server via Socket.IO, receives meeting state, and
 * renders the nav bar over the meeting's tabs and the footer below them (see
 * MeetingBody). A link to no meeting shows MeetingNotFound instead, and any
 * other join failure, such as having too many tabs open, a full-page error;
 * non-fatal in-meeting errors surface as transient toasts via useToast.
 * Registers keyboard shortcuts for common actions, which work on every tab.
 */

import { useState, useMemo, useCallback, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import type { QueueEntryType } from '@tcq/shared';
import {
  canonicalMeetingId,
  meetingConcluded,
  userKey,
  MEETING_NOT_FOUND_ERROR,
  POINT_OF_ORDER_LABEL,
  QUEUE_ENTRY_LABELS,
} from '@tcq/shared';
import { MeetingProvider, useIsChair, useMeetingDispatch, useMeetingState } from '../contexts/MeetingContext.js';
import { SocketContext, useSocket } from '../contexts/SocketContext.js';
import { useAuth } from '../contexts/AuthContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { useSocketConnection } from '../hooks/useSocketConnection.js';
import { type Shortcut } from '../hooks/useKeyboardShortcuts.js';
import { useMeetingNotifications } from '../hooks/useMeetingNotifications.js';
import { useAgendaBeside } from '../hooks/useAgendaBeside.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useFragmentTab } from '../hooks/useFragmentTab.js';
import { useKeepFocus } from '../hooks/useKeepFocus.js';
import { useNextSpeaker } from '../hooks/useNextSpeaker.js';
import { usePhoneLayout } from '../hooks/usePhoneLayout.js';
import { usePresentationMode } from '../hooks/usePresentationMode.js';
import { useSubmission } from '../hooks/useSubmission.js';
import type { AddableType } from '../lib/addable.js';
import { ask } from '../lib/ask.js';
import { entryTypeBlockReason } from '../lib/entryTypeBlock.js';
import { TABS } from '../lib/meetingTabs.js';
import {
  AGENDA_SHORTCUT_KEY,
  NEXT_SPEAKER_SHORTCUT_KEY,
  POINT_OF_ORDER_SHORTCUT_KEY,
  PRESENT_SHORTCUT_KEY,
  QUEUE_ENTRY_SHORTCUT_KEYS,
  UNDO_NEXT_SPEAKER_SHORTCUT_KEY,
} from '../lib/shortcutKeys.js';
import { NavBar } from '../components/NavBar.js';
import { BottomTabBar } from '../components/BottomTabBar.js';
import { ShareMeetingDialog } from '../components/ShareMeetingDialog.js';
import { MeetingBody } from '../components/MeetingBody.js';
import { MeetingNotFound } from '../components/MeetingNotFound.js';
import { ConnectionStatus } from '../components/ConnectionStatus.js';
import { KeyboardShortcuts } from '../components/KeyboardShortcuts.js';
import { PresentingHint } from '../components/PresentingHint.js';
import { StaleVersionBanner } from '../components/StaleVersionBanner.js';

/**
 * Opens the meeting's Socket.IO connection and provides it to everything
 * beneath, through SocketContext. It sits above MeetingPageInner rather than
 * inside it so that the page's own hooks (e.g. the `s` shortcut's
 * `useNextSpeaker`) see the connection, not just the panels it renders.
 */
function MeetingSocketProvider({ children }: { children: ReactNode }) {
  const { id: meetingId } = useParams<{ id: string }>();
  const { user } = useAuth();
  const socket = useSocketConnection(meetingId ?? '', user ? userKey(user) : null);
  return <SocketContext value={socket}>{children}</SocketContext>;
}

/** Inner component that uses the MeetingContext (must be inside MeetingProvider). */
function MeetingPageInner() {
  const { id: meetingId = '' } = useParams<{ id: string }>();
  const { meeting, connected, activeConnections, error, outdated } = useMeetingState();

  // Whether the meeting had concluded by the time that it loaded, or undefined
  // until it has. What happens to it later doesn't change this, so that nobody
  // is taken from the tab that they are on. Adjusted while rendering.
  const [openedConcluded, setOpenedConcluded] = useState<boolean>();
  if (meeting && openedConcluded === undefined) setOpenedConcluded(meetingConcluded(meeting.current));

  // Opens at the tab the URL's fragment names, or else the Queue, or the Log of
  // a meeting that is over, which is what people then come for. Each change of
  // tab is a history entry of its own, so the browser's Back button returns to
  // the tab before rather than leaving the meeting.
  const [activeTab, setActiveTab] = useFragmentTab({
    tabs: TABS,
    fallback: openedConcluded ? 'log' : 'queue',
    history: 'push',
    onUnknown: 'fallback',
  });

  const dispatch = useMeetingDispatch();
  const { showToast } = useToast();
  const { user } = useAuth();
  const socket = useSocket();

  // --- Adding to the queue, and raising points of order (from keyboard shortcuts and SpeakerControls) ---

  const isChair = useIsChair();
  const disconnected = useDisconnectedReason('add this');

  /**
   * Add a queue entry in the "pending initial-edit" state. The server stamps
   * the entry with the default-for-type topic and `pending: true`; until the
   * author finalises (Save / Cancel / Escape), its row renders a
   * typing-indicator in place of the topic text in every window but this one,
   * where its editor opens as it arrives (see `useTopicEditing`). Used by
   * both keyboard shortcuts and the SpeakerControls buttons.
   *
   * For replies, sends the current topic's speakerId as a precondition so
   * the server can reject the add when the chair has advanced onto a
   * different topic (or cleared it via agenda advance) in between.
   */
  const addQueueEntry = useCallback(
    (type: QueueEntryType) => {
      if (!socket || !meeting) return;
      // The button says why, if it is on the page, whether it was pressed or
      // its shortcut was (see useKeyboardShortcuts). Where it isn't, as while
      // the queue is closed to the user, the shortcut does nothing.
      if (disconnected || entryTypeBlockReason(type, meeting, user, isChair)) return;
      // The new entry's editor opens in its row of the queue, so the Queue
      // tab must be showing, whichever tab the entry was added from.
      setActiveTab('queue');

      const currentTopicSpeakerId = type === 'reply' ? (meeting.current.topic?.speakerId ?? null) : undefined;

      // No topic is sent — the server fills in the default-for-type. It
      // answers before it sends the entry to everyone, so this window knows
      // to open the editor as the entry arrives.
      ask(socket, 'queue:add', { type, pending: true, currentTopicSpeakerId }, ({ entryId, error }) => {
        if (entryId !== undefined) dispatch({ type: 'entryAddedHere', id: entryId });
        if (error) showToast({ message: error });
      });
    },
    [socket, meeting, user, isChair, disconnected, setActiveTab, dispatch, showToast],
  );

  /**
   * Raise a point of order. Without a `reason`, as from the keyboard shortcut
   * and the button, everyone is told that there is one at once, and this window
   * then opens the field to write the reason in, on whichever tab it is on (see
   * `PointsOfOrderContext`). A user can have only 1 up, so raising another does
   * nothing while the server has yet to answer.
   */
  const { submit: submitPointOfOrder } = useSubmission();
  const raisePointOfOrder = useCallback(
    (reason?: string) => {
      if (!meeting || disconnected || entryTypeBlockReason('point-of-order', meeting, user, isChair)) return;
      submitPointOfOrder('pointOfOrder:raise', { reason }, ({ pointOfOrderId }) => {
        if (pointOfOrderId !== undefined) dispatch({ type: 'entryAddedHere', id: pointOfOrderId });
      });
    },
    [submitPointOfOrder, meeting, user, isChair, disconnected, dispatch],
  );

  /**
   * Add a saved topic to the queue immediately at its configured priority, or
   * raise it as a point of order, skipping the pending initial-edit state. The
   * topic text is passed verbatim — these are pre-composed entries (typically
   * EOM acknowledgements) that the user doesn't need to edit. The entry lands
   * finished, so the focus stays where the user left it.
   *
   * The menu goes while the queue can't be joined, and says why when a saved
   * topic that can't be added is chosen, so the guard below only matters on a
   * race (state changed between render and click). When it fires, we surface the
   * reason in a toast and don't add anything, just as happens when the
   * server rejects the add. With nothing to edit, the user stays on whichever
   * tab they added it from.
   */
  const addSavedTopic = useCallback(
    (topic: string, type: AddableType) => {
      if (!socket || !meeting) return;
      const trimmed = topic.trim();
      if (!trimmed) return;
      const blocked = disconnected ?? entryTypeBlockReason(type, meeting, user, isChair);
      if (blocked) {
        showToast({ message: blocked });
        return;
      }
      if (type === 'point-of-order') {
        raisePointOfOrder(trimmed);
        return;
      }
      // Replies carry the precondition the server checks against the live topic.
      const currentTopicSpeakerId = type === 'reply' ? (meeting.current.topic?.speakerId ?? null) : undefined;
      ask(socket, 'queue:add', { type, topic: trimmed, pending: false, currentTopicSpeakerId }, ({ error }) => {
        if (error) showToast({ message: error });
      });
    },
    [socket, meeting, user, isChair, disconnected, showToast, raisePointOfOrder],
  );

  // --- Keyboard shortcuts ---

  // Shared with the chair dock. Advancing and undoing both stay on the tab the
  // chair is on.
  const nextSpeaker = useNextSpeaker();
  const { advance: advanceNextSpeaker, undo: undoNextSpeaker, offersUndo } = nextSpeaker;

  // Hides the nav bar and the controls, and lays some tabs out for a room.
  const { presenting, toggle: togglePresenting, stop: stopPresenting } = usePresentationMode(meeting !== null);
  const agendaBeside = useAgendaBeside(meeting, presenting);
  const toggleAgenda = agendaBeside?.toggle;

  // The queue shortcuts take their labels, like their keys, from the buttons
  // they mirror, so the `?` dialogue names each action as the Queue tab does.
  const shortcuts = useMemo<Shortcut[]>(() => {
    // Presentation mode hides the buttons that these mirror, so it does without
    // them too: a stray key could otherwise change the meeting.
    const ofHiddenButtons: Shortcut[] = [
      {
        key: QUEUE_ENTRY_SHORTCUT_KEYS.topic,
        description: QUEUE_ENTRY_LABELS.topic,
        action: () => addQueueEntry('topic'),
        category: 'Queue',
      },
      {
        key: QUEUE_ENTRY_SHORTCUT_KEYS.reply,
        description: QUEUE_ENTRY_LABELS.reply,
        action: () => addQueueEntry('reply'),
        category: 'Queue',
      },
      {
        key: QUEUE_ENTRY_SHORTCUT_KEYS.question,
        description: QUEUE_ENTRY_LABELS.question,
        action: () => addQueueEntry('question'),
        category: 'Queue',
      },
      {
        key: POINT_OF_ORDER_SHORTCUT_KEY,
        description: POINT_OF_ORDER_LABEL,
        action: raisePointOfOrder,
        category: 'Queue',
      },
      {
        key: NEXT_SPEAKER_SHORTCUT_KEY,
        description: 'Next Speaker',
        action: advanceNextSpeaker,
        category: 'Queue',
        chairOnly: true,
      },
      {
        key: AGENDA_SHORTCUT_KEY,
        description: 'Agenda beside the queue',
        // Only where its button is.
        action: () => {
          if (activeTab === 'queue') toggleAgenda?.();
        },
        category: 'Display',
      },
    ];
    const undo: Shortcut = {
      key: UNDO_NEXT_SPEAKER_SHORTCUT_KEY,
      description: 'Undo Next Speaker',
      action: undoNextSpeaker,
      category: 'Queue',
      chairOnly: true,
    };
    return [
      ...(presenting ? [] : ofHiddenButtons),
      // Its button is in a toast, which stays up for a while as presenting starts.
      ...(presenting && !offersUndo ? [] : [undo]),
      {
        key: PRESENT_SHORTCUT_KEY,
        description: 'Presentation mode',
        action: togglePresenting,
        category: 'Display',
      },
      { key: '1', description: 'Agenda tab', action: () => setActiveTab('agenda'), category: 'Navigation' },
      { key: '2', description: 'Queue tab', action: () => setActiveTab('queue'), category: 'Navigation' },
      { key: '3', description: 'Log tab', action: () => setActiveTab('log'), category: 'Navigation' },
      { key: '4', description: 'Help tab', action: () => setActiveTab('help'), category: 'Navigation' },
      // The General group (`?` and `,`) is appended by <KeyboardShortcuts>,
      // which also registers this list and renders the help dialogue.
    ];
  }, [
    addQueueEntry,
    raisePointOfOrder,
    advanceNextSpeaker,
    undoNextSpeaker,
    offersUndo,
    activeTab,
    setActiveTab,
    toggleAgenda,
    presenting,
    togglePresenting,
  ]);

  useMeetingNotifications();
  useKeepFocus();

  const phone = usePhoneLayout();
  // Whether the Share dialog is open. The page owns it, rather than the menu
  // that offers Share, as on a phone the menu is More in the bottom tab bar.
  const [sharing, setSharing] = useState(false);

  // With no meeting there is nothing for the nav's tabs, the connection
  // status, or the shortcuts above to act on, so this replaces the whole page.
  if (error === MEETING_NOT_FOUND_ERROR) {
    return <MeetingNotFound meetingId={meetingId} />;
  }

  // The error, loading, and loaded states differ only in what sits below the
  // NavBar, so they branch into `content` while the page shell around it —
  // and <KeyboardShortcuts> beside it — is rendered once. The loading state
  // already shows the full NavBar, so the page looks interactive well before
  // `meeting` arrives. A single mount point means that whatever the user does
  // in that window survives the loading → loaded transition rather than being
  // reset by a remount: keys still register, and an open hamburger menu, user
  // switcher, or shortcuts dialogue stays open.
  let content: ReactNode;

  if (error) {
    // Error state — show the reason with a link back to the home page
    content = (
      <main className="flex-1 overflow-y-auto min-h-0 p-6 max-w-xl mx-auto text-center mt-12">
        <h1 className="text-xl font-semibold text-stone-800 dark:text-stone-200 mb-4">{error}</h1>
        <Link
          to="/"
          className="text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300 font-medium transition-colors contrast-underline"
        >
          Back to home
        </Link>
      </main>
    );
  } else if (!meeting) {
    // Loading state — haven't received meeting data yet
    content = (
      <main className="flex-1 overflow-y-auto min-h-0 p-6">
        {!connected ? (
          <p className="text-stone-500 dark:text-stone-400">Connecting&hellip;</p>
        ) : (
          <p className="text-stone-500 dark:text-stone-400">Loading meeting&hellip;</p>
        )}
      </main>
    );
  } else {
    content = (
      <>
        <MeetingBody
          activeTab={activeTab}
          onTabChange={setActiveTab}
          presenting={presenting}
          agendaBeside={agendaBeside}
          nextSpeaker={nextSpeaker}
          onAddEntry={addQueueEntry}
          onRaisePointOfOrder={() => raisePointOfOrder()}
          onSavedTopic={addSavedTopic}
        />

        {/* Rendered here, not at the app's root, as it is the meeting's
            socket that finds out about a redeploy. */}
        {outdated && <StaleVersionBanner />}
      </>
    );
  }

  // Share and Present are offered, in the top bar's ≡ or the bottom bar's
  // More, once there is a meeting to share or present.
  const share = meeting ? () => setSharing(true) : undefined;
  const present = meeting ? togglePresenting : undefined;

  return (
    <>
      {/* On paper, the page is as tall as the tab that is open, and that tab,
          in <main>, is all there is of it: the bars around it are left out. */}
      <div
        className={`h-dvh flex flex-col bg-stone-50 dark:bg-stone-900 print:block print:h-auto print:bg-transparent
                    print:*:not-[main]:hidden ${presenting ? 'presentation-mode' : ''}`}
      >
        {/* Navigation and controls are hidden in presentation mode. On a
            phone, the tabs and the ≡ menu move to a bar along the bottom. */}
        {!presenting && (
          <NavBar
            activeTab={activeTab}
            onTabChange={setActiveTab}
            onShare={share}
            onPresent={present}
            compact={phone}
          />
        )}
        {content}
        {!presenting && phone && (
          <BottomTabBar activeTab={activeTab} onTabChange={setActiveTab} onShare={share} onPresent={present} />
        )}
        {/* The nav carries the connection status; while it's hidden, the
            status moves to the bottom-right corner so a stale projector is
            noticeable: on the tabs with a stage of their own, to its bottom
            line (see PresentedBottomLine), and elsewhere, to a strip below
            the tab, so that it never covers the tab's content. */}
        {presenting && (activeTab === 'log' || activeTab === 'help') && (
          <div className="flex shrink-0 justify-end px-4 py-2">
            <ConnectionStatus connected={connected} activeConnections={activeConnections} />
          </div>
        )}
        {presenting && <PresentingHint onStop={stopPresenting} />}
      </div>
      {/* Registers the meeting shortcuts plus the app-wide General group, and
          renders the help dialogue. */}
      <KeyboardShortcuts pageShortcuts={shortcuts} isChair={isChair} />
      {meeting && (
        <ShareMeetingDialog
          open={sharing}
          meetingId={meeting.id}
          title={meeting.title}
          onClose={() => setSharing(false)}
        />
      )}
    </>
  );
}

/**
 * Moves to the same address with the meeting's ID in its usual form, so that a
 * meeting has one address to copy, bookmark, and find in the history. The new
 * address replaces this one, which Back would otherwise return to only to be
 * moved on again.
 */
function ToCanonicalAddress({ meetingId }: { meetingId: string }) {
  const { search, hash } = useLocation();
  return <Navigate replace to={{ pathname: `/meeting/${encodeURIComponent(meetingId)}`, search, hash }} />;
}

/**
 * Wrapper that provides MeetingContext and the meeting's socket. Every meeting
 * matches the same route, so React Router keeps this mounted when only the ID
 * changes, as when someone corrects it on the MeetingNotFound page and joins.
 * The key starts everything within afresh, so that no meeting is ever shown
 * with another's state, or with its error.
 */
export function MeetingPage() {
  const { id = '' } = useParams<{ id: string }>();
  const canonicalId = canonicalMeetingId(id);
  if (id !== canonicalId) return <ToCanonicalAddress meetingId={canonicalId} />;
  return (
    <MeetingProvider key={id}>
      <MeetingSocketProvider>
        <MeetingPageInner />
      </MeetingSocketProvider>
    </MeetingProvider>
  );
}
