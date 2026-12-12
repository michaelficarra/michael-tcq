/**
 * The speaker queue's entries, grouped by type under headers, which chairs,
 * and participants their own entries, can reorder, by dragging them or from
 * their ⋯ menus, and edit in place.
 */

import {
  createContext,
  memo,
  useState,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  type FormEvent,
  type ReactNode,
} from 'react';
import {
  DndContext,
  useDndContext,
  useDroppable,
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
import {
  QUEUE_ENTRY_TYPES,
  QUEUE_ENTRY_LABELS,
  countSupporters,
  meetingNotRunningReason,
  queueMoveError,
  userKey,
  MAX_EOM_SUPPORTERS,
  MAX_QUEUE_TOPIC_LENGTH,
  withEomMarker,
  type QueueEntry,
  type QueueEntryType,
  type User,
  type UserKey,
} from '@tcq/shared';
import { useMeetingState, useMeetingDispatch, useIsChair } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useQueueMoveHold } from '../hooks/useAdvanceAction.js';
import { useDragSensors } from '../hooks/useDragSensors.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { DeleteQueueEntryDialog } from './DeleteQueueEntryDialog.js';
import { DragHandle } from './DragHandle.js';
import { EditActions } from './EditActions.js';
import { CHIP_CLASSES, ENTRY_TYPE_STYLES, EntryTypeIcon, QueueGroupLabel } from './entryTypes.js';
import { MoveEntryDialog } from './MoveEntryDialog.js';
import { moveMenuEntries } from './moveMenuEntries.js';
import { QueueEntryMenu } from './QueueEntryMenu.js';
import { QueueEntryRow } from './QueueEntryRow.js';
import { inputValidation, textField } from '../lib/inputStyles.js';
import type { GroupEnd, GroupEnds } from '../lib/moves.js';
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
  type DropSlot,
  type QueueDrag,
  type QueueItem,
  type QueueLayoutProjection,
  type QueueRun,
} from '../lib/queueLayout.js';
import { queueEndSlot, queueGroupEnds, queueMoves } from '../lib/queueMoves.js';
import { prefersReducedMotion } from '../lib/reducedMotion.js';
import { slidesAside } from '../lib/rowStyles.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';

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

interface SpeakerQueueListProps {
  /** The queue's entries, in order, the same array for as long as the queue is unchanged. */
  entries: QueueEntry[];
  /** Whether entries have handles to drag them by (see `useDragHandles`). Their ⋯ menus move them either way. */
  reorderable: boolean;
}

/** The queue's entries as a sortable list, in the Queue tab's Speaker Queue section. */
export function SpeakerQueueList({ entries: queuedSpeakers, reorderable }: SpeakerQueueListProps) {
  const { meeting, user } = useMeetingState();
  const dispatch = useMeetingDispatch();
  const isChair = useIsChair();
  const socket = useSocket();
  // Set while no agenda item is current, when only a Point of Order may be queued.
  const notRunningReason = meeting && meetingNotRunningReason(meeting.current);
  const queue = meeting?.queue;
  // The entry the Move dialog is open for.
  const [movingId, setMovingId] = useState<string | null>(null);
  const closeMove = useCallback(() => setMovingId(null), []);
  const moveHeld = useQueueMoveHold();
  // The entry that the delete confirmation is open for.
  const [deletingId, setDeletingId] = useState<string | null>(null);

  // The queue's ids, types, and owners, its runs of one type (each drawn
  // under a header), the list as drawn, whose items — headers included — are
  // the drag's sortable items, and the sorting strategy that previews a drag
  // across them (see lib/queueLayout.ts).
  const order = useMemo(
    () => ({
      ids: queuedSpeakers.map((e) => e.id),
      types: queuedSpeakers.map((e) => e.type),
      owners: queuedSpeakers.map((e) => e.userId),
    }),
    [queuedSpeakers],
  );
  const runs = useMemo(() => groupRuns(order.types), [order]);
  const items = useMemo(() => queueItems(order.ids, runs), [order, runs]);
  const itemIds = useMemo(() => items.map((item) => item.id), [items]);
  const sortingStrategy = useMemo(() => groupedSortingStrategy(order.types, items), [order, items]);

  // Per-entry move/edit eligibility, computed once for the list rather than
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
      // `queueMoveError`, which the drag, the menu, and the server all apply).
      const canMoveUp = isChair ? i > 0 : isOwnEntry && i > 0 && queuedSpeakers[i - 1].userId === entry.userId;
      const canMoveDown = (isChair || isOwnEntry) && i < n - 1;
      const canMove = canMoveUp || canMoveDown;
      map.set(entry.id, { isOwnEntry, canMoveUp, canMoveDown, canMove });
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

  /**
   * Why the viewer may not move the entry at index `from` to `to` as an entry
   * of `type`, or null if they may: the rule the server checks, so that the
   * drag and the menu offer only what the server will accept.
   */
  const moveError = useCallback(
    (from: number, to: number, type: QueueEntryType) =>
      queueMoveError(order, from, to, type, { isChair, key: ownerKey }),
    [order, isChair, ownerKey],
  );

  /**
   * The drag of the entry at `activeIndex`: the list as drawn, and the drop
   * slots the viewer may use (see `moveError`). Each row carries this in its
   * dnd-kit data (see `queueDragData`), so the drag is worked out afresh if
   * the queue changes during it.
   */
  const dragOf = useCallback(
    (activeIndex: number): QueueDrag => {
      const slots = dropSlots(items, order.types, activeIndex).filter(
        (slot) => moveError(activeIndex, slot.index, slot.type) === null,
      );
      return { items, activeIndex, slots };
    },
    [order, items, moveError],
  );

  /** Whether the entry at `index` can go to either end of its group, for its menu. */
  const groupEndsOf = useCallback(
    (index: number) => queueGroupEnds(runs, index, (to, type) => moveError(index, to, type)),
    [runs, moveError],
  );

  /** How the entry with `id` can be moved, for the Move dialog, or null if it can't be, as once it has left the queue. */
  const movesOf = useCallback(
    (id: string) => {
      const index = order.ids.indexOf(id);
      return index === -1 ? null : queueMoves(queuedSpeakers, dragOf(index));
    },
    [order, queuedSpeakers, dragOf],
  );

  /**
   * Move the entry at `from` to the index and type of `to`, however the
   * viewer chose it. The move names the entry it lands after, rather than an
   * index, so the server receives race-condition-safe reorder commands, and
   * the type, which says which side of a group header it lands on.
   */
  const moveEntry = useCallback(
    (from: number, to: Pick<DropSlot, 'index' | 'type'>) => {
      const entry = queuedSpeakers[from];
      if (to.index === from && to.type === entry.type) return;
      const others = order.ids.filter((id) => id !== entry.id);
      const afterId = to.index === 0 ? null : others[to.index - 1];
      dispatch({ type: 'optimisticQueueReorder', oldIndex: from, newIndex: to.index, entryType: to.type });
      socket?.emit('queue:reorder', { id: entry.id, afterId, type: to.type });
    },
    [order, queuedSpeakers, dispatch, socket],
  );

  /** Move the entry at `index` to an end of its group, from its menu. */
  const moveToEnd = useCallback(
    (index: number, end: GroupEnd) => moveEntry(index, queueEndSlot(runs, index, end)),
    [runs, moveEntry],
  );

  /** Move the entry that the Move dialog is open for to the place chosen there. */
  function moveToPlace(placeId: string) {
    if (movingId === null) return;
    const from = order.ids.indexOf(movingId);
    const slot = dragOf(from).slots.find((s) => s.afterId === placeId);
    if (slot) moveEntry(from, slot);
  }

  // The Move dialog closes once its entry leaves the queue, as when it is
  // deleted or called, or has nowhere left that the viewer may move it.
  // Forgetting the entry, rather than only hiding the dialog, keeps it from
  // opening by itself if the queue later gives the entry somewhere to go.
  if (movingId !== null && !(derivationsByEntryId.get(movingId)?.canMove && movesOf(movingId))) setMovingId(null);

  // Likewise, the delete confirmation closes once its entry leaves the queue,
  // or the viewer, no longer a chair, may not delete it.
  const deleting = deletingId === null ? undefined : queuedSpeakers.find((entry) => entry.id === deletingId);
  const canDelete = deleting !== undefined && (isChair || deleting.userId === ownerKey);
  if (deletingId !== null && !canDelete) setDeletingId(null);

  // Drag-and-drop sensors with keyboard support for accessibility.
  // The arrow keys step the dragged entry from one drop slot to the next.
  const sensors = useDragSensors(queueSlotKeyboardCoordinates);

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

  /** Delete the entry that the delete confirmation is open for. */
  function confirmDelete() {
    if (deletingId !== null) socket?.emit('queue:remove', { id: deletingId });
    setDeletingId(null);
  }

  // The tab renders this only once the meeting has loaded (see MeetingTab).
  if (!meeting) return null;

  /** Handle the end of a drag: move the entry into the slot it was dropped in. */
  function handleDragEnd(event: DragEndEvent) {
    noteRelease(event);
    const { active, over } = event;
    const drag = activeQueueDrag(active);
    const slot = over ? drag?.slots.find((s) => s.afterId === over.id) : undefined;
    if (drag && slot) moveEntry(drag.activeIndex, slot);
  }

  return (
    <>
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
                      canMove={d.canMove}
                      reorderable={reorderable}
                      retypeTypes={retypeTypes}
                      dragOf={dragOf}
                      takeRelease={takeRelease}
                      groupEndsOf={groupEndsOf}
                      onMove={setMovingId}
                      onMoveToEnd={moveToEnd}
                      viewerKey={ownerKey}
                      atSupportLimit={atSupportLimit}
                      users={meeting.users}
                      onDelete={setDeletingId}
                    />
                  );
                }),
              ])}
            </ol>
          </QueueDragPreviewProvider>
        </SortableContext>
      </DndContext>
      <MoveEntryDialog
        entryId={movingId}
        movesOf={movesOf}
        holdReason={moveHeld ? 'The queue just advanced' : undefined}
        onMove={moveToPlace}
        onClose={closeMove}
      />
      <DeleteQueueEntryDialog
        entry={canDelete ? deleting : null}
        viewerKey={ownerKey}
        users={meeting.users}
        onConfirm={confirmDelete}
        onCancel={() => setDeletingId(null)}
      />
    </>
  );
}

// -- Sortable queue entry component --

/**
 * Per-entry state that depends on the entry's position within the queue
 * (and on chair/ownership). Computed once for the list so children
 * receive memo-stable references and don't re-walk the queue per render.
 */
interface QueueEntryDerivations {
  isOwnEntry: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  /** Whether the viewer can move the entry anywhere at all, by its handle or from its menu. */
  canMove: boolean;
}

interface SortableQueueEntryProps extends QueueEntryDerivations {
  entry: QueueEntry;
  index: number;
  isChair: boolean;
  /** Whether the row has a handle to drag it by, if it can move (see `useDragHandles`). */
  reorderable: boolean;
  /** The types a chair may give the entry from its menu (see `retypeTypes` in SpeakerQueueList). */
  retypeTypes: readonly QueueEntryType[];
  /** Works out the drag of the entry at an index (see `dragOf` in SpeakerQueueList). */
  dragOf: (index: number) => QueueDrag;
  /**
   * Where the row was let go, in viewport pixels from the top, if it just
   * was, which it eases from once dropped (see `takeRelease` in SpeakerQueueList).
   */
  takeRelease: (id: string) => number | null;
  /** Whether the entry at an index can go to either end of its group (see `groupEndsOf` in SpeakerQueueList). */
  groupEndsOf: (index: number) => GroupEnds;
  /** Open the Move dialog for an entry. */
  onMove: (id: string) => void;
  /** Move the entry at an index to an end of its group. */
  onMoveToEnd: (index: number, end: GroupEnd) => void;
  /** The viewer, who may +1 others' EOM entries; null when no one is signed in. */
  viewerKey: UserKey | null;
  /** Whether the meeting holds as many +1s as it can (see `EomSupport`). */
  atSupportLimit: boolean;
  /**
   * The meeting's users, to name the entry's author. Passed in rather than
   * read from the meeting, which would draw every row again at every change.
   */
  users: Readonly<Record<UserKey, User>>;
  /** Open the delete confirmation for an entry. */
  onDelete: (id: string) => void;
}

const SortableQueueEntry = memo(function SortableQueueEntry({
  entry,
  index,
  isChair,
  isOwnEntry,
  canMoveUp,
  canMoveDown,
  canMove,
  reorderable,
  retypeTypes,
  dragOf,
  takeRelease,
  groupEndsOf,
  onMove,
  onMoveToEnd,
  viewerKey,
  atSupportLimit,
  users,
  onDelete,
}: SortableQueueEntryProps) {
  const socket = useSocket();

  // The entry is "pending" when the server has it in the initial-editing
  // state — the author just added it and hasn't finalised. All viewers see
  // a typing-indicator (bouncing dots) instead of the topic; the owner
  // additionally sees the inline editor. Save finalises the entry with a
  // `queue:edit`; Cancel and Escape remove it, as does the author's
  // disconnect.
  const isPending = entry.pending === true;

  // Open the editor automatically on the author's freshly-added entry, and
  // when the row is already on screen as it turns out to be the author's own
  // pending entry. Once cleared (Save/Cancel), `editing` goes false; the
  // pending flag also clears via the server delta, so we won't reopen.
  // Adjusted while rendering.
  const ownPending = isPending && isOwnEntry;
  const [editing, setEditing] = useState(ownPending);
  const [wasOwnPending, setWasOwnPending] = useState(ownPending);
  if (ownPending !== wasOwnPending) {
    setWasOwnPending(ownPending);
    if (ownPending) setEditing(true);
  }

  // `canMoveUp`, `canMoveDown`, and `canMove` are computed once for the list
  // (see `derivationsByEntryId` in SpeakerQueueList) and arrive here as
  // stable props. The drag handle and the menu's move items are only rendered
  // when at least one direction is possible — this naturally hides them for
  // non-owners and for the no-valid-moves case (e.g. a single-entry queue, or
  // an own entry pinned at the bottom under a non-owner entry).
  const draggable = canMove && reorderable;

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
    // entry.id in the parent list. The position/ownership rules in canMove
    // still apply unchanged.
    disabled: !draggable,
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
    if (offset === 0 || prefersReducedMotion()) return;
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
  const dragHandle = draggable ? (
    <DragHandle
      label={`Drag to reorder: ${plainTopic}`}
      directions={canMoveUp && canMoveDown ? 'both' : canMoveUp ? 'up' : 'down'}
      attributes={attributes}
      listeners={listeners}
    />
  ) : null;

  // Edit and type changes are withheld while the entry is pending: its
  // author's editor is open, and any `queue:edit` — a chair's included —
  // would finalise the entry with its placeholder topic under them.
  // Delete remains available so a chair can clean up an abandoned pending
  // entry (e.g. the author's socket survived disconnect-finalise somehow).
  const canEdit = (isOwnEntry || isChair) && !isPending;
  const canDelete = isOwnEntry || isChair;
  const changeableTypes = isChair && !isPending ? retypeTypes : NO_TYPES;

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
      className={`flow-root ${slidesAside} ${isDragging ? 'relative z-10' : ''}`}
    >
      {row}
    </li>
  );

  const startEditing = () => setEditing(true);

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
        <QueueEntryEditor entry={entry} onClose={() => setEditing(false)} />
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
            <span className={`${CHIP_CLASSES} border border-current/30 ${ENTRY_TYPE_STYLES[dropType].text}`}>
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
              moveEntries={
                canMove
                  ? () =>
                      moveMenuEntries({
                        onMoveTo: () => onMove(entry.id),
                        toEnd: { ends: groupEndsOf(index), onMove: (end) => onMoveToEnd(index, end) },
                      })
                  : undefined
              }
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
      className={`flow-root ${slidesAside}`}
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

interface QueueEntryEditorProps {
  entry: QueueEntry;
  /** Close the editor: once the server has accepted the edit, or on Cancel. */
  onClose: () => void;
}

/**
 * The form for editing `entry`'s topic, in its row: for its author's
 * finishing a pending entry, or a pencil-edit of a saved one.
 */
function QueueEntryEditor({ entry, onClose }: QueueEntryEditorProps) {
  const socket = useSocket();
  const { submit } = useSubmission();
  const isPending = entry.pending === true;
  // Both pending entries (server stamps the default-for-type as the
  // topic) and pencil-edits on already-saved entries pre-fill with the
  // current topic. The input is pre-selected on mount so the author can
  // either type over the default or submit it as-is. An EOM entry's topic
  // is shown with its "(EOM)" marker as ordinary text: the server derives
  // the flag from the submitted text, so deleting the marker clears it.
  const [topic, setTopic] = useState(() => withEomMarker(entry.topic, entry.eom));

  // Ref callback for the input — focuses and selects text only on initial
  // mount, not on re-renders.
  const inputRef = useCallback((el: HTMLInputElement | null) => {
    if (el) {
      el.focus();
      el.select();
    }
  }, []);

  /**
   * Submit the edit, closing the form once the server accepts it.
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
  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = topic.trim();
    if (trimmed) submit('queue:edit', { id: entry.id, topic: trimmed }, onClose);
    else if (isPending) handleCancel();
  }

  /**
   * Cancel editing. For pending entries, remove the entry from the queue
   * (the entry only exists because the author was composing; cancelling
   * means they changed their mind). For non-pending entries, just close
   * the editor — the saved state is unchanged.
   */
  function handleCancel() {
    if (isPending) socket?.emit('queue:remove', { id: entry.id });
    onClose();
  }

  return (
    <form onSubmit={handleSubmit} className="flex-1 flex items-center gap-2">
      <input
        type="text"
        value={topic}
        onChange={(e) => setTopic(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') handleCancel();
        }}
        // Submitting a pending entry empty cancels it. Pencil-edits on
        // already-saved entries still require non-empty.
        required={!isPending}
        maxLength={MAX_QUEUE_TOPIC_LENGTH}
        aria-label="Topic description"
        // Focus and select all text on mount so the user can
        // immediately start typing over it.
        ref={inputRef}
        // 16px on phones: iOS zooms the page into a smaller field it focuses.
        className={`${textField} px-2 py-0.5 max-sm:text-base flex-1 min-w-[100px] ${inputValidation}`}
      />
      <EditActions onCancel={handleCancel} />
    </form>
  );
}
