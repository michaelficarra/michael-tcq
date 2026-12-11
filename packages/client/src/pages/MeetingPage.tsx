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

import { useState, useEffect, useMemo, useCallback, useRef, type ReactNode } from 'react';
import { useParams, Link } from 'react-router-dom';
import { queueBlockReason, userKey, MEETING_NOT_FOUND_ERROR, QUEUE_ENTRY_LABELS } from '@tcq/shared';
import { MeetingProvider, useMeetingState, useMeetingDispatch, useIsChair } from '../contexts/MeetingContext.js';
import { SocketContext, useSocket } from '../contexts/SocketContext.js';
import { useAuth } from '../contexts/AuthContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { useSocketConnection } from '../hooks/useSocketConnection.js';
import { useStaleVersionCheck } from '../hooks/useStaleVersionCheck.js';
import { type Shortcut } from '../hooks/useKeyboardShortcuts.js';
import { useMeetingNotifications } from '../hooks/useMeetingNotifications.js';
import { useAgendaBeside } from '../hooks/useAgendaBeside.js';
import { useNextSpeaker } from '../hooks/useNextSpeaker.js';
import { usePhoneLayout } from '../hooks/usePhoneLayout.js';
import { TABS, tabOfFragment, type Tab } from '../lib/meetingTabs.js';
import {
  AGENDA_SHORTCUT_KEY,
  NEXT_SPEAKER_SHORTCUT_KEY,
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
  const [activeTab, setActiveTab] = useState<Tab>(() => {
    const tab = tabOfFragment(window.location.hash);
    return TABS.includes(tab as Tab) ? (tab as Tab) : 'queue';
  });

  // Sync tab state → URL fragment via `pushState` so each tab change is a
  // distinct history entry. The browser back button then returns to the
  // previous tab instead of skipping past the meeting page entirely. The
  // ref skips the initial mount (prev matches current). Hashchange-driven
  // updates (browser back/forward) set a flag that suppresses the next
  // push, otherwise we'd ping-pong history.
  const prevActiveTabRef = useRef<Tab>(activeTab);
  const skipNextPushRef = useRef(false);
  useEffect(() => {
    if (prevActiveTabRef.current === activeTab) return;
    prevActiveTabRef.current = activeTab;
    if (skipNextPushRef.current) {
      skipNextPushRef.current = false;
      return;
    }
    window.history.pushState(null, '', `#${activeTab}`);
  }, [activeTab]);

  // Listen for hashchange events (browser back/forward, and links within a
  // tab, such as the guide's contents). An empty/unknown hash maps to the
  // default tab so navigating back to the bare URL still resolves to a real
  // tab. The skip flag prevents the resulting state change from being
  // treated as a fresh tab click and re-pushed. Only a change of tab clears
  // the flag, so it is set only when the tab changes.
  useEffect(() => {
    function handleHashChange() {
      const tab = tabOfFragment(window.location.hash);
      const next: Tab = TABS.includes(tab as Tab) ? (tab as Tab) : 'queue';
      if (next === prevActiveTabRef.current) return;
      skipNextPushRef.current = true;
      setActiveTab(next);
    }
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const [presentationMode, setPresentationMode] = useState(false);
  const { meeting, connected, activeConnections, error, serverRevision } = useMeetingState();
  const dispatch = useMeetingDispatch();
  const { showToast } = useToast();
  const { user } = useAuth();
  const socket = useSocket();
  // Watches for a Cloud Run revision change vs the revision this WebSocket
  // bound to; flips true so we can surface the reload banner.
  const versionStale = useStaleVersionCheck(serverRevision);

  // Push the authenticated user from AuthContext into MeetingContext
  // so that components like useIsChair() can check permissions.
  useEffect(() => {
    if (user) {
      dispatch({ type: 'setUser', user });
    }
  }, [user, dispatch]);

  // --- Presentation mode ---
  // Hides the nav bar and controls, and enters browser fullscreen.

  /** Toggle presentation mode on/off, entering/exiting fullscreen. */
  const togglePresentationMode = useCallback(() => {
    setPresentationMode((prev) => {
      const next = !prev;
      if (next) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
      return next;
    });
  }, []);

  // Exit presentation mode when the user exits fullscreen via Escape or
  // browser UI (e.g. pressing Escape in fullscreen exits fullscreen but
  // doesn't trigger our keyboard shortcut handler).
  useEffect(() => {
    function handleFullscreenChange() {
      if (!document.fullscreenElement) {
        setPresentationMode(false);
      }
    }
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  // --- Auto-edit state (shared between keyboard shortcuts and SpeakerControls) ---

  const [autoEditEntryId, setAutoEditEntryId] = useState<string | null>(null);
  // Stable across renders so QueuePanel and its memo'd SortableQueueEntry
  // children don't invalidate every render.
  const handleAutoEditConsumed = useCallback(() => setAutoEditEntryId(null), []);

  const isChair = useIsChair();

  /**
   * Add a queue entry in the "pending initial-edit" state and trigger
   * auto-edit on it. The server stamps the entry with the default-for-type
   * topic and `pending: true`; until the author finalises (Save / Cancel /
   * Escape), every participant's row renders a typing-indicator in place
   * of the topic text. Used by both keyboard shortcuts and the
   * SpeakerControls buttons.
   *
   * For replies, sends the current topic's speakerId as a precondition so
   * the server can reject the add when the chair has advanced onto a
   * different topic (or cleared it via agenda advance) in between. On
   * rejection, the server runs the ack with `ok: false` and does NOT
   * broadcast state for this action — we tear the state listener down so
   * a later unrelated broadcast can't mis-fire the auto-edit.
   */
  const addQueueEntry = useCallback(
    (type: 'topic' | 'reply' | 'question' | 'point-of-order') => {
      if (!socket || !meeting) return;
      // Reply only makes sense against a current topic — match the button's
      // visibility gate so the `r` shortcut is a no-op when there's nothing
      // to reply to.
      if (type === 'reply' && !meeting.current.topic) return;
      // Point of Order is always permitted, as a procedural interruption.
      if (type !== 'point-of-order' && queueBlockReason(meeting, isChair)) return;
      // The new entry's editor opens in its row of the queue, so the Queue
      // tab must be showing, whichever tab the entry was added from.
      setActiveTab('queue');

      const currentTopicSpeakerId = type === 'reply' ? (meeting.current.topic?.speakerId ?? null) : undefined;

      // The server emits a `queue:added` delta before firing the ack, so
      // the listener must be armed before we emit. The delta carries the
      // new entry's id directly, so there's no need to diff orderedIds.
      // The ack only tells us whether to keep the listener (success) or
      // discard it (rejection — the server didn't broadcast anything).
      const queueAddedHandler = (delta: import('@tcq/shared').QueueAddedDelta) => {
        setAutoEditEntryId(delta.entry.id);
      };
      socket.once('queue:added', queueAddedHandler);

      // No topic is sent — the server fills in the default-for-type. The
      // `pending: true` flag tells the server to render this as an
      // initial-edit entry (typing dots for all viewers).
      socket.emit('queue:add', { type, pending: true, currentTopicSpeakerId }, (response) => {
        if (!response.ok) {
          socket.off('queue:added', queueAddedHandler);
        }
      });
    },
    [socket, meeting, isChair],
  );

  /**
   * Add a saved topic to the queue immediately at its configured priority,
   * skipping the pending initial-edit state. The topic text is passed verbatim
   * — these are pre-composed entries (typically EOM acknowledgements) that the
   * user doesn't need to edit. No auto-edit listener is armed, so the entry
   * lands finished and the focus stays where the user left it.
   *
   * The menu goes while the queue can't be joined, and disables a saved Reply
   * with nothing to reply to, so the guards below only matter on a race
   * (state changed between render and click). When they fire — or the server
   * rejects the add — we surface the reason in a toast and don't enqueue
   * anything. With nothing to edit, the user stays on whichever tab they
   * added it from.
   */
  const addSavedTopic = useCallback(
    (topic: string, type: import('@tcq/shared').QueueEntryType) => {
      if (!socket || !meeting) return;
      const trimmed = topic.trim();
      if (!trimmed) return;
      // A reply needs a live topic to attach to.
      if (type === 'reply' && !meeting.current.topic) {
        showToast({ message: 'No topic is currently active - you can not reply' });
        return;
      }
      const blocked = queueBlockReason(meeting, isChair);
      if (type !== 'point-of-order' && blocked) {
        showToast({ message: blocked });
        return;
      }
      // Replies carry the precondition the server checks against the live topic.
      const currentTopicSpeakerId = type === 'reply' ? (meeting.current.topic?.speakerId ?? null) : undefined;
      socket.emit('queue:add', { type, topic: trimmed, pending: false, currentTopicSpeakerId }, (response) => {
        if (!response.ok) showToast({ message: response.error ?? 'Failed to add to the queue' });
      });
    },
    [socket, meeting, isChair, showToast],
  );

  // --- Keyboard shortcuts ---

  // Shared with the chair dock. Advancing and undoing both stay on the tab the
  // chair is on.
  const nextSpeaker = useNextSpeaker();
  const { advance: advanceNextSpeaker, undo: undoNextSpeaker } = nextSpeaker;

  // Presentation mode applies only once there is a meeting to present.
  const presenting = presentationMode && meeting !== null;
  const agendaBeside = useAgendaBeside(meeting, presenting);
  const toggleAgenda = agendaBeside?.toggle;

  // The queue shortcuts take their labels, like their keys, from the buttons
  // they mirror, so the `?` dialogue names each action as the Queue tab does.
  const shortcuts = useMemo<Shortcut[]>(
    () => [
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
        key: QUEUE_ENTRY_SHORTCUT_KEYS['point-of-order'],
        description: QUEUE_ENTRY_LABELS['point-of-order'],
        action: () => addQueueEntry('point-of-order'),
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
        key: UNDO_NEXT_SPEAKER_SHORTCUT_KEY,
        description: 'Undo Next Speaker',
        action: undoNextSpeaker,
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
      { key: 'f', description: 'Presentation mode', action: togglePresentationMode, category: 'Display' },
      { key: '1', description: 'Agenda tab', action: () => setActiveTab('agenda'), category: 'Navigation' },
      { key: '2', description: 'Queue tab', action: () => setActiveTab('queue'), category: 'Navigation' },
      { key: '3', description: 'Log tab', action: () => setActiveTab('log'), category: 'Navigation' },
      { key: '4', description: 'Help tab', action: () => setActiveTab('help'), category: 'Navigation' },
      // The General group (`?` and `,`) is appended by <KeyboardShortcuts>,
      // which also registers this list and renders the help dialogue.
    ],
    [addQueueEntry, advanceNextSpeaker, undoNextSpeaker, activeTab, toggleAgenda, togglePresentationMode],
  );

  useMeetingNotifications();

  const phone = usePhoneLayout();
  // Whether the Share dialog is open. The page owns it, rather than the menu
  // that offers Share, as on a phone the menu is More in the bottom tab bar.
  const [sharing, setSharing] = useState(false);

  // With no meeting there is nothing for the nav's tabs, the connection
  // status, or the shortcuts above to act on, so this replaces the whole page.
  if (error === MEETING_NOT_FOUND_ERROR && !meeting) {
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

  if (error && !meeting) {
    // Error state — show the reason with a link back to the home page
    content = (
      <main className="flex-1 overflow-y-auto min-h-0 p-6 max-w-xl mx-auto text-center mt-12">
        <h1 className="text-xl font-semibold text-stone-800 dark:text-stone-200 mb-4">{error}</h1>
        <Link
          to="/"
          className="text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300 font-medium transition-colors"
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
          autoEditEntryId={presentationMode ? null : autoEditEntryId}
          onAddEntry={addQueueEntry}
          onSavedTopic={addSavedTopic}
          onAutoEditConsumed={handleAutoEditConsumed}
        />

        {/*
          Reload banner shown when the WebSocket is bound to a Cloud Run
          revision that's been superseded by a newer deploy. Rendered
          here (not at app root) because the staleness check needs the
          WebSocket's revision as its baseline — see useStaleVersionCheck.
        */}
        {versionStale && <StaleVersionBanner />}
      </>
    );
  }

  // Share is offered, in the top bar's ≡ or the bottom bar's More, once there
  // is a meeting to share.
  const share = meeting ? () => setSharing(true) : undefined;

  return (
    <>
      <div className={`h-dvh flex flex-col bg-stone-50 dark:bg-stone-900 ${presenting ? 'presentation-mode' : ''}`}>
        {/* Navigation and controls are hidden in presentation mode. On a
            phone, the tabs and the ≡ menu move to a bar along the bottom. */}
        {!presenting && <NavBar activeTab={activeTab} onTabChange={setActiveTab} onShare={share} compact={phone} />}
        {content}
        {!presenting && phone && <BottomTabBar activeTab={activeTab} onTabChange={setActiveTab} onShare={share} />}
        {/* The nav carries the connection status; while it's hidden, the
            status moves to the bottom-right corner so a stale projector is
            noticeable: on the Queue tab, to the end of the presented queue
            (see PresentedQueue), and elsewhere, to a strip below the tab,
            so that it never covers the tab's content. */}
        {presenting && activeTab !== 'queue' && (
          <div className="flex shrink-0 justify-end px-4 py-2">
            <ConnectionStatus connected={connected} activeConnections={activeConnections} />
          </div>
        )}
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
 * Wrapper that provides MeetingContext and the meeting's socket. Every meeting
 * matches the same route, so React Router keeps this mounted when only the ID
 * changes, as when someone corrects it on the MeetingNotFound page and joins.
 * The key starts everything within afresh, so that no meeting is ever shown
 * with another's state, or with its error.
 */
export function MeetingPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <MeetingProvider key={id}>
      <MeetingSocketProvider>
        <MeetingPageInner />
      </MeetingSocketProvider>
    </MeetingProvider>
  );
}
