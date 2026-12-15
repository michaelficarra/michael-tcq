/**
 * The editor of a queue entry's topic, or of the reason for a point of order,
 * as the phone's sheet has it (see `FormSheet`). The row or the now card that it
 * belongs to goes on showing the entry as everyone else sees it.
 *
 * The sheet names the type of the entry. Beside that, it reminds the author of
 * a new entry that they have their place already, so needn't hurry, or says
 * whose entry is being edited.
 */

import { useContext, useEffect, useId, useLayoutEffect, type RefObject } from 'react';
import { meetingConcluded, userKey, type UserKey } from '@tcq/shared';
import { FormSheetContext } from '../contexts/FormSheetContext.js';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useTabDraft, useTabHidden } from '../contexts/TabDraftsContext.js';
import { useTopicDrafts } from '../contexts/TopicDraftsContext.js';
import { ADDABLE_LABELS } from '../lib/addable.js';
import { calledHint } from '../lib/calledHint.js';
import { nameIn } from '../lib/userNames.js';
import { SheetNote } from './FormSheet.js';
import { TopicEditor, type TopicEditorEntry } from './TopicEditor.js';

interface SheetedTopicEditorProps {
  /** The entry, or the turn it became once it was called, or the point of order. */
  entry: TopicEditorEntry & { userId: UserKey };
  /** Whether the entry has been called. */
  called: boolean;
  /** The entry's row, or the now card's account of it. A point of order is always in sight, so gives none. */
  placeRef?: RefObject<HTMLElement | null>;
  onSaved: () => void;
  onCancel: () => void;
}

/**
 * Stands for an open editor in the row or card that it belongs to, and hands it
 * to the sheet for as long as it is mounted. Draws nothing itself. Outside the
 * tabs, as a point of order's is, it counts as on show.
 */
export function SheetedTopicEditor({ placeRef, entry, called, onSaved, onCancel }: SheetedTopicEditorProps) {
  const handToSheet = useContext(FormSheetContext);
  const { meeting, user } = useMeetingState();
  const noteId = useId();
  const hidden = useTabHidden();
  const drafts = useTopicDrafts();
  // The sheet closes while the tab is hidden, and its editor with it, but what
  // was typed is kept.
  useTabDraft(true);

  const { type } = entry;
  const isPointOfOrder = type === 'point-of-order';
  const isOwn = user !== null && entry.userId === userKey(user);
  // Someone who has been called is told so beneath the field, where the now
  // card tells them on wider screens, in place of the note beside the title.
  const hint = called && isOwn && type !== 'point-of-order' ? calledHint(type) : null;
  let note: string;
  if (isPointOfOrder) {
    const audience = meeting && meetingConcluded(meeting.current) ? 'chairs' : 'meeting';
    note = entry.pending ? `The ${audience} can see that you’ve raised one.` : 'Editing your point of order';
  } else if (isOwn) {
    note = entry.pending ? 'You’re already in the queue' : 'Editing your entry';
  } else {
    note = `Editing ${nameIn(meeting?.users ?? {}, entry.userId)}’s entry`;
  }

  // In a layout effect, the sheet is drawn in the same task as the row or the
  // card, so that no key can be pressed between one editor and the next.
  useLayoutEffect(
    () =>
      handToSheet?.({
        id: entry.id,
        hidden,
        // The draft has a selection if the field in the row or card had the focus.
        hadFocus: (drafts.get(entry.id)?.selection ?? null) !== null,
        title: ADDABLE_LABELS[type],
        isPointOfOrder,
        note: hint === null && <SheetNote id={noteId}>{note}</SheetNote>,
        render: (open) => (
          <TopicEditor
            entry={entry}
            place="sheet"
            open={open}
            describedBy={noteId}
            onSaved={onSaved}
            onCancel={onCancel}
          >
            {hint !== null && (
              <p id={noteId} className="shrink-0 text-sm text-stone-600 dark:text-stone-300">
                {hint}
              </p>
            )}
          </TopicEditor>
        ),
        onCancel,
      }),
    [handToSheet, noteId, entry, type, isPointOfOrder, hint, note, hidden, drafts, onSaved, onCancel],
  );

  // To be in sight once the sheet closes. An editor drawn in place is brought
  // into view as its field takes the focus. Not in a layout effect, which runs
  // before the ref of an element around this one is set.
  useEffect(() => {
    placeRef?.current?.scrollIntoView({ block: 'nearest' });
  }, [placeRef]);

  return null;
}
