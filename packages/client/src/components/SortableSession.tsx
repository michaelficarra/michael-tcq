/**
 * A row of the agenda for a session header, with the capacity of the run of
 * items it holds, which chairs can drag to reorder, and edit in place, or on
 * phones, in a sheet over the row (see `EditorForm`).
 */

import { memo, useMemo, useState } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { AgendaItem, Session } from '@tcq/shared';
import { useFormsInSheet } from '../contexts/FormSheetContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useReasonOnPress } from '../hooks/useReasonHint.js';
import { menuButtonIn, useReturnFocus } from '../hooks/useReturnFocus.js';
import { sessionSectionId } from '../lib/agendaSections.js';
import { liftedRow, slidesAside } from '../lib/rowStyles.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { SessionCapacityBar } from './SessionCapacityBar.js';
import { SessionEditor } from './SessionForm.js';
import { SessionTime } from './SessionTime.js';
import { RowMenu, type InsertHandler } from './AgendaRowMenu.js';

interface SortableSessionProps {
  session: Session;
  isChair: boolean;
  /**
   * Whether a chair can drag the header to reorder it (see `useDragHandles`).
   * Move to… in its ⋯ menu moves it either way.
   */
  reorderable: boolean;
  /**
   * Sum of durations across the full contiguous run that follows this
   * session, including items past capacity and any time that the current item
   * has run over its estimate, in milliseconds.
   */
  runTotal: number;
  /**
   * The items of that run, in agenda order, as they stand now (see
   * `useContainment`); drawn as the capacity bar.
   */
  runItems: AgendaItem[];
  /** How many of the run's leading items are past. */
  pastCount: number;
  /** The current agenda item's id, when it's one of the run's items. */
  currentItemId: string | undefined;
  /** That item's estimate in milliseconds, if it has one. */
  currentEstimateMs: number | undefined;
  /** Whether the session's whole run has concluded (see `computePastSessions`). */
  isPast: boolean;
  /** Whether the agenda is full, which disables adding below. */
  agendaFull: boolean;
  onInsert: InsertHandler;
  onMove: (id: string) => void;
  onDelete: (session: Session) => void;
  /** Whether `onDelete` asks for confirmation first. */
  confirmsDelete: boolean;
}

export const SortableSession = memo(function SortableSession({
  session,
  isChair,
  reorderable,
  runTotal,
  runItems,
  pastCount,
  currentItemId,
  currentEstimateMs,
  isPast,
  agendaFull,
  onInsert,
  onMove,
  onDelete,
  confirmsDelete,
}: SortableSessionProps) {
  const [editing, setEditing] = useState(false);
  // Someone who stops being a chair loses the editor, for good.
  if (editing && !isChair) setEditing(false);
  const inSheet = useFormsInSheet();

  // For the tooltip and labels that repeat the name. Memoised because it
  // parses markdown.
  const plainName = useMemo(() => plainDisplayText(session.name), [session.name]);

  const disconnected = useDisconnectedReason();
  const hasHandle = isChair && reorderable;
  const draggable = hasHandle && disconnected === undefined;
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, node, transform, transition, isDragging } =
    useSortable({
      id: session.id,
      disabled: !draggable || editing,
    });
  // Without a connection, the handle below stays where it is and says why it
  // can't be used. While the session is dragged, letting it go is what says why.
  const { pressProps, hint } = useReasonOnPress(isDragging ? undefined : disconnected);
  // The whole row can be dragged by pointer, but the session's name alone is
  // the handle for the keyboard and for screen readers, as the row holds other
  // controls. Naming it the activator means that a key pressed on one of those,
  // such as the ⋯ menu, doesn't start a drag.
  const handleProps = hasHandle
    ? {
        ref: setActivatorNodeRef,
        'aria-label': `Drag to reorder session ${plainName}`,
        title: disconnected ?? plainName,
        ...attributes,
        ...pressProps,
      }
    : { title: plainName };

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const returnFocus = useReturnFocus(editing, () => menuButtonIn(node.current));
  const startEditing = () => {
    returnFocus();
    setEditing(true);
  };

  // Makes the header the start of a section that the list of sessions links to
  // and marks (see AgendaContents), being edited or not. It takes focus from a
  // link, so that reading and tabbing carry on from there. It isn't a control,
  // so it draws no focus ring.
  const sectionId = sessionSectionId(session.id);
  const sectionProps = { id: sectionId, 'data-contents-section': sectionId, 'data-focus-home': '', tabIndex: -1 };

  // A link scrolls the header to just below the top of the tab, by less than
  // the gap between rows, so that none of the row before is left in view.
  const baseClasses = `scroll-mt-0.5 outline-none border-y border-stone-300 dark:border-stone-600 px-2 py-1.5 bg-stone-100 dark:bg-stone-800 ${slidesAside}`;

  // Keyed for the same reason as an agenda item's editor (see `SortableAgendaItem`).
  const editor = editing && <SessionEditor key="editor" session={session} onClose={() => setEditing(false)} />;

  if (editing && !inSheet) {
    return (
      <li
        ref={setNodeRef}
        {...sectionProps}
        style={style}
        className={`flex flex-wrap items-center gap-3 ${baseClasses}`}
      >
        {editor}
      </li>
    );
  }

  return (
    <li
      ref={setNodeRef}
      {...sectionProps}
      style={style}
      className={`tcq-row ${baseClasses} ${isDragging ? `relative z-10 ${liftedRow}` : ''} ${
        draggable ? 'cursor-grab active:cursor-grabbing' : ''
      }`}
      {...(draggable ? listeners : {})}
    >
      {/* On a phone, the name wraps beside the ⋯ menu rather than truncating,
          and the session's time takes a line of its own beneath them. */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
        <span
          {...handleProps}
          className="text-base font-bold uppercase tracking-wide text-stone-700 dark:text-stone-200 flex-1 min-w-0 truncate
                     max-sm:whitespace-normal"
        >
          <InlineMarkdown>{session.name}</InlineMarkdown>
        </span>
        {hasHandle && hint}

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
            onDelete={() => onDelete(session)}
            confirmsDelete={confirmsDelete}
          />
        )}
      </div>

      <SessionCapacityBar
        runItems={runItems}
        capacity={session.capacity}
        pastCount={pastCount}
        currentItemId={currentItemId}
        currentEstimateMs={currentEstimateMs}
      />
      {editor}
    </li>
  );
});
