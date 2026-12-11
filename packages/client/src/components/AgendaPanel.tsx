/**
 * Agenda tab panel — the ordered list of agenda items and session headers,
 * with management controls for chairs.
 *
 * Everyone sees the chairs, the prologue and epilogue, and a numbered list
 * of items with the current item highlighted, past items dimmed, and each
 * session's capacity bar. Items that have been discussed link to their
 * sections of the Log tab.
 *
 * Chairs also get:
 * - an Export button beside the chairs;
 * - controls for adding, each where what it adds appears: "+ Prologue"
 *   above the agenda, and below it "Add item", with its menu of other
 *   ways to add, and "+ Epilogue" (`AgendaAddBar`). An empty agenda offers
 *   them its ways to begin instead of "No agenda items yet.";
 * - a ⋯ menu on each row to edit, move, or delete it, or to add an item or
 *   session just below it, whose form opens in place;
 * - drag-and-drop reordering.
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { restrictToParentElement, restrictToVerticalAxis } from '@dnd-kit/modifiers';
import { CSS } from '@dnd-kit/utilities';
import type { AgendaEditPayload, AgendaEntry, AgendaItem, Session, SessionEditPayload } from '@tcq/shared';
import {
  isAgendaItem,
  isSession,
  roundToMinutes,
  userKey,
  MAX_AGENDA_ENTRIES,
  MAX_AGENDA_ITEM_NAME_LENGTH,
  MAX_AGENDA_MINUTES,
  MAX_PRESENTERS_PER_ITEM,
  MAX_PROLOGUE_EPILOGUE_LENGTH,
  MAX_SESSION_NAME_LENGTH,
} from '@tcq/shared';
import { useMeetingState, useMeetingDispatch, useIsChair } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useHasTabDrafts } from '../contexts/TabDraftsContext.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { useToast } from '../contexts/ToastContext.js';
import { dialogTitleFocus, useNativeDialog } from '../hooks/useNativeDialog.js';
import { usePhoneLayout } from '../hooks/usePhoneLayout.js';
import { serializeAgenda } from '../lib/agendaExport.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { computeContainment, computePastSessions } from '../lib/containment.js';
import { downloadFile } from '../lib/download.js';
import { inputValidation } from '../lib/inputStyles.js';
import { itemSectionId } from '../lib/logSections.js';
import { liftedRow } from '../lib/rowStyles.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { displayLocale } from '../lib/timeFormat.js';
import { useNow } from '../lib/secondClock.js';
import { AgendaForm } from './AgendaForm.js';
import { AddSectionButton } from './AddSectionButton.js';
import { AGENDA_FULL_MESSAGE, AgendaAddBar } from './AgendaAddBar.js';
import { BlockMarkdown } from './BlockMarkdown.js';
import { ChairsSection } from './ChairsSection.js';
import { formatElapsed } from './CountUpTimer.js';
import { DropdownMenu, type DropdownMenuEntry } from './DropdownMenu.js';
import { DurationPill } from './DurationPill.js';
import { ExportButton } from './ExportButton.js';
import { EllipsisHorizontalIcon } from './icons.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { MoveEntryDialog } from './MoveEntryDialog.js';
import { NowChip } from './NowChip.js';
import { SessionCapacityBar } from './SessionCapacityBar.js';
import { SessionForm } from './SessionForm.js';
import { SessionTime } from './SessionTime.js';
import { UserBadge } from './UserBadge.js';
import { UserCombobox, toUserSelection, type SelectedUser } from './UserCombobox.js';

// Stable references so useSensor's internal useMemo doesn't invalidate every render.
const POINTER_SENSOR_OPTIONS = {
  activationConstraint: { distance: 5 },
};
const KEYBOARD_SENSOR_OPTIONS = {
  coordinateGetter: sortableKeyboardCoordinates,
};

/** The run of a session with no items, shared so that its props stay equal between renders. */
const EMPTY_RUN: AgendaItem[] = [];

/** No items, for a meeting whose log has none finished. */
const NO_ITEMS: ReadonlySet<string> = new Set();

/** What a form for a new entry adds. */
type NewEntryKind = 'item' | 'session';

/** Opens the form for a new entry just after the entry with `afterId`, or first when it is null. */
type InsertHandler = (kind: NewEntryKind, afterId: string | null) => void;

/** Where the inline form for a new item or session is open. */
interface Insertion {
  kind: NewEntryKind;
  /** Just after the entry with this id; first when null; at the end when undefined. */
  afterId: string | null | undefined;
  /**
   * Tells apart each time a form is opened, as the form's key: opening one
   * afresh starts a new draft, while re-anchoring an open form when its
   * anchor is deleted keeps it.
   */
  key: number;
}

/**
 * The id of the nearest entry before `id` in `previous` that is still in
 * `current`, or null when there is none: where a form that was open after
 * `id` belongs once `id` is gone.
 */
function survivingPredecessor(previous: readonly AgendaEntry[], current: readonly AgendaEntry[], id: string) {
  const currentIds = new Set(current.map((e) => e.id));
  for (let i = previous.findIndex((e) => e.id === id) - 1; i >= 0; i--) {
    if (currentIds.has(previous[i].id)) return previous[i].id;
  }
  return null;
}

interface AgendaPanelProps {
  hidden?: boolean;
  /**
   * The ids of the items with a finished section in the log (see
   * `finishedItemIds`), to link to. An item above the current one may have
   * none, as when a chair added it there after the meeting had moved on.
   */
  loggedItemIds?: ReadonlySet<string>;
}

export function AgendaPanel({ hidden = false, loggedItemIds = NO_ITEMS }: AgendaPanelProps) {
  const { meeting, user } = useMeetingState();
  const dispatch = useMeetingDispatch();
  const isChair = useIsChair();
  const socket = useSocket();
  // A phone has no room for drag handles, and a drag there would fight the
  // page's scrolling, so rows are moved with Move to… instead.
  const reorderable = !usePhoneLayout();
  const hasDrafts = useHasTabDrafts();
  const [insertion, setInsertion] = useState<Insertion | null>(null);
  // The entry the Move dialog is open for.
  const [movingId, setMovingId] = useState<string | null>(null);
  const [editingPrologue, setEditingPrologue] = useState(false);
  const [editingEpilogue, setEditingEpilogue] = useState(false);

  // Drag-and-drop sensors with keyboard support for accessibility.
  // Options are hoisted to module scope so useSensor's internal useMemo
  // sees stable references and doesn't recreate descriptors every render.
  const sensors = useSensors(
    useSensor(PointerSensor, POINTER_SENSOR_OPTIONS),
    useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTIONS),
  );

  // Stable across renders so memo'd rows skip re-renders when only their
  // siblings change.
  const handleDelete = useCallback(
    (itemId: string) => {
      socket?.emit('agenda:delete', { id: itemId });
    },
    [socket],
  );
  const handleDeleteSession = useCallback(
    (sessionId: string) => {
      socket?.emit('session:delete', { id: sessionId });
    },
    [socket],
  );
  const openInsertion = useCallback((kind: NewEntryKind, afterId: string | null | undefined) => {
    setInsertion((prev) => ({ kind, afterId, key: (prev?.key ?? 0) + 1 }));
  }, []);
  const closeInsertion = useCallback(() => setInsertion(null), []);
  const openMove = useCallback((id: string) => setMovingId(id), []);
  const closeMove = useCallback(() => setMovingId(null), []);

  // Containment derived from the current agenda order + durations. Sessions
  // collect the contiguous run of items that follow them (stopping at the
  // next session header); items whose cumulative durations stay within the
  // session's capacity are rendered indented. Memoised on `meeting.agenda`
  // so unrelated state changes (e.g. a poll reaction or speaker advance)
  // don't trigger the linear walk.
  const agenda = meeting?.agenda;
  const containment = useMemo(() => computeContainment(agenda ?? []), [agenda]);

  // Each item's display number. Memoised for the same reason as `containment`.
  const itemNumbers = useMemo(() => agendaItemNumbers(agenda ?? []), [agenda]);

  // When another chair deletes the entry an open form follows, the form
  // stays where it was, after the nearest entry before it that remains, so
  // the draft isn't lost and the new entry still lands where it was meant
  // to. The server would refuse the add were the form left anchored to the
  // deleted entry. Adjusted while rendering, against the agenda last seen.
  const [seenAgenda, setSeenAgenda] = useState(agenda);
  if (agenda !== seenAgenda) {
    setSeenAgenda(agenda);
    const anchor = insertion?.afterId;
    if (insertion && typeof anchor === 'string' && agenda && !agenda.some((e) => e.id === anchor)) {
      setInsertion({ ...insertion, afterId: survivingPredecessor(seenAgenda ?? [], agenda, anchor) });
    }
  }

  // Someone who stops being a chair loses the forms and dialogs that only
  // chairs can use; without this they would reappear were they made a
  // chair again.
  if (!isChair && (insertion || movingId !== null || editingPrologue || editingEpilogue)) {
    setInsertion(null);
    setMovingId(null);
    setEditingPrologue(false);
    setEditingEpilogue(false);
  }

  // Scroll the current agenda item, or a form that was left open, into view
  // whenever the tab becomes visible (including the initial mount when the
  // user lands directly on `#agenda`). Seeded `true` so the first render
  // with `hidden=false` is treated as a hidden→visible edge. Re-runs when
  // `currentAgendaItemId` changes too, but the `!wasHidden` guard makes that
  // a no-op — the trigger is *tab visibility*, not *active-item change*.
  //
  // The active row is tagged with the dedicated `tcq-agenda-current-item`
  // class (see SortableAgendaItem below). Keeping the marker class
  // separate from the Tailwind utility classes means visual restyling
  // can't break the scroll behaviour by accident.
  const prevHiddenRef = useRef(true);
  const currentAgendaItemId = meeting?.current.agendaItemId;
  useEffect(() => {
    const wasHidden = prevHiddenRef.current;
    prevHiddenRef.current = hidden;
    if (!wasHidden || hidden) return;
    const openForm = document.querySelector('#panel-agenda form');
    const el = openForm ?? document.querySelector('.tcq-agenda-current-item');
    el?.scrollIntoView({ block: 'center', behavior: 'auto' });
  }, [hidden, currentAgendaItemId]);

  // When hidden (not the active tab) or meeting state not yet loaded, render
  // only the empty tabpanel shell. Keeping the shell in the DOM avoids the
  // mount/unmount race on tab switch that caused Firefox CI flakes; skipping
  // the inner content avoids re-rendering the whole panel on every state
  // broadcast for tabs the user isn't looking at. A form left open needs the
  // content, though, as the text typed in it is kept there.
  if ((hidden && !hasDrafts) || !meeting) {
    return <div id="panel-agenda" role="tabpanel" aria-label="Agenda" hidden={hidden} className="p-4 sm:p-6" />;
  }

  // The Move dialog closes if another chair deletes its entry.
  if (movingId !== null && !meeting.agenda.some((e) => e.id === movingId)) setMovingId(null);

  // Index of the current agenda item within the full entry array (`-1`
  // means there isn't one yet). Drives the current row's teal highlight and
  // Now chip, and the past-row dimming. Only agenda items can be "current"
  // — sessions are never current.
  const currentIndex = meeting.current.agendaItemId
    ? meeting.agenda.findIndex((e) => isAgendaItem(e) && e.id === meeting.current.agendaItemId)
    : -1;
  // Past-final state: the chair advanced past the last item, so the
  // meeting is concluded and every existing item is "past". `isPast`
  // is what gates conclusion rendering and the dim styling, so without
  // this branch the conclusion the chair just recorded for the final
  // item would not show anywhere on the agenda.
  const isPastFinal = meeting.current.agendaItemId === undefined && meeting.current.startedAt !== undefined;

  // Sessions whose entire run has concluded. Their capacity no longer
  // matters, so their headers give only the time their runs took, and the
  // in-list overflow indicators (divider + red duration pills) are
  // suppressed for them (issue #59).
  // Computed as a plain const, not memoised: it depends on `currentIndex` /
  // `isPastFinal` (derived after the early-return guard above) and the render
  // already walks the agenda O(n) just below.
  const pastSessionIds = computePastSessions(meeting.agenda, currentIndex, isPastFinal);

  const agendaFull = meeting.agenda.length >= MAX_AGENDA_ENTRIES;

  /** Handle the end of a drag-and-drop reorder. */
  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id || !meeting) return;

    // Find the item that was dragged and the item it was dropped on
    const items = meeting.agenda;
    const oldIndex = items.findIndex((i) => i.id === active.id);
    const newIndex = items.findIndex((i) => i.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;

    // Determine what item the dragged item should come after.
    // If it was dropped at position 0, afterId is null (move to beginning).
    // Otherwise, afterId is the item just before the new position.
    let afterId: string | null;
    if (newIndex === 0) {
      // Moving to the beginning — but we need to check if the item moved up or down.
      // If oldIndex > newIndex, the item is being moved to before the item at newIndex.
      afterId = null;
    } else if (oldIndex < newIndex) {
      // Moving down: place after the item at newIndex
      afterId = items[newIndex].id;
    } else {
      // Moving up: place after the item just before newIndex
      afterId = items[newIndex - 1]?.id ?? null;
    }

    dispatch({ type: 'optimisticAgendaReorder', oldIndex, newIndex });
    socket?.emit('agenda:reorder', { id: active.id as string, afterId });
  }

  /** Move the entry with `id` to just after the entry with `afterId`, or first when it is null. */
  function moveEntry(id: string, afterId: string | null) {
    const items = meeting!.agenda;
    const oldIndex = items.findIndex((e) => e.id === id);
    const afterIndex = afterId === null ? -1 : items.findIndex((e) => e.id === afterId);
    if (oldIndex === -1 || (afterId !== null && afterIndex === -1)) return;
    // Taking the entry out first shifts every later entry up by one.
    const newIndex = afterIndex < oldIndex ? afterIndex + 1 : afterIndex;
    if (newIndex === oldIndex) return;
    dispatch({ type: 'optimisticAgendaReorder', oldIndex, newIndex });
    socket?.emit('agenda:reorder', { id, afterId });
  }

  // The list's children, flat and keyed, so that the inline form keeps its
  // state as the rows around it change: each entry, preceded by the
  // overflow divider where a session's overflow begins, with the form
  // wherever it is anchored.
  const rows: ReactNode[] = [];
  const pushInsertionAt = (afterId: string | null | undefined) => {
    if (!isChair || !insertion || insertion.afterId !== afterId) return;
    // A new item placed after a session header or an item of its run
    // joins the run, so its form is indented like the run.
    const joinsRun =
      insertion.kind === 'item' &&
      typeof afterId === 'string' &&
      (containment.runTotal.has(afterId) ||
        containment.containedBy.has(afterId) ||
        containment.overflowBy.has(afterId));
    rows.push(
      <li
        key="insert-form"
        className={`my-1 rounded border-l-4 border-teal-500 bg-white dark:bg-stone-900 pl-3 pr-2 py-2 ${
          joinsRun ? 'sm:ml-4 md:ml-6' : ''
        }`}
      >
        {insertion.kind === 'item' ? (
          <AgendaForm key={insertion.key} afterId={afterId} onCancel={closeInsertion} onSubmit={closeInsertion} />
        ) : (
          <SessionForm key={insertion.key} afterId={afterId} onCancel={closeInsertion} onSubmit={closeInsertion} />
        )}
      </li>,
    );
  };

  pushInsertionAt(null);
  meeting.agenda.forEach((entry, index) => {
    if (isSession(entry)) {
      const runItems = containment.runItems.get(entry.id) ?? EMPTY_RUN;
      rows.push(
        <SortableSession
          key={entry.id}
          session={entry}
          isChair={isChair}
          reorderable={reorderable}
          runTotal={containment.runTotal.get(entry.id) ?? 0}
          runItems={runItems}
          // Containment's fitting items are a prefix of the run.
          containedCount={runItems.filter((item) => containment.containedBy.has(item.id)).length}
          // The run follows the header, so its past items are those before
          // the current one.
          pastCount={isPastFinal ? runItems.length : Math.min(runItems.length, Math.max(0, currentIndex - index - 1))}
          // Only the session holding the current item is told of it, so the
          // others' memoised headers aren't re-rendered as it moves on.
          isPast={pastSessionIds.has(entry.id)}
          currentItemId={
            runItems.some((item) => item.id === meeting.current.agendaItemId) ? meeting.current.agendaItemId : undefined
          }
          agendaFull={agendaFull}
          onInsert={openInsertion}
          onMove={openMove}
          onDelete={handleDeleteSession}
        />,
      );
    } else {
      const overflowSessionId = containment.overflowBy.get(entry.id);
      const prev = meeting.agenda[index - 1];
      const prevOverflowSessionId = prev && isAgendaItem(prev) ? containment.overflowBy.get(prev.id) : undefined;
      // In-list overflow indicators are hidden for past sessions, whose
      // capacity no longer matters (issue #59).
      const pastCapacity = overflowSessionId !== undefined && !pastSessionIds.has(overflowSessionId);
      // The overflow header marks the boundary where the contained prefix
      // ends and the overflow tail begins: once per run, immediately before
      // the first overflow item.
      if (pastCapacity && overflowSessionId !== prevOverflowSessionId) {
        rows.push(<OverflowHeader key={`overflow-${overflowSessionId}`} />);
      }
      rows.push(
        <SortableAgendaItem
          key={entry.id}
          item={entry}
          index={index}
          displayNumber={itemNumbers.get(entry.id) ?? 0}
          isChair={isChair}
          reorderable={reorderable}
          isOwnItem={!!user && entry.presenterIds.includes(userKey(user))}
          isPast={isPastFinal || index < currentIndex}
          isCurrent={index === currentIndex}
          isIndented={containment.containedBy.has(entry.id) || overflowSessionId !== undefined}
          pastCapacity={pastCapacity}
          linksToLog={index !== currentIndex && loggedItemIds.has(entry.id)}
          currentItemStartedAt={index === currentIndex ? meeting.current.agendaItemStartTime : undefined}
          agendaFull={agendaFull}
          onInsert={openInsertion}
          onMove={openMove}
          onDelete={handleDelete}
        />,
      );
    }
    pushInsertionAt(entry.id);
  });
  pushInsertionAt(undefined);

  return (
    <div id="panel-agenda" role="tabpanel" aria-label="Agenda" hidden={hidden} className="p-4 sm:p-6">
      {/* Export shares the chairs' row, as the Log's shares its heading's. */}
      <div className="mb-4 flex items-center justify-between gap-4">
        <ChairsSection />
        {isChair && meeting.agenda.length > 0 && (
          <ExportButton
            onClick={() =>
              downloadFile(
                JSON.stringify(serializeAgenda(meeting.agenda, meeting.users), null, 2),
                'agenda.json',
                'application/json',
              )
            }
          />
        )}
      </div>

      {isChair && !meeting.prologue && !editingPrologue && (
        <div className="mb-4 presentation-hidden">
          <AddSectionButton kind="prologue" onClick={() => setEditingPrologue(true)} />
        </div>
      )}

      {/* Optional chair-authored prologue rendered above the agenda list. */}
      <EditableMarkdownSection
        kind="prologue"
        value={meeting.prologue}
        isChair={isChair}
        ariaLabel="Agenda prologue"
        editing={editingPrologue}
        onEditingChange={setEditingPrologue}
      />

      {rows.length === 0 ? (
        // Chairs see AgendaAddBar's ways to begin instead, except while
        // presenting, which hides them.
        <p
          className={`text-stone-600 dark:text-stone-300 italic mb-4 ${
            isChair ? 'hidden [.presentation-mode_&]:block' : ''
          }`}
        >
          No agenda items yet.
        </p>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          // Lock the drag ghost to vertical motion and keep it inside the
          // agenda list (the parent <ol>) — the list is strictly vertical
          // and chairs are the only ones who can drag (SortableContext is
          // disabled for non-chairs below).
          modifiers={[restrictToVerticalAxis, restrictToParentElement]}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={meeting.agenda.map((i) => i.id)}
            strategy={verticalListSortingStrategy}
            disabled={!isChair}
          >
            <ol className="mb-4 space-y-1" aria-label="Agenda items">
              {rows}
            </ol>
          </SortableContext>
        </DndContext>
      )}

      {isChair && (
        <AgendaAddBar
          onAdd={(kind) => openInsertion(kind, undefined)}
          appendFormOpen={insertion !== null && insertion.afterId === undefined}
          onAddEpilogue={!meeting.epilogue && !editingEpilogue ? () => setEditingEpilogue(true) : undefined}
        />
      )}

      {/* Optional chair-authored epilogue rendered below the agenda list. */}
      <EditableMarkdownSection
        kind="epilogue"
        value={meeting.epilogue}
        isChair={isChair}
        ariaLabel="Agenda epilogue"
        editing={editingEpilogue}
        onEditingChange={setEditingEpilogue}
      />

      {isChair && (
        <MoveEntryDialog
          entryId={movingId}
          agenda={meeting.agenda}
          itemNumbers={itemNumbers}
          onMove={(afterId) => {
            if (movingId !== null) moveEntry(movingId, afterId);
          }}
          onClose={closeMove}
        />
      )}
    </div>
  );
}

// -- Row menu --

/** Classes for the ⋯ button of a row's menu, which shows while the row is hovered or focused. */
const ROW_ACTIONS_TRIGGER_CLASSES =
  'tcq-row-actions presentation-hidden shrink-0 inline-flex items-center justify-center w-7 h-7 rounded ' +
  'text-stone-600 dark:text-stone-300 hover:bg-stone-200 dark:hover:bg-stone-700 cursor-pointer transition-opacity';

interface RowMenuProps {
  /** The trigger's accessible name. */
  label: string;
  entryId: string;
  agendaFull: boolean;
  onEdit: () => void;
  onInsert: InsertHandler;
  onMove: (id: string) => void;
  /** Omitted where the entry can't be deleted. */
  onDelete?: () => void;
}

/** The ⋯ menu of an agenda row: the actions chairs can take on it. */
function RowMenu({ label, entryId, agendaFull, onEdit, onInsert, onMove, onDelete }: RowMenuProps) {
  const addTitle = agendaFull ? AGENDA_FULL_MESSAGE : undefined;
  const items: DropdownMenuEntry[] = [
    { label: 'Edit', onSelect: onEdit },
    { label: 'Add item below', onSelect: () => onInsert('item', entryId), disabled: agendaFull, title: addTitle },
    { label: 'Add session below', onSelect: () => onInsert('session', entryId), disabled: agendaFull, title: addTitle },
    { label: 'Move to…', onSelect: () => onMove(entryId) },
  ];
  if (onDelete) items.push('separator', { label: 'Delete', variant: 'danger', onSelect: onDelete });
  return (
    <DropdownMenu label={label} items={items} triggerClassName={ROW_ACTIONS_TRIGGER_CLASSES}>
      <EllipsisHorizontalIcon />
    </DropdownMenu>
  );
}

// -- Sortable agenda item component --

interface SortableAgendaItemProps {
  item: AgendaItem;
  /** Position in the full entry array — drives zebra striping. */
  index: number;
  /** 1-based position among agenda items (sessions skipped) for the number column. */
  displayNumber: number;
  isChair: boolean;
  /** Whether the current user is one of this item's presenters. */
  isOwnItem: boolean;
  /**
   * True when this item sits strictly before the current one (i.e. it has
   * been covered). Dimmed with reduced opacity and muted text. Never true
   * for the current item itself.
   */
  isPast: boolean;
  /**
   * True when this item is the "current" one — its id equals
   * `meeting.current.agendaItemId`. The row is painted with a teal
   * highlight, a Now chip precedes the name, and the name uses a
   * higher-contrast, bolder colour so the actively-discussed row stands out
   * from the rest of the list.
   */
  isCurrent: boolean;
  /**
   * True when this item belongs to a session run (either fits within capacity
   * or sits in the overflow tail) — adds a left/right margin so the item sits
   * "inside" the session, visually distinguishing it from session and overflow
   * headers, which are flush with the agenda's outer edge.
   */
  isIndented: boolean;
  /**
   * Whether a chair can drag the row to reorder it: not on a phone, where
   * Move to… in its ⋯ menu does instead.
   */
  reorderable: boolean;
  /**
   * True when this item sits in the overflow tail of a session that isn't
   * past; its duration is drawn in red.
   */
  pastCapacity: boolean;
  /** Whether the row links to the item's section of the Log tab. */
  linksToLog: boolean;
  /**
   * ISO timestamp at which the chair advanced onto this item, when this
   * item is the current one. Drives the live elapsed-time display.
   * Undefined for every non-current item so they don't subscribe to the
   * 1-second clock.
   */
  currentItemStartedAt: string | undefined;
  /** Whether the agenda is full, which disables adding below. */
  agendaFull: boolean;
  onInsert: InsertHandler;
  onMove: (id: string) => void;
  onDelete: (id: string) => void;
}

const SortableAgendaItem = memo(function SortableAgendaItem({
  item,
  index,
  displayNumber,
  isChair,
  isOwnItem,
  isPast,
  isCurrent,
  isIndented,
  reorderable,
  pastCapacity,
  linksToLog,
  currentItemStartedAt,
  agendaFull,
  onInsert,
  onMove,
  onDelete,
}: SortableAgendaItemProps) {
  const { meeting } = useMeetingState();
  const [editing, setEditing] = useState(false);
  const { submit } = useSubmission({ open: editing });
  const [editName, setEditName] = useState('');
  const [editPresenters, setEditPresenters] = useState<SelectedUser[]>([]);
  const [editDuration, setEditDuration] = useState('');
  // The fields as they were when the form opened. Saving leaves out whichever
  // are still the same, so it neither undoes what another chair has changed
  // meanwhile, nor replaces a completed item's exact realised duration by its
  // rounded display.
  const [initialFields, setInitialFields] = useState({ name: '', presenters: editPresenters, duration: '' });

  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    // Stays draggable while editing — the chair can reorder an item mid-edit
    // and the in-progress form state survives because the component is keyed
    // by item.id in the parent list, so React keeps the instance across the
    // reorder.
    disabled: !isChair || !reorderable,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  // For labels that repeat the name. Memoised because it parses markdown.
  const plainName = useMemo(() => plainDisplayText(item.name), [item.name]);

  // Shared drag handle used in both display and editing modes. Mirrors the
  // queue's ⠿ handle (QueuePanel's SortableQueueEntry), but with a fixed
  // ns-resize cursor — agenda items have no per-direction restriction logic.
  const dragHandle =
    isChair && reorderable ? (
      <span
        className="text-stone-500 dark:text-stone-400 hover:text-stone-700 dark:hover:text-stone-200 cursor-ns-resize select-none text-sm leading-none presentation-hidden"
        aria-label={`Drag to reorder item ${displayNumber}`}
        {...attributes}
        {...listeners}
      >
        ⠿
      </span>
    ) : null;

  /** Open the inline edit form, pre-populated with current values. */
  function startEditing() {
    // Seed chips from the item's presenter keys. A key that resolves to a
    // known user becomes a `{user}` chip (so the avatar renders during
    // edit); an unresolved key (rare — a free-text presenter the directory
    // never matched) degrades to a `{handle}` chip carrying the raw key.
    const presenters = item.presenterIds.map((k): SelectedUser => {
      const u = meeting?.users[k];
      return u ? { user: u } : { handle: k };
    });
    const duration = item.durationMs != null && item.durationMs > 0 ? String(roundToMinutes(item.durationMs)) : '';
    setInitialFields({ name: item.name, presenters, duration });
    setEditName(item.name);
    setEditPresenters(presenters);
    setEditDuration(duration);
    setEditing(true);
  }

  /** Submit the edit, closing the form once the server accepts it. */
  function handleEditSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmedName = editName.trim();
    if (!trimmedName) return;

    const changes: Omit<AgendaEditPayload, 'id'> = {};
    if (trimmedName !== initialFields.name) changes.name = trimmedName;
    if (editPresenters !== initialFields.presenters) changes.presenters = editPresenters.map(toUserSelection);
    if (editDuration !== initialFields.duration) {
      const minutes = parseInt(editDuration, 10);
      changes.duration = minutes > 0 ? minutes : null;
    }
    if (Object.keys(changes).length === 0) {
      setEditing(false);
      return;
    }
    submit('agenda:edit', { id: item.id, ...changes }, () => setEditing(false));
  }

  // Background for the row: the current item's highlight, in the now card's
  // teal, wins over zebra striping. Dimming (reduced opacity + muted text)
  // applies to items strictly before the current one, never to the current
  // one, and only while the item is neither edited nor dragged. Dark mode dims
  // less, as its surfaces sit closer to its text. It goes on what the row
  // says rather than on the row, whose opacity its link and menu would share.
  const rowBackground = isCurrent
    ? 'bg-teal-100 dark:bg-teal-900/50'
    : index % 2 === 0
      ? 'bg-white dark:bg-stone-900'
      : 'bg-stone-100/50 dark:bg-stone-800/50';
  const dimClasses = isPast && !isDragging ? 'opacity-60 dark:opacity-70 text-stone-500 dark:text-stone-500' : '';
  // The left border that marks the viewer's own items, dimmed to match.
  const ownBorder = !isOwnItem
    ? ''
    : isPast && !isDragging && !editing
      ? 'border-l-3 border-l-teal-600/60 dark:border-l-teal-500/70'
      : 'border-l-3 border-l-teal-600 dark:border-l-teal-500';
  // Items belonging to a session run (contained or overflow) are indented
  // so the session visually "contains" them. Overflow items stay indented
  // alongside contained items; the boundary between them is signalled by
  // the auto-inserted overflow subsection header rendered above.
  const containedClasses = isIndented ? 'sm:ml-4 md:ml-6' : '';
  // Dedicated marker class on the current row. Used as the JS query hook
  // for the auto-scroll-into-view effect in AgendaPanel — kept separate
  // from the Tailwind utility classes so visual restyling can't break the
  // scroll behaviour, and so the selector intent reads clearly.
  const currentMarker = isCurrent ? 'tcq-agenda-current-item' : '';

  // --- Editing mode: inline form ---
  if (editing) {
    return (
      <li
        ref={setNodeRef}
        style={style}
        className={`flex items-center gap-3 border-b border-stone-100 dark:border-stone-700 pb-2 pt-1 px-2 rounded ${rowBackground} ${containedClasses} ${currentMarker} ${ownBorder}`}
      >
        {dragHandle}
        <span className="text-lg font-semibold text-stone-600 dark:text-stone-300 tabular-nums min-w-[1.5rem] text-right select-none">
          {displayNumber}
        </span>

        <form onSubmit={handleEditSubmit} className="flex-1 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            required
            maxLength={MAX_AGENDA_ITEM_NAME_LENGTH}
            autoFocus
            aria-label="Agenda item name"
            className={`border border-field rounded px-2 py-0.5 text-sm flex-1 min-w-[120px]
                       dark:bg-stone-700 dark:text-stone-100 ${inputValidation}`}
          />
          <div className="min-w-[10rem] max-w-[24rem]">
            <UserCombobox
              mode="multi"
              values={editPresenters}
              onChange={setEditPresenters}
              maxValues={MAX_PRESENTERS_PER_ITEM}
              meetingId={meeting?.id}
              ariaLabel="Presenters"
              placeholder="presenters"
            />
          </div>
          <input
            type="number"
            value={editDuration}
            onChange={(e) => setEditDuration(e.target.value)}
            min="0"
            max={MAX_AGENDA_MINUTES}
            placeholder="min"
            aria-label={isPast ? 'Duration in minutes' : 'Estimate in minutes'}
            className={`border border-field rounded px-2 py-0.5 text-sm w-16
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
            onClick={() => setEditing(false)}
            className="text-xs text-stone-600 dark:text-stone-300 hover:text-stone-600 dark:hover:text-stone-300 cursor-pointer"
          >
            Cancel
          </button>
        </form>
      </li>
    );
  }

  // --- Display mode ---
  const estimateMs = item.durationMs != null && item.durationMs > 0 ? item.durationMs : undefined;
  const elapsedSince = isCurrent ? currentItemStartedAt : undefined;
  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`tcq-row flex items-center gap-3 border-b border-stone-100 dark:border-stone-700 pb-2 pt-1 px-2 rounded ${
        isDragging ? `relative z-10 bg-white dark:bg-stone-800 ${liftedRow}` : rowBackground
      } ${containedClasses} ${currentMarker} ${ownBorder}`}
    >
      <div className={`flex min-w-0 flex-1 items-center gap-3 ${dimClasses}`}>
        {dragHandle}

        {/* Item number */}
        <span className="text-lg font-semibold text-stone-600 dark:text-stone-300 tabular-nums min-w-[1.5rem] text-right select-none">
          {displayNumber}
        </span>

        <div className="flex-1 min-w-0">
          {isCurrent && <NowChip className="mr-2 align-middle" />}

          {/* Item name — the current row uses bolder, higher-contrast text
              so the actively-discussed item reads as emphatic. */}
          <InlineMarkdown
            className={`${isCurrent ? 'font-semibold text-stone-900 dark:text-stone-50' : 'font-medium text-stone-800 dark:text-stone-200'} align-middle`}
          >
            {item.name}
          </InlineMarkdown>

          {/* The item's duration, its presenters, and the time elapsed, on a
              line of their own beneath the name, within which they wrap. The
              duration leads, so that the durations of successive rows line up
              for comparison. */}
          {(estimateMs !== undefined || item.presenterIds.length > 0 || elapsedSince !== undefined) && (
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5">
              {estimateMs !== undefined && (
                <DurationPill
                  durationMs={estimateMs}
                  isPast={isPast}
                  isCurrent={isCurrent}
                  pastCapacity={pastCapacity}
                />
              )}

              {/* Presenter badges — one per presenter. Stone-500 falls short
                  of 4.5:1 on the current row's teal, so they take the item
                  number's stone-600 there. */}
              {item.presenterIds.map((pid) => (
                <UserBadge
                  key={pid}
                  user={meeting?.users[pid]}
                  size={16}
                  className={`text-sm ${isCurrent ? 'text-stone-600' : 'text-stone-500'} dark:text-stone-400`}
                />
              ))}

              {/* Live elapsed readout for the current row only. Mounted
                  conditionally so non-current rows don't subscribe to the
                  1-second clock. */}
              {elapsedSince !== undefined && <CurrentItemElapsed startedAt={elapsedSince} />}
            </div>
          )}

          {/* Conclusion — only shown for past items that have one. Authored
              by the chair via the next-agenda confirmation dialog. */}
          {isPast && item.conclusion && (
            <div className="text-sm text-stone-600 dark:text-stone-400 mt-0.5">
              <span className="text-xs text-stone-600 dark:text-stone-300 mr-1">Conclusion:</span>
              <InlineMarkdown>{item.conclusion}</InlineMarkdown>
            </div>
          )}
        </div>
      </div>

      {/* Level with the item's name, however many lines the row takes. */}
      {linksToLog && (
        <a
          href={`#${itemSectionId(item.id)}`}
          aria-label={`Log of ${plainName}`}
          className="presentation-hidden mt-0.5 shrink-0 self-start text-sm/6 font-medium text-teal-700 transition-colors
                     hover:text-teal-800 dark:text-teal-400 dark:hover:text-teal-300"
        >
          Log →
        </a>
      )}

      {/* Delete is left out for the current agenda item: discussion is in
          progress, and the chair must advance off it (Next Agenda Item)
          before it can be removed. The server enforces the same rule. */}
      {isChair && (
        <RowMenu
          label={`Actions for ${plainName}`}
          entryId={item.id}
          agendaFull={agendaFull}
          onEdit={startEditing}
          onInsert={onInsert}
          onMove={onMove}
          onDelete={isCurrent ? undefined : () => onDelete(item.id)}
        />
      )}
    </li>
  );
});

// -- Sortable session header --

interface SortableSessionProps {
  session: Session;
  isChair: boolean;
  /**
   * Whether a chair can drag the header to reorder it: not on a phone, where
   * Move to… in its ⋯ menu does instead.
   */
  reorderable: boolean;
  /**
   * Sum of durations across the full contiguous run that follows this
   * session, including items past capacity, in milliseconds.
   */
  runTotal: number;
  /** The items of that run, in agenda order; drawn as the capacity bar. */
  runItems: AgendaItem[];
  /** How many of the run's leading items fit within the capacity. */
  containedCount: number;
  /** How many of the run's leading items are past. */
  pastCount: number;
  /** The current agenda item's id, when it's one of the run's items. */
  currentItemId: string | undefined;
  /** Whether the session's whole run has concluded (see `computePastSessions`). */
  isPast: boolean;
  /** Whether the agenda is full, which disables adding below. */
  agendaFull: boolean;
  onInsert: InsertHandler;
  onMove: (id: string) => void;
  onDelete: (id: string) => void;
}

const SortableSession = memo(function SortableSession({
  session,
  isChair,
  reorderable,
  runTotal,
  runItems,
  containedCount,
  pastCount,
  currentItemId,
  isPast,
  agendaFull,
  onInsert,
  onMove,
  onDelete,
}: SortableSessionProps) {
  const [editing, setEditing] = useState(false);
  const { submit } = useSubmission({ open: editing });
  const [editName, setEditName] = useState('');
  const [editCapacity, setEditCapacity] = useState('');
  // The session as it was when the form opened, for the same reason as an
  // item's `initialFields`.
  const [initialSession, setInitialSession] = useState(session);

  const draggable = isChair && reorderable;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: session.id,
    disabled: !draggable || editing,
  });
  // The whole row is the drag handle. Naming it the activator too means a
  // key pressed on a control inside it, such as its ⋯ menu, doesn't start
  // a keyboard drag.
  const setRowRef = useCallback(
    (node: HTMLLIElement | null) => {
      setNodeRef(node);
      setActivatorNodeRef(node);
    },
    [setNodeRef, setActivatorNodeRef],
  );

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  // For the tooltip and labels that repeat the name. Memoised because it
  // parses markdown.
  const plainName = useMemo(() => plainDisplayText(session.name), [session.name]);

  function startEditing() {
    setInitialSession(session);
    setEditName(session.name);
    setEditCapacity(String(session.capacity));
    setEditing(true);
  }

  function handleEditSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmedName = editName.trim();
    const capacity = parseInt(editCapacity, 10);
    if (!trimmedName || !(capacity > 0)) return;
    const changes: Omit<SessionEditPayload, 'id'> = {};
    if (trimmedName !== initialSession.name) changes.name = trimmedName;
    if (capacity !== initialSession.capacity) changes.capacity = capacity;
    if (Object.keys(changes).length === 0) {
      setEditing(false);
      return;
    }
    submit('session:edit', { id: session.id, ...changes }, () => setEditing(false));
  }

  const baseClasses = 'border-y border-stone-300 dark:border-stone-600 px-2 py-1.5 bg-stone-100 dark:bg-stone-800';

  if (editing) {
    return (
      <li ref={setRowRef} style={style} className={`flex flex-wrap items-center gap-3 ${baseClasses}`}>
        <form onSubmit={handleEditSubmit} className="flex-1 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={editName}
            onChange={(e) => setEditName(e.target.value)}
            required
            maxLength={MAX_SESSION_NAME_LENGTH}
            autoFocus
            aria-label="Session name"
            className={`border border-field rounded px-2 py-0.5 text-sm flex-1 min-w-[120px]
                       dark:bg-stone-700 dark:text-stone-100 ${inputValidation}`}
          />
          <input
            type="number"
            value={editCapacity}
            onChange={(e) => setEditCapacity(e.target.value)}
            min="1"
            max={MAX_AGENDA_MINUTES}
            required
            aria-label="Session capacity in minutes"
            className={`border border-field rounded px-2 py-0.5 text-sm w-20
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
            onClick={() => setEditing(false)}
            className="text-xs text-stone-600 dark:text-stone-300 hover:text-stone-600 dark:hover:text-stone-300 cursor-pointer"
          >
            Cancel
          </button>
        </form>
      </li>
    );
  }

  return (
    <li
      ref={setRowRef}
      style={style}
      className={`tcq-row ${baseClasses} ${isDragging ? `relative z-10 ${liftedRow}` : ''} ${
        draggable ? 'cursor-grab active:cursor-grabbing' : ''
      }`}
      aria-label={draggable ? `Drag to reorder session ${plainName}` : undefined}
      {...(draggable ? { ...attributes, ...listeners } : {})}
    >
      {/* On a phone, the name wraps beside the ⋯ menu rather than truncating,
          and the time left takes a line of its own beneath them. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
        <span
          className="text-base font-bold uppercase tracking-wide text-stone-700 dark:text-stone-200 flex-1 min-w-0 truncate
                     max-sm:whitespace-normal max-sm:break-words"
          title={plainName}
        >
          <InlineMarkdown>{session.name}</InlineMarkdown>
        </span>

        <SessionTime
          runTotal={runTotal}
          capacity={session.capacity}
          isPast={isPast}
          className="text-sm max-sm:order-last max-sm:basis-full"
        />

        {isChair && (
          <RowMenu
            label={`Actions for session ${plainName}`}
            entryId={session.id}
            agendaFull={agendaFull}
            onEdit={startEditing}
            onInsert={onInsert}
            onMove={onMove}
            onDelete={() => onDelete(session.id)}
          />
        )}
      </div>

      <SessionCapacityBar
        runItems={runItems}
        capacity={session.capacity}
        containedCount={containedCount}
        pastCount={pastCount}
        currentItemId={currentItemId}
      />
    </li>
  );
});

// -- Live elapsed indicator for the current item --

interface CurrentItemElapsedProps {
  /** ISO timestamp when the chair advanced onto this item. */
  startedAt: string;
}

/**
 * Mounted only on the current agenda row. Subscribes to the shared
 * 1-second clock and renders a live `(elapsed M:SS)` (or `H:MM:SS`)
 * readout at the end of the line beneath the item's name. Kept as its own
 * component so non-current rows don't subscribe to the clock and re-render
 * every second.
 */
function CurrentItemElapsed({ startedAt }: CurrentItemElapsedProps) {
  const now = useNow();
  const elapsedMs = Math.max(0, now - new Date(startedAt).getTime());
  return (
    <span
      className="text-sm text-stone-700 dark:text-stone-200 tabular-nums"
      title={`Started ${new Date(startedAt).toLocaleString(displayLocale())}`}
      aria-label={`Elapsed: ${formatElapsed(elapsedMs)}`}
    >
      (elapsed {formatElapsed(elapsedMs)})
    </span>
  );
}

// -- Overflow subsection header --

/**
 * Auto-inserted divider that visually separates a session's contained
 * items from its overflow tail. Indented alongside the items it groups
 * so the reader sees it as a subheader *inside* the session, not as a
 * peer of the top-level session header.
 *
 * Driven entirely by `computeContainment` — appears once per session run
 * whose items exceed capacity, immediately before the first overflowing
 * item. Not draggable and not part of the SortableContext: containment is
 * recomputed from the agenda order on every render.
 */
function OverflowHeader() {
  return (
    <li
      aria-label="Overflow"
      // Inline divider: ── overflow ──. Two flex-grown rules flank the
      // label so it reads as a section break that *belongs to* the items
      // below it, not as a heavy banner.
      className="sm:ml-4 md:ml-6 flex items-center gap-2 px-2"
    >
      <span aria-hidden="true" className="flex-1 border-t border-red-300 dark:border-red-900/60" />
      <span
        // Down-arrows flank the label so the divider also reads as a
        // directional signal: the items below are the overflow.
        className="text-[0.7rem] font-bold uppercase tracking-wide text-red-700 dark:text-red-400 leading-tight
                   flex items-center gap-1"
      >
        <span aria-hidden="true">↓</span>
        overflow
        <span aria-hidden="true">↓</span>
      </span>
      <span aria-hidden="true" className="flex-1 border-t border-red-300 dark:border-red-900/60" />
    </li>
  );
}

// -- Editable markdown section (prologue / epilogue) --

interface EditableMarkdownSectionProps {
  /** Distinguishes prologue from epilogue for aria-labels and section ids. */
  kind: 'prologue' | 'epilogue';
  /** Current value from `meeting.prologue` / `meeting.epilogue`. */
  value: string | undefined;
  isChair: boolean;
  /** Accessible label for the section and its textarea. */
  ariaLabel: string;
  /**
   * Whether the editor is open. The section's "+ Prologue" / "+ Epilogue"
   * button opens it while the section is unset, and its own Edit action
   * while it is set.
   */
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
}

/**
 * Chair-editable, sanitised-block-markdown section. Two resting states:
 *
 *   - **empty**: renders nothing; chairs add one with its `AddSectionButton`.
 *   - **populated**: rendered `<BlockMarkdown>` with a chair-only ⋯ menu
 *     (Edit, Delete…) in the top-right.
 *
 * The third state, **editing**, is chairs-only and replaces the section
 * with a textarea + Save/Cancel. Ctrl/Cmd+Enter saves. Saving with an
 * empty textarea is equivalent to deleting.
 *
 * Two confirmation dialogs (`ConfirmDialog`) guard destructive /
 * overwriting actions:
 *
 *   - **Delete**: choosing Delete… opens a "Delete Prologue" dialog;
 *     the delete only fires after confirmation.
 *   - **Overwrite**: if another chair changed the section while the
 *     editor was open (signalled by the conflict toast), pressing Save
 *     opens an "Overwrite Prologue" dialog. Without an active conflict,
 *     Save submits directly.
 *
 * Concurrent edits surface a persistent warning toast: if the value
 * arriving via socket changes while the editor is open, we raise a
 * non-auto-dismissing toast — chairs can finish their thought, read the
 * warning, and then decide to Save/Cancel/dismiss. The local `conflict`
 * flag is what actually gates Save (an active conflict turns Save into an
 * overwrite confirmation); the toast is just its presentation, kept in
 * sync below.
 */
function EditableMarkdownSection({
  kind,
  value,
  isChair,
  ariaLabel,
  editing,
  onEditingChange,
}: EditableMarkdownSectionProps) {
  const { showToast, dismissToast } = useToast();
  const { submit } = useSubmission({ open: editing });
  const [draft, setDraft] = useState('');
  const [conflict, setConflict] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [overwriteConfirm, setOverwriteConfirm] = useState(false);
  // Id of the live conflict toast, so we can dismiss it when the conflict
  // resolves (save / cancel / unmount).
  const conflictToastRef = useRef<string | null>(null);
  // `editing` as of the last render, to tell when the editor opens or
  // closes, and the value the editor last knew of: the value it opened on,
  // then each later value it has flagged as another chair's change.
  const [wasEditing, setWasEditing] = useState(false);
  const [baseline, setBaseline] = useState<string | undefined>(undefined);

  // Set the editor up as it opens and tidy it away as it closes. While
  // it's open, a change to the value means another chair just modified
  // the same section. The conflict is sticky: once flagged, it stays until
  // the user dismisses, cancels, or saves — but the baseline follows the
  // value, so a *further* remote change doesn't re-flash it (its presence
  // already conveys the condition). Adjusted while rendering.
  if (editing !== wasEditing) {
    setWasEditing(editing);
    setDraft(editing ? (value ?? '') : '');
    setBaseline(value);
    setConflict(false);
    setOverwriteConfirm(false);
  } else if (editing && value !== baseline) {
    // A value the same as the draft leaves nothing to overwrite: it may be
    // this editor's own, saved as the connection dropped.
    if ((value ?? '') !== draft.trim()) setConflict(true);
    setBaseline(value);
  }
  // A deletion confirmation outlives neither the content it would delete,
  // which another chair may clear first, nor its chair's role. Without this
  // it would open again when the section next has content, or for a chair.
  if (deleteConfirm && (!isChair || !value)) {
    setDeleteConfirm(false);
  }

  // Mirror the `conflict` flag onto a persistent warning toast. Raised when the
  // conflict appears, dismissed when it clears. A manual close of the toast
  // clears `conflict` too (via onDismiss) — same as dismissing the old inline
  // banner, so a subsequent Save no longer warns.
  useEffect(() => {
    if (conflict && conflictToastRef.current === null) {
      conflictToastRef.current = showToast({
        message: `Another chair has updated the ${kind} while you were editing. Saving will overwrite their changes.`,
        variant: 'warning',
        durationMs: null,
        onDismiss: () => {
          conflictToastRef.current = null;
          setConflict(false);
        },
      });
    } else if (!conflict && conflictToastRef.current !== null) {
      const id = conflictToastRef.current;
      conflictToastRef.current = null;
      dismissToast(id);
    }
  }, [conflict, kind, showToast, dismissToast]);

  // Tidy up if the section unmounts while the conflict toast is still up.
  useEffect(() => {
    return () => {
      if (conflictToastRef.current !== null) {
        dismissToast(conflictToastRef.current);
        conflictToastRef.current = null;
      }
    };
  }, [dismissToast]);

  /** Send the section's new value. The server treats an empty one as clearing the section. */
  function save(next: string, onAccepted: () => void) {
    if (kind === 'prologue') submit('agenda:setPrologue', { prologue: next }, onAccepted);
    else submit('agenda:setEpilogue', { epilogue: next }, onAccepted);
  }

  /** Actually commit the current draft, leaving edit mode once the server accepts it. */
  function commitDraft() {
    setOverwriteConfirm(false);
    save(draft.trim(), () => onEditingChange(false));
  }

  function handleSaveClick(e?: FormEvent) {
    e?.preventDefault();
    // If a conflict is active, the chair is about to knowingly overwrite
    // another chair's changes — confirm first. Without a conflict signal,
    // Save commits directly.
    if (conflict) {
      setOverwriteConfirm(true);
      return;
    }
    commitDraft();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      handleSaveClick();
    }
  }

  /** Title-cased section name used in dialogue copy ("Prologue" / "Epilogue"). */
  const kindTitle = kind === 'prologue' ? 'Prologue' : 'Epilogue';

  // --- Editing mode (chairs only) ---
  if (editing) {
    return (
      <section aria-label={ariaLabel} className="mb-4 presentation-hidden">
        <form onSubmit={handleSaveClick} className="flex flex-col gap-2">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            maxLength={MAX_PROLOGUE_EPILOGUE_LENGTH}
            autoFocus
            aria-label={ariaLabel}
            className="border border-field rounded px-2 py-1 text-sm w-full min-h-[6rem]
                       dark:bg-stone-700 dark:text-stone-100 font-mono"
          />
          <div className="flex items-center gap-3">
            <button
              type="submit"
              className="text-xs text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300 font-medium cursor-pointer"
            >
              Save
            </button>
            <button
              type="button"
              onClick={() => onEditingChange(false)}
              className="text-xs text-stone-600 dark:text-stone-300 hover:text-stone-600 dark:hover:text-stone-300 cursor-pointer"
            >
              Cancel
            </button>
            <span className="text-xs text-stone-600 dark:text-stone-300">
              {/* Hint mirrors the queue-edit shortcut for muscle-memory consistency. */}
              Ctrl/Cmd+Enter to save
            </span>
          </div>
        </form>

        <ConfirmDialog
          open={overwriteConfirm}
          title={`Overwrite ${kindTitle}`}
          body={
            <>
              Another chair has updated the {kind} while you were editing. Saving will overwrite their changes with
              yours.
            </>
          }
          confirmLabel="Save anyway"
          confirmVariant="amber"
          onCancel={() => setOverwriteConfirm(false)}
          onConfirm={commitDraft}
        />
      </section>
    );
  }

  if (value === undefined || value.length === 0) return null;

  // --- Populated display ---
  return (
    <section aria-label={ariaLabel} className="tcq-row mb-4 relative">
      <BlockMarkdown className={`text-sm text-stone-700 dark:text-stone-300 ${isChair ? 'pr-9' : ''}`}>
        {value}
      </BlockMarkdown>
      {isChair && (
        <span className="absolute top-0 right-0">
          <DropdownMenu
            label={`${kindTitle} actions`}
            items={[
              { label: 'Edit', onSelect: () => onEditingChange(true) },
              'separator',
              { label: 'Delete…', variant: 'danger', onSelect: () => setDeleteConfirm(true) },
            ]}
            triggerClassName={ROW_ACTIONS_TRIGGER_CLASSES}
          >
            <EllipsisHorizontalIcon />
          </DropdownMenu>
        </span>
      )}

      <ConfirmDialog
        open={deleteConfirm}
        title={`Delete ${kindTitle}`}
        body={
          <>
            Delete the {kind}? This clears it for everyone. You can re-add it later, but the current content will be
            lost.
          </>
        }
        confirmLabel="Delete"
        confirmVariant="red"
        onCancel={() => setDeleteConfirm(false)}
        onConfirm={() => {
          setDeleteConfirm(false);
          save('', () => {});
        }}
      />
    </section>
  );
}

interface ConfirmDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  /** Background colour for the confirm button — red for destructive, amber for overwrite. */
  confirmVariant: 'red' | 'amber';
  /** Called on Cancel, and on Esc, the back gesture, or a click outside the dialog. */
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * The confirmation dialog shared by the delete and overwrite flows of the
 * agenda prologue/epilogue: a native modal `<dialog>` (see `useNativeDialog`),
 * so it traps focus, returns it to whatever opened it, and is cancelled by
 * Esc, the back gesture, or a click outside it, as the app's other dialogs
 * are. It opens with its title focused (see `dialogTitleFocus`), so a stray
 * Enter doesn't confirm it.
 */
function ConfirmDialog({ open, title, body, confirmLabel, confirmVariant, onCancel, onConfirm }: ConfirmDialogProps) {
  const { dialogRef, renderContents } = useNativeDialog(open, onCancel);
  const confirmClasses = confirmVariant === 'red' ? 'bg-red-600 hover:bg-red-700' : 'bg-amber-700 hover:bg-amber-800';
  return (
    <dialog
      ref={dialogRef}
      aria-label={title}
      className="tcq-dialog w-[min(24rem,calc(100vw-2rem))] max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-lg
                 border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 p-6 text-left
                 shadow-lg dark:shadow-stone-950/50"
    >
      {renderContents && (
        <>
          <h3
            {...dialogTitleFocus}
            className="text-lg font-semibold text-stone-800 dark:text-stone-200 mb-2 outline-none"
          >
            {title}
          </h3>
          <p className="text-sm text-stone-600 dark:text-stone-400 mb-4">{body}</p>
          <div className="flex gap-3 justify-end">
            <button
              type="button"
              onClick={onCancel}
              className="text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100
                         transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className={`${confirmClasses} text-white px-4 py-1.5 rounded text-sm font-medium transition-colors cursor-pointer`}
            >
              {confirmLabel}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
