/**
 * Agenda tab panel — the ordered list of agenda items and session headers,
 * with management controls for chairs.
 *
 * Everyone sees the chairs, the prologue and epilogue, and a numbered list
 * of items with the current item highlighted, past items dimmed, and each
 * session's capacity bar. While the meeting is paused, a line across the list
 * shows where (`PauseLine`). Items that have been discussed link to their
 * sections of the Log tab. In a wide window, a list of the sessions beside
 * the agenda links to each of them (`AgendaContents`).
 *
 * Chairs also get:
 * - an Export button beside the chairs;
 * - controls for adding, each where what it adds appears: below the list,
 *   "Add item", with its menu of other ways to add (`AgendaAddBar`), and in
 *   place of an unset prologue or epilogue, a box that opens its editor
 *   (`EditableMarkdownSection`). An empty agenda offers them its ways to
 *   begin instead of "No agenda items yet.";
 * - a ⋯ menu on each row to edit, move, or delete it, which asks first once
 *   the meeting has started (`DeleteAgendaEntryDialog`), or to add an item or
 *   session just below it, whose form opens in place, or on phones, in a sheet
 *   over the agenda (see `EditorForm`);
 * - drag-and-drop reordering, where dragging works (see `useDragHandles`).
 *
 * Presentation mode shows PresentedAgenda instead (see MeetingBody).
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DndContext, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import type { AgendaEntry, AgendaItem } from '@tcq/shared';
import {
  computePastSessions,
  currentAgendaItem,
  isAgendaItem,
  isSession,
  passedEntries,
  userKey,
  MAX_AGENDA_ENTRIES,
} from '@tcq/shared';
import { useMeetingState, useMeetingDispatch, useIsChair } from '../contexts/MeetingContext.js';
import { useFormsInSheet } from '../contexts/FormSheetContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useTabHidden } from '../contexts/TabDraftsContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { useAgendaAsOfNow } from '../hooks/useAgendaAsOfNow.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useDragHandles } from '../hooks/useDragHandles.js';
import { useDragSensors } from '../hooks/useDragSensors.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { serializeAgenda } from '../lib/agendaExport.js';
import { AT_START, agendaGroups, agendaMoves } from '../lib/agendaMoves.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { AGENDA_SECTION_ID_PREFIX, sessionSectionId } from '../lib/agendaSections.js';
import { listAnnouncements } from '../lib/listAnnouncements.js';
import { computeContainment } from '../lib/containment.js';
import { downloadFile } from '../lib/download.js';
import type { GroupEnd } from '../lib/moves.js';
import { closestPlace } from '../lib/keyboardPlaces.js';
import { restrictToList } from '../lib/restrictToList.js';
import { survivingPredecessor } from '../lib/survivingPredecessor.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { AgendaForm } from './AgendaForm.js';
import { AgendaAddBar } from './AgendaAddBar.js';
import { AgendaContents } from './AgendaContents.js';
import { ChairsSection } from './ChairsSection.js';
import { CONTENTS_MEDIA_QUERY } from './ContentsList.js';
import { DeleteAgendaEntryDialog } from './DeleteAgendaEntryDialog.js';
import { ExportButton } from './ExportButton.js';
import { KeepPlace } from './KeepPlace.js';
import { MoveEntryDialog } from './MoveEntryDialog.js';
import { SavedQueueDialog } from './SavedQueueDialog.js';
import { PauseLine } from './PauseLine.js';
import { SessionForm } from './SessionForm.js';
import type { NewEntryKind } from './AgendaRowMenu.js';
import { SortableAgendaItem } from './SortableAgendaItem.js';
import { SortableSession } from './SortableSession.js';
import { EditableMarkdownSection } from './EditableMarkdownSection.js';

/** The run of a session with no items, shared so that its props stay equal between renders. */
const EMPTY_RUN: AgendaItem[] = [];

/** An agenda for before the meeting has loaded, shared so that work memoised on it is kept. */
const NO_ENTRIES: AgendaEntry[] = [];

/** No items, for a meeting whose log has none finished. */
const NO_ITEMS: ReadonlySet<string> = new Set();

/** How many sessions the agenda needs for a list of links to them to be of use. */
const MIN_SESSIONS_TO_LIST = 2;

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

interface AgendaPanelProps {
  /**
   * The ids of the items with a finished section in the log (see
   * `finishedItemIds`), to link to. An item above the current one may have
   * none, as when a chair added it there after the meeting had moved on.
   */
  loggedItemIds?: ReadonlySet<string>;
}

export function AgendaPanel({ loggedItemIds = NO_ITEMS }: AgendaPanelProps) {
  const { meeting, user } = useMeetingState();
  const dispatch = useMeetingDispatch();
  const isChair = useIsChair();
  const socket = useSocket();
  const { showToast } = useToast();
  const disconnected = useDisconnectedReason();
  const reorderable = useDragHandles();
  const formsInSheet = useFormsInSheet();
  const [insertion, setInsertion] = useState<Insertion | null>(null);
  // The entry the Move dialog is open for.
  const [movingId, setMovingId] = useState<string | null>(null);
  // The entry that the delete confirmation is open for.
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // The item whose saved queue is being edited.
  const [savedQueueId, setSavedQueueId] = useState<string | null>(null);

  // Drag-and-drop sensors with keyboard support for accessibility.
  const sensors = useDragSensors();
  const listRef = useRef<HTMLOListElement>(null);

  const sendDelete = useCallback(
    (entry: AgendaEntry) => {
      socket?.emit(isSession(entry) ? 'session:delete' : 'agenda:delete', { id: entry.id });
    },
    [socket],
  );

  // A chair drafting an agenda deletes entries at once. Once the meeting has
  // started, and after it has concluded too, a dialog asks first.
  const started = meeting?.current.startedAt !== undefined;

  // Stable across renders so memo'd rows skip re-renders when only their
  // siblings change.
  const handleDelete = useCallback(
    (entry: AgendaEntry) => {
      if (started) setDeletingId(entry.id);
      else sendDelete(entry);
    },
    [started, sendDelete],
  );
  const openInsertion = useCallback((kind: NewEntryKind, afterId: string | null | undefined) => {
    setInsertion((prev) => ({ kind, afterId, key: (prev?.key ?? 0) + 1 }));
  }, []);
  const closeInsertion = useCallback(() => setInsertion(null), []);
  const openMove = useCallback((id: string) => setMovingId(id), []);
  const closeMove = useCallback(() => setMovingId(null), []);
  const openSavedQueue = useCallback((id: string) => setSavedQueueId(id), []);
  const closeSavedQueue = useCallback(() => setSavedQueueId(null), []);

  // Containment derived from the current agenda order + durations. Sessions
  // collect the contiguous run of items that follow them (stopping at the
  // next session header); items whose cumulative durations stay within the
  // session's capacity are rendered indented. The current item counts as the
  // time it has taken once that is over its estimate. Memoised so unrelated
  // state changes (e.g. a poll reaction or speaker advance) don't trigger the
  // linear walk.
  const agenda = meeting?.agenda;
  const agendaAsOfNow = useAgendaAsOfNow(agenda ?? NO_ENTRIES);
  const containment = useMemo(() => computeContainment(agendaAsOfNow), [agendaAsOfNow]);

  // Each item's display number. Memoised for the same reason as `containment`.
  const itemNumbers = useMemo(() => agendaItemNumbers(agenda ?? []), [agenda]);

  // The items of each session by the agenda alone, for what depends only on
  // which items those are. `containment` changes as the current item runs over,
  // and drawing every row, or the list of sessions, again with it would be for
  // nothing.
  const sessionItems = useMemo(() => computeContainment(agenda ?? []).runItems, [agenda]);

  // The list of sessions beside the agenda, and the element that holds the
  // agenda, for the list to find which session is being read.
  const roomForContents = useMediaQuery(CONTENTS_MEDIA_QUERY);
  const showContents = roomForContents && sessionItems.size >= MIN_SESSIONS_TO_LIST;
  const [body, setBody] = useState<HTMLElement | null>(null);

  // The group that each item's menu can send it to an end of.
  const groups = useMemo(() => agendaGroups(agenda ?? [], sessionItems), [agenda, sessionItems]);

  /** How the entry with `id` can be moved, for the Move dialog, or null once it has gone. */
  const movesOf = useCallback((id: string) => agendaMoves(agenda ?? [], itemNumbers, id), [agenda, itemNumbers]);

  /** Move the entry with `id` to just after the entry with `afterId`, or first when it is null. */
  const moveEntry = useCallback(
    (id: string, afterId: string | null) => {
      const items = agenda ?? [];
      const oldIndex = items.findIndex((e) => e.id === id);
      const afterIndex = afterId === null ? -1 : items.findIndex((e) => e.id === afterId);
      if (oldIndex === -1 || (afterId !== null && afterIndex === -1)) return;
      // Taking the entry out first shifts every later entry up by one.
      const newIndex = afterIndex < oldIndex ? afterIndex + 1 : afterIndex;
      if (newIndex === oldIndex) return;
      dispatch({ type: 'optimisticAgendaReorder', oldIndex, newIndex });
      socket?.emit('agenda:reorder', { id, afterId });
    },
    [agenda, dispatch, socket],
  );

  /** Move the item with `id` to an end of its group, from its menu. */
  const moveToEnd = useCallback(
    (id: string, end: GroupEnd) => {
      const group = groups.get(id);
      if (group) moveEntry(id, end === 'top' ? group.afterId : group.lastId);
    },
    [groups, moveEntry],
  );

  // What the rows are sorted by. A new array would draw every row again, as
  // each reads it through `useSortable`.
  const entryIds = useMemo(() => (agenda ?? []).map((entry) => entry.id), [agenda]);

  // What screen readers hear during a drag, in place of dnd-kit's defaults,
  // which name entries by id.
  const announcements = useMemo(() => listAnnouncements(agenda ?? []), [agenda]);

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

  // Someone who stops being a chair loses the form and dialogs that only
  // chairs can use; without this they would reappear were they made a
  // chair again.
  if (!isChair && (insertion || movingId !== null || deletingId !== null || savedQueueId !== null)) {
    setInsertion(null);
    setMovingId(null);
    setDeletingId(null);
    setSavedQueueId(null);
  }

  // Scroll the current agenda item, or a form that was left open in place, into
  // view whenever the tab is shown: as this mounts, including when the user
  // lands directly on `#agenda`, and when a form kept it mounted while hidden.
  // The trigger is the tab being shown, not the current item changing.
  //
  // A URL that names a session (`#agenda/<session id>`) opens the tab at that
  // session instead of the current item. The browser looks for the session
  // before it has been rendered, so can't do this itself, but it does follow
  // the links to the sessions once the tab is open.
  //
  // The active row is tagged with the dedicated `tcq-agenda-current-item`
  // class (see SortableAgendaItem), as is the line where a paused meeting
  // stopped (see PauseLine). Keeping the marker class separate from the
  // Tailwind utility classes means visual restyling can't break the scroll
  // behaviour by accident.
  const hidden = useTabHidden();
  useEffect(() => {
    if (hidden) return;
    const openForm = document.querySelector('#panel-agenda form');
    const fragment = window.location.hash.slice(1);
    const session = fragment.startsWith(AGENDA_SECTION_ID_PREFIX) ? document.getElementById(fragment) : null;
    if (session && !openForm) {
      session.scrollIntoView();
      session.focus({ preventScroll: true });
      return;
    }
    const el = openForm ?? document.querySelector('.tcq-agenda-current-item');
    el?.scrollIntoView({ block: 'center', behavior: 'auto' });
  }, [hidden]);

  // The tab renders this only once the meeting has loaded (see MeetingTab).
  if (!meeting) return null;

  // The Move dialog closes if another chair deletes its entry.
  if (movingId !== null && !meeting.agenda.some((e) => e.id === movingId)) setMovingId(null);

  // So do the delete confirmation and the saved queue's editor, and also if
  // another chair advances to their item: the current item can't be deleted,
  // and has the meeting's queue in place of a saved one.
  const others = meeting.agenda.filter((e) => e.id !== meeting.current.agendaItemId);
  const deleting = others.find((e) => e.id === deletingId);
  if (deletingId !== null && !deleting) setDeletingId(null);
  const savedQueueItem = others.filter(isAgendaItem).find((e) => e.id === savedQueueId);
  if (savedQueueId !== null && !savedQueueItem) setSavedQueueId(null);

  // Index of the current agenda item within the full entry array (`-1`
  // means there isn't one yet). Drives the current row's teal highlight and
  // Now chip, and the past-row dimming. Only agenda items can be "current"
  // — sessions are never current.
  const currentIndex = meeting.current.agendaItemId
    ? meeting.agenda.findIndex((e) => isAgendaItem(e) && e.id === meeting.current.agendaItemId)
    : -1;
  const currentItem = currentAgendaItem(meeting);
  // How many entries, from the top, are in the past: all of them once the
  // meeting has concluded, so that the conclusion the chair has just recorded
  // for the final item shows, which only past rows do.
  const passed = passedEntries(meeting);
  const { paused } = meeting.current;

  // Sessions whose entire run has concluded. Their capacity no longer
  // matters, so their headers give only the time their runs took, and the
  // in-list overflow indicators (divider + red duration pills) are
  // suppressed for them (issue #59).
  // Computed as a plain const, not memoised: it depends on `passed` (derived
  // after the early-return guard above) and the render already walks the
  // agenda O(n) just below.
  const pastSessionIds = computePastSessions(meeting.agenda, passed);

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

    // No drag starts without a connection, but one may be under way as it
    // goes. The entry then goes back to where it was.
    if (disconnected) {
      showToast({ message: disconnected });
      return;
    }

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

  // The list's children, flat and keyed, so that the inline form keeps its
  // state as the rows around it change: each entry, preceded by the
  // overflow divider where a session's overflow begins, with the form
  // wherever it is anchored, and the line where a paused meeting stopped.
  const rows: ReactNode[] = [];
  // On phones, the form is in the sheet, so its row holds only the form's state,
  // and isn't shown.
  const pushInsertionAt = (afterId: string | null | undefined, after?: AgendaEntry) => {
    if (!isChair || !insertion || insertion.afterId !== afterId) return;
    // A new item placed after a session header or an item of its run
    // joins the run, so its form is indented like the run.
    const joinsRun =
      insertion.kind === 'item' &&
      typeof afterId === 'string' &&
      (containment.runTotal.has(afterId) ||
        containment.containedBy.has(afterId) ||
        containment.overflowBy.has(afterId));
    const Form = insertion.kind === 'item' ? AgendaForm : SessionForm;
    rows.push(
      <li
        key="insert-form"
        hidden={formsInSheet}
        data-focus-home=""
        className={`my-1 rounded border-l-4 border-teal-500 bg-white dark:bg-stone-900 pl-3 pr-2 py-2 ${
          joinsRun ? 'sm:ml-4 md:ml-6' : ''
        }`}
      >
        <Form
          key={insertion.key}
          afterId={afterId}
          below={after && plainDisplayText(after.name)}
          onCancel={closeInsertion}
          onSubmit={closeInsertion}
        />
      </li>,
    );
  };

  /** Add the line where the meeting is paused, if that is after the first `count` entries. */
  const pushPauseAfter = (count: number) => {
    if (paused && count === passed) rows.push(<PauseLine key="pause" since={paused.since} />);
  };

  // The section that the rows being pushed belong to: the last session's, or
  // none above the first.
  let sectionId: string | undefined;
  pushPauseAfter(0);
  pushInsertionAt(null);
  meeting.agenda.forEach((entry, index) => {
    if (isSession(entry)) {
      sectionId = sessionSectionId(entry.id);
      const runItems = containment.runItems.get(entry.id) ?? EMPTY_RUN;
      // Only the session holding the current item is told of it, so the
      // others' memoised headers aren't re-rendered as it moves on.
      const currentRunItem = runItems.some((item) => item.id === currentItem?.id) ? currentItem : undefined;
      rows.push(
        <SortableSession
          key={entry.id}
          session={entry}
          isChair={isChair}
          reorderable={reorderable}
          runTotal={containment.runTotal.get(entry.id) ?? 0}
          runItems={runItems}
          // The run follows the header, so its past items are its first ones.
          pastCount={Math.min(runItems.length, Math.max(0, passed - index - 1))}
          isPast={pastSessionIds.has(entry.id)}
          currentItemId={currentRunItem?.id}
          currentEstimateMs={currentRunItem?.durationMs}
          agendaFull={agendaFull}
          onInsert={openInsertion}
          onMove={openMove}
          onDelete={handleDelete}
          confirmsDelete={started}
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
          isPast={index < passed}
          isCurrent={index === currentIndex}
          isIndented={containment.containedBy.has(entry.id) || overflowSessionId !== undefined}
          sectionId={sectionId}
          pastCapacity={pastCapacity}
          linksToLog={index !== currentIndex && loggedItemIds.has(entry.id)}
          currentItemStartedAt={index === currentIndex ? meeting.current.agendaItemStartTime : undefined}
          agendaFull={agendaFull}
          group={groups.get(entry.id)}
          meetingId={meeting.id}
          users={meeting.users}
          onInsert={openInsertion}
          onEditSavedQueue={openSavedQueue}
          onMove={openMove}
          onMoveToEnd={moveToEnd}
          onDelete={handleDelete}
          confirmsDelete={started}
        />,
      );
    }
    // Above the form, as whatever is added there comes next.
    pushPauseAfter(index + 1);
    pushInsertionAt(entry.id, entry);
  });
  pushInsertionAt(undefined);

  // In the tab's panel (see MeetingBody).
  return (
    <>
      {/* These elements stay as the list comes and goes, as when the window is
          resized, so that a form open inside them keeps its draft. */}
      <div className={showContents ? 'grid grid-cols-[clamp(13rem,18vw,16rem)_minmax(0,1fr)] gap-x-6' : ''}>
        {showContents && (
          <AgendaContents
            agenda={meeting.agenda}
            runItems={sessionItems}
            itemNumbers={itemNumbers}
            currentItemId={meeting.current.agendaItemId}
            root={body}
          />
        )}

        <div ref={setBody}>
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

          {/* Optional chair-authored prologue rendered above the agenda list. */}
          <EditableMarkdownSection
            kind="prologue"
            value={meeting.prologue}
            isChair={isChair}
            ariaLabel="Agenda prologue"
          />

          {rows.length === 0 ? (
            // Chairs see AgendaAddBar's ways to begin instead.
            !isChair && <p className="text-stone-600 dark:text-stone-300 italic mb-4">No agenda items yet.</p>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestPlace}
              // Lock the drag ghost to vertical motion and keep it at the
              // agenda list (the parent <ol>) — the list is strictly vertical
              // and chairs are the only ones who can drag (SortableContext is
              // disabled for non-chairs below).
              modifiers={[restrictToVerticalAxis, restrictToList]}
              onDragEnd={handleDragEnd}
              accessibility={{ announcements }}
            >
              <SortableContext items={entryIds} strategy={verticalListSortingStrategy} disabled={!isChair}>
                <KeepPlace listRef={listRef} order={containment}>
                  <ol ref={listRef} className="mb-4 space-y-1" aria-label="Agenda items">
                    {rows}
                  </ol>
                </KeepPlace>
              </SortableContext>
            </DndContext>
          )}

          {isChair && (
            <AgendaAddBar
              onAdd={(kind) => openInsertion(kind, undefined)}
              appendFormOpen={insertion !== null && insertion.afterId === undefined && !formsInSheet}
            />
          )}

          {/* Optional chair-authored epilogue rendered below the agenda list,
              and below the controls that add to the list, so that they stay
              next to it. */}
          <EditableMarkdownSection
            kind="epilogue"
            value={meeting.epilogue}
            isChair={isChair}
            ariaLabel="Agenda epilogue"
          />
        </div>
      </div>

      {isChair && (
        <>
          <MoveEntryDialog
            entryId={movingId}
            movesOf={movesOf}
            onMove={(placeId) => {
              if (movingId !== null) moveEntry(movingId, placeId === AT_START ? null : placeId);
            }}
            onClose={closeMove}
          />
          <DeleteAgendaEntryDialog
            entry={deleting ?? null}
            onConfirm={() => {
              if (deleting) sendDelete(deleting);
              setDeletingId(null);
            }}
            onCancel={() => setDeletingId(null)}
          />
          <SavedQueueDialog item={savedQueueItem ?? null} onClose={closeSavedQueue} />
        </>
      )}
    </>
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
      data-list-divider=""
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
