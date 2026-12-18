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
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import { CSS } from '@dnd-kit/utilities';
import {
  QUEUE_ENTRY_TYPES,
  QUEUE_ENTRY_LABELS,
  countSupporters,
  queueMoveError,
  userKey,
  MAX_SUPPORTERS,
  type QueueEntry,
  type QueueEntryType,
  type User,
  type UserKey,
} from '@tcq/shared';
import { useMeetingState, useMeetingDispatch, useIsChair } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useTopicEditing } from '../contexts/TopicDraftsContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { useFormsInSheet } from '../contexts/FormSheetContext.js';
import { useAbandonEntry } from '../hooks/useAbandonEntry.js';
import { useQueueMoveHold } from '../hooks/useAdvanceAction.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useDragSensors } from '../hooks/useDragSensors.js';
import { menuButtonIn, useReturnFocus } from '../hooks/useReturnFocus.js';
import { STEADY_MEASURING } from '../hooks/useSteadyDrag.js';
import { DeleteQueueEntryDialog } from './DeleteQueueEntryDialog.js';
import { DragHandle } from './DragHandle.js';
import { CHIP_CLASSES, ENTRY_TYPE_STYLES, EntryTypeIcon, QueueGroupLabel } from './entryTypes.js';
import { KeepPlace } from './KeepPlace.js';
import { MoveEntryDialog } from './MoveEntryDialog.js';
import { moveMenuEntries } from './moveMenuEntries.js';
import { QueueEntryMenu } from './QueueEntryMenu.js';
import { QueueEntryRow } from './QueueEntryRow.js';
import { TopicEditor } from './TopicEditor.js';
import { SheetedTopicEditor } from './SheetedTopicEditor.js';
import { entryTitle } from '../lib/entryTitle.js';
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
  queueSlotDrag,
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
import { restrictToList } from '../lib/restrictToList.js';
import { slidesAside } from '../lib/rowStyles.js';
import { QUEUE_JUST_CHANGED } from '../lib/unavailable.js';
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

/** The queue's entries as a sortable list, in the Queue tab's Speaker queue section. */
export function SpeakerQueueList({ entries: queuedSpeakers, reorderable }: SpeakerQueueListProps) {
  const { meeting, user, addedHere } = useMeetingState();
  const dispatch = useMeetingDispatch();
  const isChair = useIsChair();
  const socket = useSocket();
  const { showToast } = useToast();
  const disconnected = useDisconnectedReason();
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

  // Whether the meeting holds as many +1s as the server allows, which
  // disables giving another. Computed here once rather than in every row.
  const agenda = meeting?.agenda;
  const current = meeting?.current;
  const pointsOfOrder = meeting?.pointsOfOrder;
  const atSupportLimit = useMemo(
    () =>
      agenda !== undefined &&
      queue !== undefined &&
      current !== undefined &&
      countSupporters({ agenda, queue, current, pointsOfOrder }) >= MAX_SUPPORTERS,
    [agenda, queue, current, pointsOfOrder],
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
   *
   * Without a connection, the entry stays where it is. Nothing that moves one
   * can be used then, but a drag may be under way as the connection goes.
   */
  const moveEntry = useCallback(
    (from: number, to: Pick<DropSlot, 'index' | 'type'>) => {
      const entry = queuedSpeakers[from];
      if (to.index === from && to.type === entry.type) return;
      if (disconnected) {
        showToast({ message: disconnected });
        return;
      }
      const others = order.ids.filter((id) => id !== entry.id);
      const afterId = to.index === 0 ? null : others[to.index - 1];
      dispatch({ type: 'optimisticQueueReorder', oldIndex: from, newIndex: to.index, entryType: to.type });
      socket?.emit('queue:reorder', { id: entry.id, afterId, type: to.type });
    },
    [order, queuedSpeakers, disconnected, dispatch, showToast, socket],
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

  // How a drag finds the slot it's in, going by the dragged row's height when
  // it was picked up (see lib/queueLayout.ts).
  const [slotDrag] = useState(queueSlotDrag);

  // Drag-and-drop sensors with keyboard support for accessibility.
  // The arrow keys step the dragged entry from one drop slot to the next.
  const sensors = useDragSensors(slotDrag.coordinateGetter);

  // The queue's <ol>, whose items `handleDragStart` measures.
  const listRef = useRef<HTMLOListElement | null>(null);

  // How far up and down the dragged row may be dragged, in pixels: as far as
  // the first and last slots the viewer may drop it in. `null` means
  // unrestricted (a chair's drag, which may drop anywhere). Set afresh as
  // each drag starts.
  const dragBoundsRef = useRef<{ minY: number; maxY: number } | null>(null);

  /** Called when a drag starts — note the row's height, and bound a participant's drag. */
  function handleDragStart(event: DragStartEvent) {
    // Measure the items rather than count row heights, since group headers
    // sit between some of them.
    const rectOf = (itemId: string) =>
      listRef.current?.querySelector(`[data-queue-item="${window.CSS.escape(itemId)}"]`)?.getBoundingClientRect();
    const current = rectOf(String(event.active.id));
    slotDrag.pickUp(current?.height ?? null);

    dragBoundsRef.current = null;
    const drag = activeQueueDrag(event.active);
    if (isChair || !drag) return;
    const { activeIndex, slots } = drag;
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
        collisionDetection={slotDrag.collisionDetection}
        // Order matters: the first 2 lock the X axis and keep the ghost at
        // the queue list (the parent <ol>), then the last clamps Y to the
        // legal range computed at drag start.
        modifiers={[restrictToVerticalAxis, restrictToList, restrictDragBounds]}
        accessibility={{ announcements }}
        measuring={STEADY_MEASURING}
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
            <KeepPlace listRef={listRef} order={[items]}>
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
                        addedHere={addedHere.has(entry.id)}
                        canMoveUp={d.canMoveUp}
                        canMoveDown={d.canMoveDown}
                        canMove={d.canMove}
                        reorderable={reorderable}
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
            </KeepPlace>
          </QueueDragPreviewProvider>
        </SortableContext>
      </DndContext>
      <MoveEntryDialog
        entryId={movingId}
        movesOf={movesOf}
        holdReason={moveHeld ? QUEUE_JUST_CHANGED : undefined}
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
  /** Whether the viewer added the entry in this window, where they then write its topic. */
  addedHere: boolean;
  /** Whether the row has a handle to drag it by, if it can move (see `useDragHandles`). */
  reorderable: boolean;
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
  addedHere,
  canMoveUp,
  canMoveDown,
  canMove,
  reorderable,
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
  const abandonEntry = useAbandonEntry();
  const disconnected = useDisconnectedReason();

  // The entry is "pending" when the server has it in the initial-editing
  // state — the author just added it and hasn't finalised. All viewers see
  // a typing-indicator (bouncing dots) instead of the topic; in the window
  // that it was added in, the author sees the inline editor, or, on a phone,
  // has it in a sheet over a row like everyone else's. Save finalises the
  // entry with a `queue:edit`; Cancel and Escape give up on it, which removes
  // it (see `useAbandonEntry`). The entry waits for an author who loses their
  // connection. If it is called first, all of this carries on in the now card.
  const isPending = entry.pending === true;

  // Once closed (Save/Cancel), the editor doesn't open by itself again, as
  // the pending flag also clears via the server delta.
  const [editing, setEditing] = useTopicEditing(entry.id, isPending && isOwnEntry && addedHere, isOwnEntry || isChair);
  const editsInSheet = useFormsInSheet();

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
    disabled: !draggable || disconnected !== undefined,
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
  const title = entryTitle(entry);
  const plainTopic = useMemo(() => plainDisplayText(title), [title]);

  // Shared drag handle used in both display and editing modes. Cursor
  // direction reflects the legal moves for this entry's current position;
  // when no move is legal, the handle is omitted.
  const dragHandle = draggable ? (
    <DragHandle
      label={`Drag to reorder: ${plainTopic}`}
      directions={canMoveUp && canMoveDown ? 'both' : canMoveUp ? 'up' : 'down'}
      // While the entry is dragged, letting it go is what says why.
      unavailable={isDragging ? undefined : disconnected}
      attributes={attributes}
      listeners={listeners}
    />
  ) : null;

  // Edit and type changes are withheld from chairs while the entry is pending:
  // its author's editor is open, and any `queue:edit` would finalise the entry
  // with its placeholder topic under them. The author has Edit for when their
  // editor isn't in this window, as when they have closed the one it was in.
  // Delete remains available so a chair can clean up after an author who has
  // left for good.
  const canEdit = isOwnEntry || (isChair && !isPending);
  const canDelete = isOwnEntry || isChair;
  // Any type, since the entry then moves as far as its new one needs (see
  // `indexAfterTypeChange`).
  const changeableTypes = isChair && !isPending ? QUEUE_ENTRY_TYPES : NO_TYPES;

  const returnFocus = useReturnFocus(editing, () => menuButtonIn(rowRef.current));
  const startEditing = () => {
    returnFocus();
    setEditing(true);
  };
  const finishEditing = () => setEditing(false);

  /**
   * Close the editor without saving: a new entry leaves the queue, and a saved
   * one keeps the topic it has. The server decides which it is, as it may have
   * accepted a save that this page has yet to hear about.
   */
  function cancelEditing() {
    if (isPending) abandonEntry(entry.id);
    finishEditing();
  }

  /**
   * The row's <li>: the node dnd-kit measures and moves. It has no margin of
   * its own and is a `flow-root`, which keeps its contents' margins (the
   * premium wrapper's) inside it, as the queue's drag preview needs (see the
   * layout note where the list renders). While dragged it rises above the rows
   * and headers it passes. On a phone, it also holds what hands the entry's
   * editor to the sheet.
   */
  const rowItem = (row: ReactNode) => (
    <li
      ref={setRowRef}
      style={style}
      data-queue-item={entry.id}
      data-focus-home=""
      className={`flow-root ${slidesAside} ${isDragging ? 'relative z-10' : ''}`}
    >
      {row}
      {editing && editsInSheet && (
        <SheetedTopicEditor
          placeRef={rowRef}
          entry={entry}
          called={false}
          onSaved={finishEditing}
          onCancel={cancelEditing}
        />
      )}
    </li>
  );

  // --- Editing mode: inline form ---
  if (editing && !editsInSheet) {
    return rowItem(
      <QueueEntryRow
        entry={entry}
        index={index}
        users={users}
        isOwnEntry={isOwnEntry}
        viewerKey={viewerKey}
        leading={dragHandle}
      >
        <TopicEditor entry={entry} place="row" onSaved={finishEditing} onCancel={cancelEditing} />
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
              className={`${CHIP_CLASSES} border border-quiet contrast-more:border-current ${ENTRY_TYPE_STYLES[dropType].text}`}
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
      data-list-divider=""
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
