/**
 * A row of the agenda for one of its items, which chairs can move, by
 * dragging it or from its ⋯ menu, and edit in place, or on phones, in a sheet
 * over the row (see `EditorForm`).
 */

import { memo, useMemo, useState } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { AgendaItem, User, UserKey } from '@tcq/shared';
import { useFormsInSheet } from '../contexts/FormSheetContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { menuButtonIn, useReturnFocus } from '../hooks/useReturnFocus.js';
import { agendaGroupEnds, type AgendaGroup } from '../lib/agendaMoves.js';
import { itemSectionId } from '../lib/logSections.js';
import type { GroupEnd } from '../lib/moves.js';
import { currentRow, liftedRow, slidesAside } from '../lib/rowStyles.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { DragHandle } from './DragHandle.js';
import { AgendaItemEditor } from './AgendaForm.js';
import { AgendaProgress } from './AgendaProgress.js';
import { DurationPill } from './DurationPill.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { NowChip } from './NowChip.js';
import { UserBadge } from './UserBadge.js';
import { RowMenu, type InsertHandler } from './AgendaRowMenu.js';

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
   * The element ID of the header of the session this item is in, if it is in
   * one. Makes the row part of that session's section (see
   * `useCurrentSection`).
   */
  sectionId: string | undefined;
  /**
   * Whether a chair has a handle to drag the row by (see `useDragHandles`).
   * Its ⋯ menu moves it either way.
   */
  reorderable: boolean;
  /**
   * True when this item sits in the overflow tail of a session that isn't
   * past; its duration is drawn in red. The current item has the measure of
   * its time instead, whose red says that the item is over its own estimate.
   */
  pastCapacity: boolean;
  /** Whether the row links to the item's section of the Log tab. */
  linksToLog: boolean;
  /**
   * ISO timestamp at which the chair advanced onto this item, when this
   * item is the current one. Drives the live measure of its time.
   * Undefined for every non-current item so they don't subscribe to the
   * 1-second clock.
   */
  currentItemStartedAt: string | undefined;
  /** Whether the agenda is full, which disables adding below. */
  agendaFull: boolean;
  /** The group that the ⋯ menu can send the item to an end of. The same object until the agenda changes. */
  group: AgendaGroup | undefined;
  /**
   * The meeting's ID and users, to name the presenters and suggest others.
   * Passed in rather than read from the meeting, which would draw every row
   * again at every change.
   */
  meetingId: string;
  users: Readonly<Record<UserKey, User>>;
  onInsert: InsertHandler;
  onEditSavedQueue: (id: string) => void;
  onMove: (id: string) => void;
  onMoveToEnd: (id: string, end: GroupEnd) => void;
  onDelete: (item: AgendaItem) => void;
  /** Whether `onDelete` asks for confirmation first. */
  confirmsDelete: boolean;
}

export const SortableAgendaItem = memo(function SortableAgendaItem({
  item,
  index,
  displayNumber,
  isChair,
  isOwnItem,
  isPast,
  isCurrent,
  isIndented,
  sectionId,
  reorderable,
  pastCapacity,
  linksToLog,
  currentItemStartedAt,
  agendaFull,
  group,
  meetingId,
  users,
  onInsert,
  onEditSavedQueue,
  onMove,
  onMoveToEnd,
  onDelete,
  confirmsDelete,
}: SortableAgendaItemProps) {
  const [editing, setEditing] = useState(false);
  // Someone who stops being a chair loses the editor, for good.
  if (editing && !isChair) setEditing(false);
  const inSheet = useFormsInSheet();
  const disconnected = useDisconnectedReason();

  const { attributes, listeners, setNodeRef, node, transform, transition, isDragging } = useSortable({
    id: item.id,
    // Stays draggable while editing — the chair can reorder an item mid-edit
    // and the in-progress form state survives because the component is keyed
    // by item.id in the parent list, so React keeps the instance across the
    // reorder.
    disabled: !isChair || !reorderable || disconnected !== undefined,
  });

  const returnFocus = useReturnFocus(editing, () => menuButtonIn(node.current));
  const startEditing = () => {
    returnFocus();
    setEditing(true);
  };

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  // For labels that repeat the name. Memoised because it parses markdown.
  const plainName = useMemo(() => plainDisplayText(item.name), [item.name]);

  // Keyed, so that it stays as it is if the row takes to its other form, as
  // when a phone is turned on its side with the editor open.
  const editor = editing && (
    <AgendaItemEditor
      key="editor"
      item={item}
      users={users}
      meetingId={meetingId}
      isPast={isPast}
      onClose={() => setEditing(false)}
    />
  );
  const editingInPlace = editing && !inSheet;

  // Used in both display and editing modes.
  const dragHandle =
    isChair && reorderable ? (
      <DragHandle
        label={`Drag to reorder item ${displayNumber}`}
        // While the item is dragged, letting it go is what says why.
        unavailable={isDragging ? undefined : disconnected}
        attributes={attributes}
        listeners={listeners}
      />
    ) : null;

  // Background for the row: the current item's highlight, in the now card's
  // teal, wins over zebra striping. Dimming (reduced opacity + muted text)
  // applies to items strictly before the current one, never to the current
  // one, and only while the item is neither edited nor dragged. Dark mode dims
  // less, as its surfaces sit closer to its text, and the high contrast themes
  // set it in a lighter weight instead. It goes on what the row says rather
  // than on the row, whose opacity its link and menu would share.
  const rowBackground = isCurrent
    ? `bg-teal-100 dark:bg-teal-900/50 ${currentRow}`
    : index % 2 === 0
      ? 'bg-white dark:bg-stone-900'
      : 'bg-stone-100/50 dark:bg-stone-800/50';
  const dimClasses =
    isPast && !isDragging
      ? 'opacity-60 dark:opacity-70 text-stone-500 dark:text-stone-500 contrast-more:opacity-100 contrast-more:dark:opacity-100'
      : '';
  const weightWhenPast = isPast ? 'contrast-more:font-normal' : '';
  // The left border that marks the viewer's own items, dimmed to match.
  const ownBorder = !isOwnItem
    ? ''
    : isPast && !isDragging && !editingInPlace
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
  if (editingInPlace) {
    return (
      <li
        ref={setNodeRef}
        data-contents-section={sectionId}
        data-focus-home=""
        style={style}
        className={`flex items-center gap-3 border-b border-stone-100 dark:border-stone-700 pb-2 pt-1 px-2 rounded contrast-more:rounded-none ${slidesAside} ${rowBackground} ${containedClasses} ${currentMarker} ${ownBorder}`}
      >
        {dragHandle}
        <span className="text-lg font-semibold text-stone-600 dark:text-stone-300 tabular-nums min-w-[1.5rem] text-right select-none">
          {displayNumber}
        </span>
        {editor}
      </li>
    );
  }

  // --- Display mode ---
  const estimateMs = item.durationMs != null && item.durationMs > 0 ? item.durationMs : undefined;
  const elapsedSince = isCurrent ? currentItemStartedAt : undefined;
  const savedCount = item.savedQueue?.length ?? 0;
  return (
    <li
      ref={setNodeRef}
      data-contents-section={sectionId}
      data-focus-home=""
      style={style}
      className={`tcq-row flex items-center gap-3 border-b border-stone-100 dark:border-stone-700 pb-2 pt-1 px-2 rounded contrast-more:rounded-none ${slidesAside} ${
        isDragging ? `relative z-10 bg-white dark:bg-stone-800 ${liftedRow}` : rowBackground
      } ${containedClasses} ${currentMarker} ${ownBorder}`}
    >
      <div className={`flex min-w-0 flex-1 items-center gap-3 ${dimClasses}`}>
        {dragHandle}

        {/* Item number */}
        <span
          className={`text-lg font-semibold text-stone-600 dark:text-stone-300 tabular-nums min-w-[1.5rem] text-right select-none ${weightWhenPast}`}
        >
          {displayNumber}
        </span>

        <div className="flex-1 min-w-0">
          {isCurrent && <NowChip className="mr-2 align-middle" />}

          {/* Item name — the current row uses bolder, higher-contrast text
              so the actively-discussed item reads as emphatic. */}
          <InlineMarkdown
            className={`${isCurrent ? 'font-semibold text-stone-900 dark:text-stone-50' : 'font-medium text-stone-800 dark:text-stone-200'} ${weightWhenPast} align-middle`}
          >
            {item.name}
          </InlineMarkdown>

          {/* The item's duration, its presenters, and how many entries are in
              the queue saved with it, on a line of their own beneath the name,
              within which they wrap. The duration leads, so that the durations
              of successive rows line up for comparison.
              The current item has the time it has taken, measured against its
              estimate, in its duration's place; only it subscribes to the
              1-second clock. */}
          {(estimateMs !== undefined ||
            item.presenterIds.length > 0 ||
            elapsedSince !== undefined ||
            savedCount > 0) && (
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5">
              {elapsedSince !== undefined ? (
                <AgendaProgress since={elapsedSince} estimateMs={estimateMs} layout="row" className="text-sm" />
              ) : (
                estimateMs !== undefined && (
                  <DurationPill
                    durationMs={estimateMs}
                    isPast={isPast}
                    isCurrent={isCurrent}
                    pastCapacity={pastCapacity}
                  />
                )
              )}

              {/* Presenter badges — one per presenter. Stone-500 falls short
                  of 4.5:1 on the current row's teal, so they take the item
                  number's stone-600 there. */}
              {item.presenterIds.map((pid) => (
                <UserBadge
                  key={pid}
                  user={users[pid]}
                  size={16}
                  className={`text-sm ${isCurrent ? 'text-stone-600' : 'text-stone-500'} dark:text-stone-400`}
                />
              ))}

              {savedCount > 0 && (
                <span
                  title="Saved for when this item starts"
                  className="text-sm text-stone-600 tabular-nums dark:text-stone-400"
                >
                  {savedCount} in queue
                </span>
              )}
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
          className="mt-0.5 shrink-0 self-start text-sm/6 font-medium text-teal-700 transition-colors
                     hover:text-teal-800 dark:text-teal-400 dark:hover:text-teal-300
                     contrast-more:underline contrast-more:underline-offset-3"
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
          savedQueue={{
            exists: savedCount > 0,
            onEdit: onEditSavedQueue,
            unavailable: isCurrent ? 'This is the current item, so its queue is on the Queue tab' : undefined,
          }}
          onInsert={onInsert}
          onMove={onMove}
          toEnd={group && { ends: agendaGroupEnds(group, item.id), onMove: (end) => onMoveToEnd(item.id, end) }}
          onDelete={isCurrent ? undefined : () => onDelete(item)}
          confirmsDelete={confirmsDelete}
        />
      )}
      {editor}
    </li>
  );
});
