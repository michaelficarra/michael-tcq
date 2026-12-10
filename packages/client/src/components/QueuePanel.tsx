/**
 * Queue tab panel — displays the now card (the current agenda item, speaker,
 * topic, and who is up next; see NowCard), speaker controls, and the
 * speaker queue.
 *
 * Below the now card and any pending poll requests are the entry type
 * buttons and the queue list, grouped by type under headers, with
 * drag-and-drop reordering for chairs and for participants' own entries.
 * Chairs also get the chair dock (see ChairDock) pinned to the bottom of the
 * panel, which holds every chair action: Start Meeting / Next Agenda Item,
 * Next Speaker, Create Poll, and the queue's Close, Copy, and Restore.
 *
 * On a phone (see `usePhoneLayout`), the entry type buttons move to the foot
 * of the panel too, docked in one row above the chair dock, which is itself
 * one row there (`compact`), so that both stay in reach however far down the
 * queue the user has scrolled. Once the now card has scrolled away, a strip
 * summarising it (`NowStrip`) is pinned over the top of the content.
 *
 * In presentation mode the tab is drawn for a projector instead: the now
 * card and the head of the queue (see PresentedQueue), large, with no
 * controls.
 */

import {
  createContext,
  lazy,
  memo,
  Suspense,
  useState,
  useEffect,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type FormEvent,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useDndContext,
  useDroppable,
  useSensor,
  useSensors,
  type DragCancelEvent,
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  defaultAnimateLayoutChanges,
  useSortable,
  type AnimateLayoutChanges,
} from '@dnd-kit/sortable';
import { restrictToParentElement, restrictToVerticalAxis } from '@dnd-kit/modifiers';
import { CSS } from '@dnd-kit/utilities';
import type { AgendaItem, PollRequest, QueueEntry, QueueEntryType, QueueRestorePayload, UserKey } from '@tcq/shared';

import {
  QUEUE_ENTRY_TYPES,
  QUEUE_ENTRY_LABELS,
  countSupporters,
  isAgendaItem,
  meetingNotRunningReason,
  normaliseGithubUsername,
  queueMoveError,
  userKey,
  utf8ByteLength,
  MAX_CONCLUSION_LENGTH,
  MAX_EOM_SUPPORTERS,
  MAX_QUEUE_ENTRIES,
  MAX_QUEUE_TOPIC_LENGTH,
  MAX_SOCKET_MESSAGE_BYTES,
  isEomMarker,
  withEomMarker,
} from '@tcq/shared';
import { useMeetingState, useMeetingDispatch, useIsChair } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { useAdvanceAction } from '../hooks/useAdvanceAction.js';
import { useOutOfView } from '../hooks/useOutOfView.js';
import { usePhoneLayout } from '../hooks/usePhoneLayout.js';
import { useNativeDialog, dialogAutoFocus } from '../hooks/useNativeDialog.js';
import { usePollRequestGuard, POLL_REQUEST_COOLDOWN_REASON } from '../hooks/usePollRequestGuard.js';
import { ChairDock } from './ChairDock.js';
import { ENTRY_TYPE_STYLES, EntryTypeIcon, QueueGroupLabel } from './entryTypes.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { NowCard } from './NowCard.js';
import { NOW_STRIP_HEIGHT_PX, NowStrip } from './NowStrip.js';
import { PresentedQueue } from './PresentedQueue.js';
import { QueueEntryMenu } from './QueueEntryMenu.js';
import { QueueEntryRow } from './QueueEntryRow.js';
import { SpeakerControls } from './SpeakerControls.js';
import { UserBadge } from './UserBadge.js';
import { PollReactions } from './PollReactions.js';
import { PollBar } from './PollSummary.js';
import { QueueFooter } from './QueueFooter.js';
const PollSetup = lazy(() => import('./PollSetup.js').then((m) => ({ default: m.PollSetup })));
import { RelativeTime } from '../lib/RelativeTime.js';
import { inputValidation } from '../lib/inputStyles.js';
import { queueAnnouncements } from '../lib/queueAnnouncements.js';
import {
  activeQueueDrag,
  dropSlots,
  groupRuns,
  groupedSortingStrategy,
  projectQueueLayout,
  queueDragData,
  queueItems,
  queueSlotCollision,
  queueSlotKeyboardCoordinates,
  runHeaderId,
  slotTargetY,
  type QueueDrag,
  type QueueItem,
  type QueueLayoutProjection,
  type QueueRun,
} from '../lib/queueLayout.js';
import { localiseDateTimes, plainDisplayText } from '../lib/zonedDateTime.js';

/**
 * Elements whose activation the Queue tab's interaction lock swallows.
 * Includes dnd-kit drag handles (role="button"). Text inputs are left out
 * on purpose so typing isn't interrupted.
 */
const INTERACTIVE_SELECTOR =
  'button, a[href], [role="button"], select, summary, input[type="checkbox"], input[type="radio"]';

// Stable references so useSensor's internal useMemo doesn't invalidate every
// render. The arrow keys step the dragged entry from one drop slot to the
// next (see `queueSlotKeyboardCoordinates`).
const KEYBOARD_SENSOR_OPTIONS = {
  coordinateGetter: queueSlotKeyboardCoordinates,
};
const POINTER_SENSOR_OPTIONS = {
  activationConstraint: { distance: 5 },
};

/**
 * What the queue's group headers and the dragged row show of a drag's
 * result, from `QueueDragPreviewProvider`.
 */
interface QueueDragPreview {
  /** Whether an entry is being dragged. */
  dragging: boolean;
  /** Whether it is being dragged with the keyboard. */
  keyboard: boolean;
  /**
   * The queue's layout once the entry is dropped where it is, or null when
   * there's no drag, nothing under it, or a row not yet measured.
   */
  projection: QueueLayoutProjection | null;
}
const QueueDragPreviewContext = createContext<QueueDragPreview>({ dragging: false, keyboard: false, projection: null });

/** The types offered for an entry whose type the viewer can't change. */
const NO_TYPES: readonly QueueEntryType[] = [];

/** The types a chair may give an entry while only a Point of Order may be queued. */
const ONLY_POINT_OF_ORDER: readonly QueueEntryType[] = ['point-of-order'];

/**
 * dnd-kit's animation of the queue rows' layout changes while a drag is in
 * progress, and none once it has ended. By the drop, the drag preview has
 * drawn every row where the drop leaves it (see `projectQueueLayout`),
 * except the dragged row, which eases in from where it was let go (see
 * `SortableQueueEntry`). dnd-kit's own animation would start any row whose
 * new index it hadn't predicted from where the row was when the drag began,
 * and it predicts wrongly whenever an entry moves up, since it expects the
 * entry to land at the index of the item it's over rather than after it.
 */
const animateLayoutChanges: AnimateLayoutChanges = (args) => args.isSorting && defaultAnimateLayoutChanges(args);

/** Where a dragged queue row was let go: its id, and its top, in viewport pixels. */
interface QueueRowRelease {
  id: string;
  top: number;
}

interface QueuePanelProps {
  /** ID of a newly added queue entry that should open in edit mode. */
  autoEditEntryId: string | null;
  /** Add a queue entry with placeholder text and trigger auto-edit. */
  onAddEntry: (type: import('@tcq/shared').QueueEntryType) => void;
  /** Called when the user picks a saved topic from the dropdown. Adds a
   *  finished entry at the saved topic's priority — no pending state, no
   *  auto-edit. */
  onSavedTopic: (text: string, type: import('@tcq/shared').QueueEntryType) => void;
  /** Called when the auto-edit has been consumed by the entry component. */
  onAutoEditConsumed: () => void;
  /** Hide the panel when not the active tab (rendered but excluded from a11y tree). */
  hidden?: boolean;
  /**
   * Lay the tab out for a room to read off a projector, as presentation
   * mode does: the now card and the head of the queue, large, with no
   * controls.
   */
  presenting?: boolean;
}

export function QueuePanel({
  autoEditEntryId,
  onAddEntry,
  onSavedTopic,
  onAutoEditConsumed,
  hidden = false,
  presenting = false,
}: QueuePanelProps) {
  const { meeting, user } = useMeetingState();
  const dispatch = useMeetingDispatch();
  const isChair = useIsChair();
  const socket = useSocket();
  const phone = usePhoneLayout();
  // The tab laid out for a phone, which presentation mode replaces with its
  // stage, as it does the wider layout.
  const phoneTab = phone && !presenting;

  // The scrolling content, in which a phone watches for the now card to
  // scroll away, to show the now strip in its place.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const nowCardAway = useOutOfView(phoneTab ? scroller : null, '[data-now-card]', NOW_STRIP_HEIGHT_PX);

  // Derive the current agenda item from the ID reference
  const currentAgendaItem = meeting?.agenda.find(
    (entry): entry is AgendaItem => isAgendaItem(entry) && entry.id === meeting.current.agendaItemId,
  );

  // Set while no agenda item is current (pre-start or concluded), in which
  // state Point of Order is the only addable entry type — for everyone — and
  // Restore Queue is unavailable altogether.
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

  // The queue's ids and types, its runs of one type (each drawn under a
  // header), the list as drawn, whose items — headers included — are the
  // drag's sortable items, and the sorting strategy that previews a drag
  // across them (see lib/queueLayout.ts).
  const order = useMemo(
    () => ({ ids: queuedSpeakers.map((e) => e.id), types: queuedSpeakers.map((e) => e.type) }),
    [queuedSpeakers],
  );
  const runs = useMemo(() => groupRuns(order.types), [order]);
  const items = useMemo(() => queueItems(order.ids, runs), [order, runs]);
  const itemIds = useMemo(() => items.map((item) => item.id), [items]);
  const sortingStrategy = useMemo(() => groupedSortingStrategy(order.types, items), [order, items]);

  // Per-entry drag/edit eligibility, computed once at the panel rather than
  // per-entry. The original per-entry form walked the whole queue (O(N²)
  // total) and forced `SortableQueueEntry` to take the queue array as a
  // prop — which broke its `memo` on every queue mutation. Lifting these
  // here lets each child receive only stable primitives, so children skip
  // re-renders when other state changes.
  const ownerKey = user ? userKey(user) : null;
  const derivationsByEntryId = useMemo(() => {
    const map = new Map<string, QueueEntryDerivations>();
    const n = queuedSpeakers.length;
    for (let i = 0; i < n; i++) {
      const entry = queuedSpeakers[i];
      const isOwnEntry = ownerKey !== null && entry.userId === ownerKey;
      // Chairs may move any entry past anyone; non-chair owners may only
      // move up across their own contiguous block above (see
      // `queueMoveError`, which the drag and the server both apply).
      const canMoveUp = isChair ? i > 0 : isOwnEntry && i > 0 && queuedSpeakers[i - 1].userId === entry.userId;
      const canMoveDown = (isChair || isOwnEntry) && i < n - 1;
      const canDrag = (isChair || isOwnEntry) && (canMoveUp || canMoveDown);
      map.set(entry.id, { isOwnEntry, canMoveUp, canMoveDown, canDrag });
    }
    return map;
  }, [queuedSpeakers, isChair, ownerKey]);

  // The types a chair may give an entry from its menu: any, since the entry
  // then moves as far as its new type needs (see `indexAfterTypeChange`),
  // except that only a Point of Order may be queued while no agenda item is
  // current.
  const retypeTypes = notRunningReason ? ONLY_POINT_OF_ORDER : QUEUE_ENTRY_TYPES;

  // Whether the meeting holds as many +1s as the server allows, which
  // disables giving another. Computed here once rather than in every row.
  const current = meeting?.current;
  const atSupportLimit = useMemo(
    () => queue !== undefined && current !== undefined && countSupporters({ queue, current }) >= MAX_EOM_SUPPORTERS,
    [queue, current],
  );

  // Whether the poll setup form is open. Chairs use it to start a poll;
  // everyone else uses the same form to *request* one (see PollSetup's
  // `mode`), so the dialog's label and the submit action follow `isChair`.
  const [showPollSetup, setShowPollSetup] = useState(false);
  const pollSetupMode: 'start' | 'request' = isChair ? 'start' : 'request';

  // Pending poll requests this user should see: chairs see every request
  // (they're the ones who act on them); a participant sees only their own,
  // so the list can't become a second, noisier queue for the room.
  const pollRequests = meeting?.pollRequests;
  const visiblePollRequests = useMemo(
    () => (pollRequests ?? []).filter((r) => isChair || r.requesterId === ownerKey),
    [pollRequests, isChair, ownerKey],
  );

  // The request currently open in the review dialog (chairs: review/edit/
  // approve; requesters: revise/withdraw). Held by id so a delta that
  // removes it (another chair approved or dismissed it, or the agenda
  // advanced) closes the dialog automatically.
  // The request open in the review dialog, snapshotted at open time. The
  // live list may change underneath it: if the same requester revises
  // their request (which replaces it under a new id), the dialog keeps
  // showing the snapshot the chair was reading and offers to load the
  // revision; if the request is gone entirely (dismissed by another
  // chair, withdrawn, agenda advanced) the dialog closes.
  const [review, setReview] = useState<PollRequest | null>(null);
  const liveReviewRequest = review ? visiblePollRequests.find((r) => r.id === review.id) : undefined;
  const reviewRevision =
    review && !liveReviewRequest ? visiblePollRequests.find((r) => r.requesterId === review.requesterId) : undefined;
  const reviewRequest = liveReviewRequest ?? reviewRevision;
  const openReview = useCallback((request: PollRequest) => setReview(request), []);
  const closeReview = useCallback(() => setReview(null), []);

  // Debounce + cooldown for Approve / Dismiss / Withdraw (see the hook).
  const requestGuard = usePollRequestGuard();
  // Single action-taking cooldown for the whole Queue tab. When the Poll
  // Requests section changes by someone else's hand, everything below it
  // moves, and any interactive element could end up under the cursor — so
  // rather than locking a hand-picked set of controls, swallow every
  // activation (click, pointer-down/drag, keyboard) on the panel for the
  // cooldown. Text fields stay typeable so an in-progress edit isn't
  // interrupted, and open dialogs (top layer, they don't move) are exempt.
  const interactionLocked = requestGuard.coolingDown;
  const swallowWhileLocked = useCallback(
    (e: React.SyntheticEvent) => {
      if (!interactionLocked) return;
      const target = e.target as Element | null;
      if (!target || target.closest('dialog')) return;
      if (e.type === 'keydown') {
        const key = (e as React.KeyboardEvent).key;
        if (key !== 'Enter' && key !== ' ') return;
      }
      if (!target.closest(INTERACTIVE_SELECTOR)) return;
      e.preventDefault();
      e.stopPropagation();
    },
    [interactionLocked],
  );

  // Whether the "advance agenda item" confirmation modal is open
  const [showAdvanceConfirm, setShowAdvanceConfirm] = useState(false);

  // Draft of the conclusion text the chair is authoring in the dialog.
  // Seeded from the outgoing item's existing conclusion at the moment the
  // dialog is opened (see the Next Agenda Item button's onClick), so
  // revisits show what was previously saved.
  const [conclusionDraft, setConclusionDraft] = useState('');

  // The start time of the running poll if this viewer has hidden it. Each
  // poll has its own start time, so the next poll opens for everyone, even
  // for someone who hid the last one.
  const [hiddenPollStart, setHiddenPollStart] = useState<string | null>(null);
  const runningPoll = meeting?.poll;
  const pollShown = runningPoll !== undefined && runningPoll.startTime !== hiddenPollStart;
  const showPoll = useCallback(() => setHiddenPollStart(null), []);

  // Native modal <dialog> lifecycle for the modals this panel renders
  // (showModal/close sync, focus trap, Esc / light dismiss, exit animation,
  // content-gating).
  const { dialogRef: advanceDialogRef, renderContents: showAdvanceContents } = useNativeDialog(showAdvanceConfirm, () =>
    setShowAdvanceConfirm(false),
  );
  const { dialogRef: pollSetupDialogRef, renderContents: showPollSetupContents } = useNativeDialog(showPollSetup, () =>
    setShowPollSetup(false),
  );
  const { dialogRef: reviewDialogRef, renderContents: showReviewContents } = useNativeDialog(
    reviewRequest !== undefined,
    closeReview,
  );

  // The dialog closes when the server stops the poll as well as when the
  // viewer hides it, so hiding notes the poll that is still running, if any.
  const hidePoll = () => setHiddenPollStart(runningPoll?.startTime ?? null);
  const { dialogRef: activePollDialogRef, renderContents: showActivePollContents } = useNativeDialog(
    pollShown,
    hidePoll,
  );

  // Advancement actions with debounce + cooldown protection
  const { fire: handleNextAgendaItem } = useAdvanceAction('meeting:nextAgendaItem');
  const { fire: handleNextSpeaker, disabled: nextSpeakerDisabled } = useAdvanceAction('queue:next');

  // Commit the conclusion-dialog draft and advance to the next agenda item.
  // Shared between the Advance button and the Ctrl/Cmd+Enter shortcut in
  // the textarea so both paths emit identically.
  const confirmAdvance = useCallback(() => {
    // Capture the draft before resetting state. The server trims and
    // treats blank as "clear conclusion".
    const conclusion = conclusionDraft;
    setShowAdvanceConfirm(false);
    handleNextAgendaItem({ conclusion });
  }, [conclusionDraft, handleNextAgendaItem]);

  /**
   * The drag of the entry at `activeIndex`: the list as drawn, and the drop
   * slots the viewer may use, those whose move `queueMoveError` allows — the
   * rule the server checks — so a participant can only drop where the
   * server will accept it. Each row carries this in its dnd-kit data (see
   * `queueDragData`), so the drag is worked out afresh if the queue changes
   * during it.
   */
  const dragOf = useCallback(
    (activeIndex: number): QueueDrag => {
      const queue = { types: order.types, owners: queuedSpeakers.map((e) => e.userId) };
      const mover = { isChair, key: ownerKey };
      const slots = dropSlots(items, order.types, activeIndex).filter(
        (slot) => queueMoveError(queue, activeIndex, slot.index, slot.type, mover) === null,
      );
      return { items, activeIndex, slots };
    },
    [order, items, queuedSpeakers, isChair, ownerKey],
  );

  // Drag-and-drop sensors with keyboard support for accessibility.
  // Options are hoisted to module scope so useSensor's internal useMemo
  // sees stable references and doesn't recreate descriptors every render.
  const sensors = useSensors(
    useSensor(PointerSensor, POINTER_SENSOR_OPTIONS),
    useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTIONS),
  );

  // The queue's <ol>, whose items `handleDragStart` measures.
  const listRef = useRef<HTMLOListElement | null>(null);

  // How far up and down the dragged row may be dragged, in pixels: as far as
  // the first and last slots the viewer may drop it in. `null` means
  // unrestricted (a chair's drag, which may drop anywhere). Set afresh as
  // each drag starts.
  const dragBoundsRef = useRef<{ minY: number; maxY: number } | null>(null);

  /** Called when a drag starts — bound a participant's drag. */
  function handleDragStart(event: DragStartEvent) {
    dragBoundsRef.current = null;
    const drag = activeQueueDrag(event.active);
    if (isChair || !drag) return;
    const { activeIndex, slots } = drag;

    // Measure the items rather than count row heights, since group headers
    // sit between some of them.
    const rectOf = (itemId: string) =>
      listRef.current?.querySelector(`[data-queue-item="${window.CSS.escape(itemId)}"]`)?.getBoundingClientRect();
    const current = rectOf(String(event.active.id));
    const first = slots[0];
    const last = slots.at(-1);
    const top = current && first ? slotTargetY(items, activeIndex, first, rectOf, current.height) : null;
    const bottom = current && last ? slotTargetY(items, activeIndex, last, rectOf, current.height) : null;
    // With nowhere to go (a non-owner shouldn't be able to drag at all),
    // pin it in place.
    const centre = current ? current.top + current.height / 2 : 0;
    dragBoundsRef.current = {
      minY: top === null ? 0 : Math.min(0, top - centre),
      maxY: bottom === null ? 0 : Math.max(0, bottom - centre),
    };
  }

  /**
   * Custom dnd-kit modifier that clamps the dragged entry's vertical
   * translation so it cannot leave the range computed at drag start. The
   * server is the authoritative validator regardless.
   */
  const restrictDragBounds: Modifier = useCallback(({ transform }) => {
    const bounds = dragBoundsRef.current;
    if (!bounds) return transform;
    return { ...transform, y: Math.max(bounds.minY, Math.min(bounds.maxY, transform.y)) };
  }, []);

  // Where the dragged row was last let go, until it has eased from there
  // into its place (see `SortableQueueEntry`).
  const releasedAtRef = useRef<QueueRowRelease | null>(null);

  /**
   * Note where the dragged row is as it's let go. dnd-kit calls this before
   * React renders the drop, so the row is still drawn where the pointer
   * left it.
   */
  function noteRelease({ active }: DragEndEvent | DragCancelEvent) {
    const id = String(active.id);
    const row = listRef.current?.querySelector(`[data-queue-item="${window.CSS.escape(id)}"]`);
    releasedAtRef.current = row ? { id, top: row.getBoundingClientRect().top } : null;
  }

  /** Where the row of entry `id` was let go, if it just was, which only the first ask learns. */
  const takeRelease = useCallback((id: string) => {
    const released = releasedAtRef.current;
    if (released?.id !== id) return null;
    releasedAtRef.current = null;
    return released.top;
  }, []);

  // What screen readers hear during a drag, in place of dnd-kit's defaults,
  // which name entries by id.
  const announcements = useMemo(
    () =>
      queueAnnouncements(queuedSpeakers, (active, id) =>
        activeQueueDrag(active)?.slots.find((slot) => slot.afterId === id),
      ),
    [queuedSpeakers],
  );

  // Whether the restore queue textarea is open
  const [showRestore, setShowRestore] = useState(false);
  const restoreTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [restoreText, setRestoreText] = useState('');
  // Set while a restore awaits the server's answer.
  const [restoring, setRestoring] = useState(false);
  const { showToast } = useToast();

  // Restore Queue is chair-only and unavailable while no agenda item is
  // current. Deriving this (rather than clearing `showRestore`) means a panel
  // left open when the meeting concludes collapses on its own, and reappears
  // with its draft intact if a new item is activated.
  const restoreOpen = isChair && showRestore && !notRunningReason;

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

  /**
   * Remove a queue entry (own entry, or any entry if chair). Stable across
   * renders so memo'd SortableQueueEntry children don't invalidate.
   */
  const handleRemoveEntry = useCallback(
    (entryId: string) => {
      socket?.emit('queue:remove', { id: entryId });
    },
    [socket],
  );

  // When hidden (not the active tab) or meeting state not yet loaded, render
  // only the empty tabpanel shell. Keeping the shell in the DOM avoids the
  // mount/unmount race on tab switch; skipping the inner content avoids
  // re-rendering the whole panel on every state broadcast while the user is
  // on another tab.
  if (hidden || !meeting) {
    return <div id="panel-queue" role="tabpanel" aria-label="Queue" hidden={hidden} className="p-4 sm:p-6 space-y-6" />;
  }

  /**
   * The queue as human-readable text — one line per entry,
   * "Type: topic (username)", with an EOM entry's topic ending in "(EOM)"
   * so Restore Queue keeps it EOM. Read by the chair dock's Copy Queue, which
   * owns the clipboard write and the "Copied" confirmation.
   */
  function queueAsText(): string {
    if (!meeting) return '';
    return queuedSpeakers
      .map(
        (e) =>
          `${entryTypeLabel(e.type)}: ${withEomMarker(e.topic, e.eom)} (${meeting.users[e.userId]?.handle ?? e.userId})`,
      )
      .join('\n');
  }

  /**
   * Restore the pasted queue in one `queue:restore`, which the server
   * accepts or refuses as a whole. Only as many entries as the queue has
   * room for are sent, and the paste stays open until the server accepts
   * it, so a refused restore can be corrected and retried.
   */
  function handleRestoreQueue() {
    if (!socket || !meeting || !restoreText.trim() || restoring) return;
    // Defensive: the affordance is hidden in these states, but a concurrent
    // conclusion could land between render and click.
    if (notRunningReason) return;

    const parsed = parseRestoreText(restoreText);
    if (parsed.length === 0) {
      setRestoreText('');
      setShowRestore(false);
      return;
    }
    const room = Math.max(0, MAX_QUEUE_ENTRIES - meeting.queue.orderedIds.length);
    if (room === 0) {
      showToast({ message: `The queue is full (at most ${MAX_QUEUE_ENTRIES} entries).` });
      return;
    }
    const payload: QueueRestorePayload = { entries: parsed.slice(0, room) };
    // JSON overstates the size of the MessagePack the socket sends, so
    // anything that passes this fits in one message.
    if (utf8ByteLength(JSON.stringify(payload)) > MAX_SOCKET_MESSAGE_BYTES) {
      showToast({ message: 'There is too much to restore at once. Restore the queue in smaller parts.' });
      return;
    }
    const dropped = parsed.length - payload.entries.length;
    if (dropped > 0) {
      showToast({
        variant: 'warning',
        message:
          `The queue only has room for ${room} more ${room === 1 ? 'entry' : 'entries'}, ` +
          `so the last ${dropped === 1 ? 'one was' : `${dropped} were`} not restored.`,
      });
    }

    setRestoring(true);
    socket.emit('queue:restore', payload, (response) => {
      setRestoring(false);
      if (response.ok) {
        setRestoreText('');
        setShowRestore(false);
      } else {
        showToast({ message: response.error ?? 'The queue could not be restored.' });
      }
    });
  }

  /**
   * Handle the end of a drag-and-drop reorder on the queue: move the entry
   * into the slot it was dropped in. The move names the entry it lands
   * after, rather than an index, so the server receives race-condition-safe
   * reorder commands, and the slot's type, which says which side of a group
   * header it was dropped on.
   */
  function handleDragEnd(event: DragEndEvent) {
    noteRelease(event);
    const { active, over } = event;
    const drag = activeQueueDrag(active);
    const slot = over ? drag?.slots.find((s) => s.afterId === over.id) : undefined;
    if (!drag || !slot || !meeting) return;
    const oldIndex = drag.activeIndex;
    const entry = queuedSpeakers[oldIndex];
    if (slot.index === oldIndex && slot.type === entry.type) return;

    const others = order.ids.filter((id) => id !== entry.id);
    const afterId = slot.index === 0 ? null : others[slot.index - 1];
    dispatch({ type: 'optimisticQueueReorder', oldIndex, newIndex: slot.index, entryType: slot.type });
    socket?.emit('queue:reorder', { id: entry.id, afterId, type: slot.type });
  }

  // Determine whether there are more agenda items after the current one.
  // Session headers are skipped — advancement only lands on actual items.
  const hasMoreAgendaItems = (() => {
    if (!currentAgendaItem) {
      return meeting.agenda.some((e) => isAgendaItem(e));
    }
    const currentIndex = meeting.agenda.findIndex((e) => isAgendaItem(e) && e.id === currentAgendaItem.id);
    for (let i = currentIndex + 1; i < meeting.agenda.length; i++) {
      if (isAgendaItem(meeting.agenda[i])) return true;
    }
    return false;
  })();

  // The chair dock's agenda step for the current state, if there is one.
  let chairAdvance: { label: string; primary: boolean; onClick: () => void } | null = null;
  if (currentAgendaItem) {
    chairAdvance = {
      // On the last item the same dialog is reused to record the final
      // item's conclusion; the label says so, since the action ends the
      // meeting rather than stepping to a next item.
      label: hasMoreAgendaItems ? 'Next Agenda Item' : 'Conclude meeting',
      primary: false,
      onClick: () => {
        // Always show the dialog so the chair can record (or edit) a
        // conclusion for the outgoing item, regardless of whether the queue
        // has entries that need clearing. Seed the draft from the outgoing
        // item's saved conclusion so revisits show what was last entered.
        setConclusionDraft(currentAgendaItem.conclusion ?? '');
        setShowAdvanceConfirm(true);
      },
    };
  } else if (!meeting.current.startedAt && meeting.agenda.some((e) => isAgendaItem(e))) {
    // Starting needs at least one actual item (sessions don't count). It is
    // the one thing to do before the meeting starts, so it takes the
    // primary style.
    chairAdvance = { label: 'Start Meeting', primary: true, onClick: () => handleNextAgendaItem() };
  }

  return (
    <div
      id="panel-queue"
      role="tabpanel"
      aria-label="Queue"
      // Exactly as tall as the page's scroller, so the panel scrolls its own
      // content instead, above the chair dock. The dock is a row of its own
      // rather than sticky inside the scrolling content, so nothing ever
      // scrolls behind it: a focused or scrolled-to queue row can't end up
      // hidden under the dock. Positioned, for the now strip to sit over the
      // top of the scrolling content.
      className="relative h-full flex flex-col"
      data-interaction-locked={interactionLocked || undefined}
      aria-busy={interactionLocked || undefined}
      onClickCapture={swallowWhileLocked}
      onPointerDownCapture={swallowWhileLocked}
      onKeyDownCapture={swallowWhileLocked}
    >
      {phoneTab && nowCardAway && <NowStrip />}

      {/* On a phone, the scroll padding keeps a row scrolled into view (as one
          being edited is) clear of the now strip, which may cover the top. */}
      <div
        ref={setScroller}
        className={
          presenting
            ? 'flex-1 min-h-0 overflow-hidden'
            : 'flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-6 max-sm:scroll-pt-16'
        }
      >
        {presenting ? (
          // --- Presentation mode: the stage ---
          // What a room needs from a projector, at a size it can read: the
          // now card over the head of the queue, filling the screen (see
          // `.tcq-stage` in index.css). The running poll's dialog, below, is
          // drawn at the same scale.
          <div className="tcq-stage flex h-full flex-col gap-3 px-6 pt-4 pb-3">
            <NowCard onRequestPoll={() => setShowPollSetup(true)} onShowPoll={showPoll} />
            <PresentedQueue entries={queuedSpeakers} />
          </div>
        ) : (
          <>
            {/* Participants request a poll from the now card with the same setup
              form chairs start one with (from the chair dock). */}
            <NowCard onRequestPoll={() => setShowPollSetup(true)} onShowPoll={showPoll} />

            {/* --- Poll Requests Section --- */}
            {visiblePollRequests.length > 0 && (
              <section aria-labelledby="poll-requests-heading">
                <h2
                  id="poll-requests-heading"
                  className="text-sm font-bold uppercase tracking-wider text-stone-700 dark:text-stone-300 select-none mb-1"
                >
                  Poll Requests
                </h2>
                <ul className="pl-3 space-y-1.5 max-sm:pl-0 max-sm:space-y-2">
                  {visiblePollRequests.map((request) => (
                    <PollRequestRow
                      key={request.id}
                      request={request}
                      requester={meeting.users[request.requesterId]}
                      isChair={isChair}
                      onOpen={() => openReview(request)}
                      dismissDisabled={requestGuard.disabled}
                      dismissDisabledReason={requestGuard.coolingDown ? POLL_REQUEST_COOLDOWN_REASON : undefined}
                      onDismiss={() =>
                        requestGuard.guard(request.id, () => socket?.emit('poll:dismissRequest', { id: request.id }))
                      }
                    />
                  ))}
                </ul>
              </section>
            )}

            {/* --- Speaker Entry Controls (docked in the footer on a phone) --- */}
            {!phone && <SpeakerControls onAddEntry={onAddEntry} onSavedTopic={onSavedTopic} />}

            {/* --- Speaker Queue Section --- */}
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
                <div className="mb-3 border border-stone-200 dark:border-stone-700 rounded-lg p-3 bg-white dark:bg-stone-900">
                  <label
                    htmlFor="restore-queue"
                    className="block text-xs font-medium text-stone-600 dark:text-stone-400 mb-1"
                  >
                    Paste queue items (one per line: "Type: topic")
                  </label>
                  <textarea
                    id="restore-queue"
                    ref={restoreTextareaRef}
                    value={restoreText}
                    onChange={(e) => setRestoreText(e.target.value)}
                    placeholder={
                      'New Topic: My discussion point\nClarifying Question: How does this work?\nReply: I agree with the previous speaker\nPoint of Order: We should timebox this'
                    }
                    rows={5}
                    // 16px on phones: iOS zooms the page into a smaller field it focuses.
                    className="w-full border border-stone-300 dark:border-stone-600 rounded px-3 py-2 text-sm max-sm:text-base mb-2
                         dark:bg-stone-700 dark:text-stone-100 font-mono"
                  />
                  <div className="flex items-center gap-3">
                    <button
                      onClick={handleRestoreQueue}
                      disabled={!restoreText.trim() || restoring}
                      className="bg-teal-700 text-white px-4 py-1.5 rounded text-sm font-medium
                           enabled:hover:bg-teal-800 transition-colors cursor-pointer
                           disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Add to Queue
                    </button>
                    <button
                      onClick={() => setShowRestore(false)}
                      className="text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100
                           transition-colors cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}

              {queuedSpeakers.length === 0 && !restoreOpen ? (
                <p className="text-stone-600 dark:text-stone-300 italic text-sm">The queue is empty.</p>
              ) : (
                <DndContext
                  sensors={sensors}
                  // Picks the drop slot under the dragged row, and reports the
                  // item it follows as `over` (see lib/queueLayout.ts).
                  collisionDetection={queueSlotCollision}
                  // Order matters: built-ins run first to lock the X axis and keep
                  // the ghost inside the queue list (the parent <ol>), then our
                  // custom modifier clamps Y to the legal range computed at drag
                  // start.
                  modifiers={[restrictToVerticalAxis, restrictToParentElement, restrictDragBounds]}
                  accessibility={{ announcements }}
                  onDragStart={handleDragStart}
                  onDragEnd={handleDragEnd}
                  onDragCancel={noteRelease}
                >
                  <SortableContext items={itemIds} strategy={sortingStrategy}>
                    <QueueDragPreviewProvider items={items} types={order.types}>
                      {/* Each run of entries of one type sits under a header naming
                    the type. A drag previews its result by moving rows and
                    headers to where the drop will put them, which
                    `projectQueueLayout` works out on the understanding that
                    rows of one run touch, and that a header's share of the
                    list runs from its top to its first row's. So no row or
                    header <li> has an outer margin (each is a `flow-root`,
                    which keeps its contents' margins inside it). */}
                      <ol ref={listRef} aria-label="Queued speakers">
                        {/* One flat list of headers and rows (not one per run), so
                      a row that changes run keeps its element. */}
                        {runs.flatMap((run, runIndex) => [
                          // Keyed so that a header survives a drop that moves its run.
                          <QueueGroupHeader key={`${run.type}-${run.ordinal}`} run={run} runIndex={runIndex} />,
                          ...queuedSpeakers.slice(run.start, run.start + run.count).map((entry, offset) => {
                            const index = run.start + offset;
                            const d = derivationsByEntryId.get(entry.id);
                            if (!d) return null;
                            return (
                              <SortableQueueEntry
                                key={entry.id}
                                entry={entry}
                                index={index}
                                isChair={isChair}
                                isOwnEntry={d.isOwnEntry}
                                canMoveUp={d.canMoveUp}
                                canMoveDown={d.canMoveDown}
                                canDrag={d.canDrag}
                                retypeTypes={retypeTypes}
                                dragOf={dragOf}
                                takeRelease={takeRelease}
                                viewerKey={ownerKey}
                                atSupportLimit={atSupportLimit}
                                onDelete={handleRemoveEntry}
                                initialEditing={autoEditEntryId === entry.id}
                                onEditingStarted={onAutoEditConsumed}
                              />
                            );
                          }),
                        ])}
                      </ol>
                    </QueueDragPreviewProvider>
                  </SortableContext>
                </DndContext>
              )}

              {/* Why non-Point-of-Order entries are unavailable, when they are. The
            no-agenda-item reason wins: it's the more fundamental one, and it
            applies to chairs too, so it isn't gated on `!isChair`. */}
              {notRunningReason ? (
                <p className="text-stone-500 dark:text-stone-400 italic text-sm mt-3">
                  {notRunningReason}. You can still raise a Point of Order.
                </p>
              ) : (
                meeting.queue.closed &&
                !isChair && (
                  <p className="text-stone-500 dark:text-stone-400 italic text-sm mt-3">
                    The queue is closed. You can still raise a Point of Order.
                  </p>
                )
              )}
            </section>
          </>
        )}

        {/* Advance agenda item confirmation modal — gives the chair somewhere to
          record the outgoing item's conclusion. The queue-clearing warning
          only renders when there are entries to clear. */}
        <dialog
          ref={advanceDialogRef}
          aria-label="Confirm agenda advancement"
          className="tcq-dialog w-[min(28rem,calc(100vw-2rem))] max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-lg
                   border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 p-6 text-left
                   shadow-lg dark:shadow-stone-950/50"
        >
          {showAdvanceContents && (
            <>
              <h3 className="text-lg font-semibold text-stone-800 dark:text-stone-200 mb-2">Next Agenda Item</h3>
              <label
                htmlFor="agenda-conclusion"
                className="block text-xs font-medium text-stone-600 dark:text-stone-400 mb-1"
              >
                Conclusion (optional)
              </label>
              <textarea
                id="agenda-conclusion"
                // Focus on open so the chair can start typing immediately
                // without having to click into the field.
                ref={dialogAutoFocus}
                value={conclusionDraft}
                onChange={(e) => setConclusionDraft(e.target.value)}
                maxLength={MAX_CONCLUSION_LENGTH}
                onKeyDown={(e) => {
                  // Ctrl/Cmd+Enter submits the dialog — the chair can advance
                  // without leaving the keyboard. A bare Enter keeps inserting
                  // newlines so multi-line conclusions still work.
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    confirmAdvance();
                  }
                }}
                placeholder="What was decided or concluded for this item?"
                rows={4}
                className="w-full border border-stone-300 dark:border-stone-600 rounded px-3 py-2 text-sm mb-3
                         dark:bg-stone-700 dark:text-stone-100"
              />
              {queuedSpeakers.length > 0 && (
                <p className="text-sm text-stone-600 dark:text-stone-400 mb-4">
                  Advancing to the next agenda item will clear the speaker queue ({queuedSpeakers.length}{' '}
                  {queuedSpeakers.length === 1 ? 'entry' : 'entries'}).
                </p>
              )}
              <div className="flex gap-3 justify-end">
                <button
                  onClick={() => setShowAdvanceConfirm(false)}
                  className="text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100
                           transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={confirmAdvance}
                  className="bg-red-600 text-white px-4 py-1.5 rounded text-sm font-medium
                           hover:bg-red-700 transition-colors cursor-pointer"
                >
                  Advance
                </button>
              </div>
            </>
          )}
        </dialog>

        {/* Poll setup modal — "Create poll" for chairs, "Request poll" for
          participants (lazy-loaded to keep the emoji picker and its data out of
          the main bundle) */}
        <dialog
          ref={pollSetupDialogRef}
          aria-label={pollSetupMode === 'request' ? 'Request poll' : 'Create poll'}

          className="tcq-dialog w-[min(28rem,calc(100vw-2rem))] max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-lg
                   border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-left
                   shadow-lg dark:shadow-stone-950/50"
        >
          {showPollSetupContents && (
            <Suspense fallback={<div className="p-6 text-stone-400">Loading&hellip;</div>}>
              <PollSetup
                mode={pollSetupMode}
                onCancel={() => setShowPollSetup(false)}
                onSubmitted={() => setShowPollSetup(false)}
              />
            </Suspense>
          )}
        </dialog>

        {/* Poll request review modal — the same setup form pre-filled from a
          pending request. Chairs can edit and approve (or dismiss);
          requesters can revise (or withdraw) their own. */}
        <dialog
          ref={reviewDialogRef}
          aria-label={isChair ? 'Review poll request' : 'Edit poll request'}
          className="tcq-dialog w-[min(36rem,calc(100vw-2rem))] max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-lg
                   border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-left
                   shadow-lg dark:shadow-stone-950/50"
        >
          {showReviewContents && reviewRequest && (
            <Suspense fallback={<div className="p-6 text-stone-400">Loading&hellip;</div>}>
              <PollSetup
                // Keyed on the snapshot so the form re-seeds only when a
                // different request (or a loaded revision) is opened.
                key={review!.id}
                mode={isChair ? 'approve' : 'request'}
                initial={review!}
                // If the requester revised the request, the snapshot's id is
                // gone server-side; approve their live request with exactly
                // what the chair sees in the form.
                approveRequestId={reviewRequest.id}
                requester={meeting.users[review!.requesterId]}
                notice={
                  reviewRevision
                    ? {
                        text: 'The requester has revised this request.',
                        actionLabel: 'Load revision',
                        onAction: () => setReview(reviewRevision),
                      }
                    : undefined
                }
                // A meeting runs one poll at a time — approving a second one
                // mid-poll would silently replace the first.
                submitDisabledReason={
                  isChair && meeting.poll
                    ? 'Stop the running poll first'
                    : requestGuard.coolingDown
                      ? POLL_REQUEST_COOLDOWN_REASON
                      : undefined
                }
                // Route the submit through the guard so a double-click (or a
                // click during another user's change) can't approve twice
                // or approve a revision the chair hasn't seen.
                beforeSubmit={() => {
                  let allowed = false;
                  requestGuard.guard(reviewRequest.id, () => {
                    allowed = true;
                  });
                  return allowed;
                }}
                secondaryAction={{
                  label: isChair ? 'Dismiss request' : 'Withdraw request',
                  disabled: requestGuard.disabled,
                  onClick: () =>
                    requestGuard.guard(reviewRequest.id, () => {
                      socket?.emit('poll:dismissRequest', { id: reviewRequest.id });
                      closeReview();
                    }),
                }}
                onCancel={() => closeReview()}
                onSubmitted={() => closeReview()}
              />
            </Suspense>
          )}
        </dialog>

        {/* Active poll modal — opens for everyone as a poll starts, centred
          on wider screens and a sheet along the bottom edge on phones
          (.tcq-sheet). Each viewer can hide it until they choose to vote. */}
        <dialog
          ref={activePollDialogRef}
          aria-label="Active poll"
          // In presentation mode the poll is a stage of its own, drawn at
          // the scale of the rest of the tab so the room can read it; its
          // width is on the spacing scale (36rem elsewhere) to grow with it.
          className={`tcq-dialog tcq-sheet w-[min(calc(var(--spacing)*144),calc(100vw-2rem))] max-h-[calc(100dvh-6rem)]
                   overflow-y-auto rounded-lg border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900
                   p-4 pt-2 sm:p-6 text-left shadow-lg dark:shadow-stone-950/50 ${presenting ? 'tcq-stage' : ''}`}
        >
          {showActivePollContents && <PollReactions onHide={hidePoll} />}
        </dialog>
      </div>

      {/* Below the scrolling content; see ChairDock for why it must stay
          inside this tabpanel, which holds for the docked entry buttons too.
          The poll's bar comes first, so that the rows below it stay put as a
          poll is hidden and shown. */}
      <QueueFooter>
        <PollBar onShow={showPoll} />
        {phoneTab && <SpeakerControls onAddEntry={onAddEntry} onSavedTopic={onSavedTopic} docked />}
        {isChair && !presenting && (
          <ChairDock
            compact={phone}
            onNextSpeaker={() => handleNextSpeaker()}
            nextSpeakerDisabled={nextSpeakerDisabled}
            advance={chairAdvance}
            onCreatePoll={currentAgendaItem && !meeting.poll ? () => setShowPollSetup(true) : null}
            onOpenRestore={openRestore}
            getQueueText={queueAsText}
          />
        )}
      </QueueFooter>
    </div>
  );
}

// -- Sortable queue entry component --

/**
 * Per-entry state that depends on the entry's position within the queue
 * (and on chair/ownership). Computed once at the panel level so children
 * receive memo-stable references and don't re-walk the queue per render.
 */
interface QueueEntryDerivations {
  isOwnEntry: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canDrag: boolean;
}

interface SortableQueueEntryProps extends QueueEntryDerivations {
  entry: QueueEntry;
  index: number;
  isChair: boolean;
  /** The types a chair may give the entry from its menu (see `retypeTypes` in QueuePanel). */
  retypeTypes: readonly QueueEntryType[];
  /** Works out the drag of the entry at an index (see `dragOf` in QueuePanel). */
  dragOf: (index: number) => QueueDrag;
  /**
   * Where the row was let go, in viewport pixels from the top, if it just
   * was, which it eases from once dropped (see `takeRelease` in QueuePanel).
   */
  takeRelease: (id: string) => number | null;
  /** The viewer, who may +1 others' EOM entries; null when no one is signed in. */
  viewerKey: UserKey | null;
  /** Whether the meeting holds as many +1s as it can (see `EomSupport`). */
  atSupportLimit: boolean;
  onDelete: (id: string) => void;
  /** When true, the entry renders in edit mode immediately. */
  initialEditing?: boolean;
  /** Called when the initial editing state has been consumed. */
  onEditingStarted?: () => void;
}

const SortableQueueEntry = memo(function SortableQueueEntry({
  entry,
  index,
  isChair,
  isOwnEntry,
  canMoveUp,
  canMoveDown,
  canDrag,
  retypeTypes,
  dragOf,
  takeRelease,
  viewerKey,
  atSupportLimit,
  onDelete,
  initialEditing = false,
  onEditingStarted,
}: SortableQueueEntryProps) {
  const { meeting } = useMeetingState();
  const socket = useSocket();

  // The entry is "pending" when the server has it in the initial-editing
  // state — the author just added it and hasn't finalised. All viewers see
  // a typing-indicator (bouncing dots) instead of the topic; the owner
  // additionally sees the inline editor. Save finalises the entry with a
  // `queue:edit`; Cancel and Escape remove it, as does the author's
  // disconnect.
  const isPending = entry.pending === true;

  // Open the editor automatically when:
  //   - this is the author's freshly-added pending entry (`isPending &&
  //     isOwnEntry`), or
  //   - the parent flagged this entry via `autoEditEntryId` (legacy /
  //     post-edit-pencil case).
  // Once cleared (Save/Cancel), `editing` goes false; the pending flag
  // also clears via the server delta, so we won't reopen.
  const shouldOpenInitially = (isPending && isOwnEntry) || initialEditing;
  const [editing, setEditing] = useState(shouldOpenInitially);
  // Both pending entries (server stamps the default-for-type as the
  // topic) and pencil-edits on already-saved entries pre-fill with the
  // current topic. The input is pre-selected on mount so the author can
  // either type over the default or submit it as-is. An EOM entry's topic
  // is shown with its "(EOM)" marker as ordinary text: the server derives
  // the flag from the submitted text, so deleting the marker clears it.
  const editableTopic = withEomMarker(entry.topic, entry.eom);
  const [editTopic, setEditTopic] = useState(shouldOpenInitially ? editableTopic : '');

  // When `initialEditing` or `isPending` flips on while we're not yet in
  // edit mode (e.g. the `queue:added` delta just arrived for the author's
  // own add), enter edit mode and notify the parent so it can clear
  // `autoEditEntryId`.
  useEffect(() => {
    if (shouldOpenInitially && !editing) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setEditTopic(editableTopic);
      setEditing(true);
    }
    if (initialEditing) {
      onEditingStarted?.();
    }
  }, [shouldOpenInitially, initialEditing]); // eslint-disable-line react-hooks/exhaustive-deps

  // Ref callback for the edit input — focuses and selects text only
  // on initial mount, not on re-renders.
  const editInputRef = useCallback((el: HTMLInputElement | null) => {
    if (el) {
      el.focus();
      el.select();
    }
  }, []);

  // `canMoveUp`, `canMoveDown`, and `canDrag` are computed once at the panel
  // level (see `derivationsByEntryId` in QueuePanel) and arrive here as
  // stable props. The drag handle is only rendered when at least one
  // direction is possible — this naturally hides it for non-owners and for
  // the no-valid-moves case (e.g. a single-entry queue, or an own entry
  // pinned at the bottom under a non-owner entry).

  /** Give the entry another type (chairs, from the entry's menu). */
  function handleChangeType(type: QueueEntryType) {
    socket?.emit('queue:edit', { id: entry.id, type });
  }

  /** Give or withdraw the viewer's +1 on this EOM entry. */
  function handleToggleSupport(supported: boolean) {
    socket?.emit('queue:support', { id: entry.id, supported });
  }

  const dragData = useMemo(() => queueDragData(dragOf, index), [dragOf, index]);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: entry.id,
    data: dragData,
    animateLayoutChanges,
    // Stays draggable while editing — owner/chair can reorder mid-edit and
    // the in-progress form state survives because the component is keyed by
    // entry.id in the parent list. The position/ownership rules in canDrag
    // still apply unchanged.
    disabled: !canDrag,
  });
  const preview = useContext(QueueDragPreviewContext);
  const projection = isDragging ? preview.projection : null;

  // Once dropped (or the drag is cancelled), the row eases from where it was
  // let go into wherever it now sits, which is where the drop put it.
  // Nothing else moves, as the drag preview already drew every other row in
  // its place (see `animateLayoutChanges`). The row's own transform is
  // cleared by then, so its rect is its new place.
  const rowRef = useRef<HTMLLIElement | null>(null);
  const settleRef = useRef<Animation | null>(null);
  const setRowRef = useCallback(
    (node: HTMLLIElement | null) => {
      setNodeRef(node);
      rowRef.current = node;
    },
    [setNodeRef],
  );
  useLayoutEffect(() => {
    if (isDragging) {
      // A row picked up again mid-settle follows the pointer at once.
      settleRef.current?.cancel();
      return;
    }
    const row = rowRef.current;
    const releasedTop = row ? takeRelease(entry.id) : null;
    if (!row || releasedTop === null) return;
    const offset = releasedTop - row.getBoundingClientRect().top;
    if (offset === 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    settleRef.current = row.animate([{ transform: `translateY(${offset}px)` }, { transform: 'none' }], {
      duration: 200,
      easing: 'ease',
    });
  }, [isDragging, entry.id, takeRelease]);

  // A keyboard drag moves the row to the middle of its drop slot's band, as
  // laid out when the drag began (see `queueSlotKeyboardCoordinates`), which
  // is between two items rather than where the drop will put it, so it's
  // drawn in its projected place instead. A pointer drag follows the pointer.
  // Either way the row is only moved, never scaled: dnd-kit scales a dragged
  // item to the size of the item it's over, which here may be a header.
  const keyboardSlot = preview.keyboard ? projection?.rowOffsets[index] : undefined;
  const style = {
    transform: CSS.Translate.toString(
      keyboardSlot === undefined ? transform : { x: 0, y: keyboardSlot, scaleX: 1, scaleY: 1 },
    ),
    transition,
  };

  // While this entry is dragged, the type it will take if dropped in the slot
  // it's in, which names the group it will join.
  const dropType = projection?.types[index] ?? entry.type;

  // For labels that repeat the topic. Memoised because it parses markdown.
  const plainTopic = useMemo(() => plainDisplayText(entry.topic), [entry.topic]);

  // Shared drag handle used in both display and editing modes. Cursor
  // direction reflects the legal moves for this entry's current position;
  // when no move is legal, the handle is omitted.
  const dragHandle = canDrag ? (
    <span
      className={`text-stone-400 dark:text-stone-500 hover:text-stone-600 dark:hover:text-stone-300 ${
        canMoveUp && canMoveDown ? 'cursor-ns-resize' : canMoveUp ? 'cursor-n-resize' : 'cursor-s-resize'
      } select-none text-sm leading-none`}
      aria-label={`Drag to reorder: ${plainTopic}`}
      {...attributes}
      {...listeners}
    >
      ⠿
    </span>
  ) : null;

  // Edit and type changes are withheld while the entry is pending: its
  // author's editor is open, and any `queue:edit` — a chair's included —
  // would finalise the entry with its placeholder topic under them.
  // Delete remains available so a chair can clean up an abandoned pending
  // entry (e.g. the author's socket survived disconnect-finalise somehow).
  const canEdit = (isOwnEntry || isChair) && !isPending;
  const canDelete = isOwnEntry || isChair;
  const changeableTypes = isChair && !isPending ? retypeTypes : NO_TYPES;
  const users = meeting?.users ?? {};

  /**
   * The row's <li>: the node dnd-kit measures and moves. It has no margin of
   * its own and is a `flow-root`, which keeps its contents' margins (the
   * premium wrapper's, a Point of Order's) inside it, as the queue's drag
   * preview needs (see the layout note where the list renders). While
   * dragged it rises above the rows and headers it passes.
   */
  const rowItem = (row: ReactNode) => (
    <li
      ref={setRowRef}
      style={style}
      data-queue-item={entry.id}
      className={`flow-root ${isDragging ? 'relative z-10' : ''}`}
    >
      {row}
    </li>
  );

  /** Open the inline edit form, pre-populated with current topic. */
  function startEditing() {
    setEditTopic(editableTopic);
    setEditing(true);
  }

  /**
   * Submit the edit and close the form.
   *
   * - Non-empty input on a pending entry: emit `queue:edit` with the
   *   typed topic. The server clears `pending` as part of handling the
   *   edit (any edit on a pending entry counts as the finalisation).
   * - Empty input on a pending entry: treat as cancel — remove the entry.
   *   The input is pre-filled with the default-for-type, so reaching
   *   empty requires the author to have deliberately cleared it.
   * - Non-pending pencil-edit: emit `queue:edit` with the topic; reject
   *   empty input (existing entries can't be edited to nothing).
   */
  function handleEditSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = editTopic.trim();
    if (isPending) {
      if (trimmed) {
        socket?.emit('queue:edit', { id: entry.id, topic: trimmed });
      } else {
        socket?.emit('queue:remove', { id: entry.id });
      }
      setEditing(false);
      return;
    }
    if (!trimmed) return;
    socket?.emit('queue:edit', { id: entry.id, topic: trimmed });
    setEditing(false);
  }

  /**
   * Cancel editing. For pending entries, remove the entry from the queue
   * (the entry only exists because the author was composing; cancelling
   * means they changed their mind). For non-pending entries, just close
   * the editor — the saved state is unchanged.
   */
  function handleEditCancel() {
    if (isPending) {
      socket?.emit('queue:remove', { id: entry.id });
      setEditing(false);
      return;
    }
    setEditing(false);
  }

  // --- Editing mode: inline form ---
  if (editing) {
    return rowItem(
      <QueueEntryRow
        entry={entry}
        index={index}
        users={users}
        isOwnEntry={isOwnEntry}
        viewerKey={viewerKey}
        leading={dragHandle}
      >
        <form onSubmit={handleEditSubmit} className="flex-1 flex items-center gap-2">
          <input
            type="text"
            value={editTopic}
            onChange={(e) => setEditTopic(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') handleEditCancel();
            }}
            // Pending entries allow empty submit (server falls through to
            // the default-for-type topic). Pencil-edits on already-saved
            // entries still require non-empty.
            required={!isPending}
            maxLength={MAX_QUEUE_TOPIC_LENGTH}
            aria-label="Topic description"
            // Focus and select all text on mount so the user can
            // immediately start typing. (For pending entries the input
            // starts empty, so the select is a no-op.)
            ref={editInputRef}
            // 16px on phones: iOS zooms the page into a smaller field it focuses.
            className={`border border-stone-300 dark:border-stone-600 rounded px-2 py-0.5 text-sm max-sm:text-base flex-1 min-w-[100px]
                         dark:bg-stone-700 dark:text-stone-100 ${inputValidation}`}
          />
          <button
            type="submit"
            className="text-xs text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300 font-medium cursor-pointer"
          >
            Save
          </button>
          <button
            type="button"
            onClick={handleEditCancel}
            className="text-xs text-stone-600 dark:text-stone-300 hover:text-stone-600 dark:hover:text-stone-300 cursor-pointer"
          >
            Cancel
          </button>
        </form>
      </QueueEntryRow>,
    );
  }

  // --- Display mode ---
  return rowItem(
    <QueueEntryRow
      entry={entry}
      index={index}
      users={users}
      isOwnEntry={isOwnEntry}
      viewerKey={viewerKey}
      // Authors don't +1 their own entries.
      onToggleSupport={viewerKey === null || isOwnEntry ? undefined : handleToggleSupport}
      plainTopic={plainTopic}
      atSupportLimit={atSupportLimit}
      lifted={isDragging}
      // Rendered only when the entry has at least one legal move from its
      // current position. The cursor advertises which directions are legal:
      // ns-resize for both, n-resize for up only, s-resize for down only.
      // The editing branch above has the same handle, so reordering stays
      // available mid-edit.
      leading={dragHandle}
      trailing={
        <>
          {/* While dragged into another type's group: the type it will take. */}
          {dropType !== entry.type && (
            <span
              className={`inline-flex shrink-0 items-center gap-1 rounded-full border border-current/30 px-2 py-0.5
                          text-xs font-semibold ${ENTRY_TYPE_STYLES[dropType].text}`}
            >
              <EntryTypeIcon type={dropType} className="h-3.5 w-3.5" />
              Becomes {QUEUE_ENTRY_LABELS[dropType]}
            </span>
          )}

          {(canEdit || canDelete || changeableTypes.length > 1) && (
            <QueueEntryMenu
              topic={plainTopic}
              type={entry.type}
              canEdit={canEdit}
              canDelete={canDelete}
              types={changeableTypes}
              onEdit={startEditing}
              onDelete={() => onDelete(entry.id)}
              onChangeType={handleChangeType}
            />
          )}
        </>
      }
    />,
  );
});

/** Map a queue entry type to its display label. */
function entryTypeLabel(type: string): string {
  return QUEUE_ENTRY_LABELS[type as QueueEntryType] ?? type;
}

/** Map a display label back to a queue entry type. Case-insensitive. */
function parseEntryType(label: string): QueueEntryType | null {
  switch (label.toLowerCase()) {
    case 'new topic':
      return 'topic';
    case 'reply':
      return 'reply';
    case 'clarifying question':
      return 'question';
    case 'point of order':
      return 'point-of-order';
    default:
      return null;
  }
}

/**
 * Parse pasted Restore Queue text into entries. Each line is "Type: topic"
 * or "Type: topic (author)"; any other line (including the "…and N more"
 * that ends a long remaining-queue snapshot in the Log) is skipped. Copy
 * writes the author as either a bare GitHub handle or a `provider:accountId`
 * key (for handle-less users): a key is passed through verbatim, and only a
 * bare handle is GitHub-normalised. An entry without an author is the
 * restoring chair's own. A final "(EOM)" or "(end of message)" is the
 * topic's EOM marker rather than an author, and stays in the topic for the
 * server to turn into the entry's flag.
 */
function parseRestoreText(text: string): QueueRestorePayload['entries'] {
  const entries: QueueRestorePayload['entries'] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const colonIndex = trimmed.indexOf(':');
    if (colonIndex === -1) continue;

    const type = parseEntryType(trimmed.slice(0, colonIndex).trim());
    let topic = trimmed.slice(colonIndex + 1).trim();
    let asUsername: string | undefined;
    const parenMatch = topic.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
    if (parenMatch && !isEomMarker(`(${parenMatch[2]})`)) {
      topic = parenMatch[1].trim();
      const ref = parenMatch[2].trim();
      asUsername = ref.includes(':') ? ref : normaliseGithubUsername(ref);
    }
    if (!type || !topic) continue;
    entries.push(asUsername === undefined ? { type, topic } : { type, topic, asUsername });
  }
  return entries;
}

// -- Drag preview --

interface QueueDragPreviewProviderProps {
  /** The queue list as drawn (see `queueItems`). */
  items: readonly QueueItem[];
  /** The queue's entry types, in order. */
  types: QueueEntryType[];
  children: ReactNode;
}

/**
 * Works out the queue's layout once the dragged entry is dropped in the slot
 * it's over (see `projectQueueLayout`), for the group headers and the
 * dragged row to follow. dnd-kit's context changes with every pointer move,
 * so this is its one subscriber in the list: the preview it provides
 * changes only when the drag's slot does, and the rows re-render no more
 * often than `useSortable` already makes them.
 */
function QueueDragPreviewProvider({ items, types, children }: QueueDragPreviewProviderProps) {
  const { active, over, droppableRects, activatorEvent } = useDndContext();
  const drag = activeQueueDrag(active);
  const activeIndex = drag?.activeIndex ?? -1;
  const slot = (over && drag?.slots.find((s) => s.afterId === over.id)) ?? null;
  const keyboard = activatorEvent instanceof KeyboardEvent;
  const preview = useMemo<QueueDragPreview>(
    () => ({
      dragging: activeIndex >= 0,
      keyboard,
      projection:
        activeIndex < 0 ? null : projectQueueLayout(types, items, (id) => droppableRects.get(id), activeIndex, slot),
    }),
    [types, items, droppableRects, activeIndex, slot, keyboard],
  );
  return <QueueDragPreviewContext value={preview}>{children}</QueueDragPreviewContext>;
}

// -- Group header --

interface QueueGroupHeaderProps {
  run: QueueRun;
  /** The run's place among the queue's runs, as `groupRuns` lists them. */
  runIndex: number;
}

/**
 * The header above a run of queue entries of one type (see
 * `QueueGroupLabel`). Hidden from assistive technology, which hears each
 * entry's type with its topic instead.
 *
 * It is also a drop target: dropped just after it, an entry starts its
 * group, and just before it, ends the group above (see lib/queueLayout.ts).
 * During a drag it moves and (when the drop would leave its run empty)
 * fades out with the projected layout, so the headers stay over the rows
 * they'll head once the entry is dropped. Its count stays as it is until
 * the drop, so it never counts an entry that may not end up in its group.
 * The movement is animated only during the drag: on the drop, the list
 * re-renders into the projected layout as the transform is cleared, so the
 * header doesn't move.
 */
const QueueGroupHeader = memo(function QueueGroupHeader({ run, runIndex }: QueueGroupHeaderProps) {
  const { dragging, projection } = useContext(QueueDragPreviewContext);
  const id = runHeaderId(run);
  const { setNodeRef } = useDroppable({ id });
  // Undefined while there's no projection; null when the header fades out.
  const offset = projection?.headerOffsets[runIndex];

  return (
    <li
      ref={setNodeRef}
      aria-hidden="true"
      data-queue-group={run.type}
      data-queue-item={id}
      className="flow-root"
      style={{
        transform: offset ? `translateY(${offset}px)` : undefined,
        opacity: offset === null ? 0 : undefined,
        transition: dragging ? 'transform 200ms ease, opacity 200ms ease' : undefined,
      }}
    >
      <QueueGroupLabel type={run.type} count={run.count} />
    </li>
  );
});

// -- Poll request row --

interface PollRequestRowProps {
  request: PollRequest;
  requester: import('@tcq/shared').User | undefined;
  isChair: boolean;
  /** Open the request in the review dialog (full text, editable), from Review or Edit. */
  onOpen: () => void;
  /** Dismiss (chair) or withdraw (requester) without opening it. */
  onDismiss: () => void;
  /** Greys out Dismiss/Withdraw during the debounce/cooldown window. */
  dismissDisabled?: boolean;
  /** Tooltip explaining why it's disabled (cooldown only). */
  dismissDisabledReason?: string;
}

/**
 * The shape both of a poll request's buttons share: 28px tall at the end of
 * its row on wider screens, and on a phone 36px tall, splitting the card's
 * last line between them.
 */
const POLL_REQUEST_BUTTON_CLASSES = `inline-flex h-7 items-center justify-center rounded border bg-white px-2.5 text-xs
  font-medium transition-colors max-sm:h-9 max-sm:flex-1 max-sm:text-sm dark:bg-stone-900`;

/**
 * One pending poll request: who asked, the topic on a single truncated
 * line, the option emoji, how long ago, and 2 buttons. **Review** (**Edit**
 * on the requester's own) opens the review dialog, which shows the full
 * topic and every option in the editable setup form — that's where a chair
 * reads the whole proposal and approves it. **Dismiss** (**Withdraw**)
 * drops the request without opening it.
 *
 * A pseudo-element stretches Review over the whole request, as `PollPill`
 * stretches Vote, so a click anywhere on the request but Dismiss opens it,
 * while assistive technology finds one button named Review. Dismiss sits
 * above the pseudo-element. Both buttons are described by the requester and
 * topic, which tell one request's buttons from another's.
 *
 * Wider screens lay the request out in a row. On a phone, which has no room
 * for that row, the request becomes a card: the topic on a line of its own,
 * then the requester, emoji, and age, then the 2 buttons side by side.
 */
function PollRequestRow({
  request,
  requester,
  isChair,
  onOpen,
  onDismiss,
  dismissDisabled = false,
  dismissDisabledReason,
}: PollRequestRowProps) {
  const requesterId = useId();
  const topicId = useId();
  const describedBy = `${requesterId} ${topicId}`;
  return (
    <li
      className="relative flex items-center gap-3 rounded-md border border-stone-200 bg-stone-50 py-1 pr-1 pl-3 text-sm
                 transition-colors has-[[data-open-request]:hover]:border-teal-500/60
                 has-[[data-open-request]:hover]:bg-stone-100 max-sm:flex-wrap max-sm:gap-y-2 max-sm:p-3
                 dark:border-stone-700 dark:bg-stone-800 dark:has-[[data-open-request]:hover]:bg-stone-700/70"
    >
      <span id={requesterId} className="shrink-0">
        <UserBadge user={requester} size={18} className="text-stone-700 dark:text-stone-200" />
      </span>
      <span
        id={topicId}
        className="min-w-0 flex-1 truncate text-stone-800 max-sm:order-first max-sm:basis-full max-sm:font-medium
                   dark:text-stone-100"
      >
        {request.topic ? (
          <InlineMarkdown>{request.topic}</InlineMarkdown>
        ) : (
          <span className="italic text-stone-500 dark:text-stone-400">No topic</span>
        )}
      </span>
      <span
        className="shrink-0 text-stone-500 dark:text-stone-400 tracking-wide"
        aria-label={`${request.options.length} options: ${request.options.map((o) => localiseDateTimes(o.label)).join(', ')}`}
      >
        {request.options.map((o) => o.emoji).join(' ')}
      </span>
      <RelativeTime timestamp={request.requestedAt} className="shrink-0 text-xs text-stone-500 dark:text-stone-400" />
      <div className="flex shrink-0 gap-2 max-sm:basis-full">
        <button
          type="button"
          onClick={onOpen}
          aria-describedby={describedBy}
          data-open-request
          className={`${POLL_REQUEST_BUTTON_CLASSES} cursor-pointer border-teal-600 text-teal-700 hover:bg-teal-50
                      after:absolute after:inset-0 after:rounded-md
                      dark:border-teal-500 dark:text-teal-400 dark:hover:bg-teal-950/40`}
        >
          {isChair ? 'Review' : 'Edit'}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-describedby={describedBy}
          disabled={dismissDisabled}
          title={dismissDisabledReason}
          className={`${POLL_REQUEST_BUTTON_CLASSES} relative z-10 border-stone-300 text-stone-600
                      enabled:cursor-pointer enabled:hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-50
                      dark:border-stone-600 dark:text-stone-400 dark:enabled:hover:bg-stone-800`}
        >
          {isChair ? 'Dismiss' : 'Withdraw'}
        </button>
      </div>
    </li>
  );
}
