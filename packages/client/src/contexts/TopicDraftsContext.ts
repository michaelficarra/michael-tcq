/**
 * Keeps the editor of a queue entry's topic open as the entry moves between the
 * queue and the now card, and that of the reason for a point of order as its
 * raiser changes tab.
 *
 * Calling an entry takes its row out of the queue, and the editor in it, with
 * whatever its user was typing, possibly mid-word. The now card then opens an
 * editor of its own for the same entry, which picks up from the draft kept
 * here: the text, and the caret, if the user was typing. Undoing the call does
 * the reverse. Both editors change places in one React commit, so every key
 * that is pressed lands in one or the other, and none reaches the page, where
 * it would run as a shortcut. On phones, both are drawn as the same form in the
 * same sheet (see `FormSheet`), which just stays as it is. The draft passes in
 * the same way between the card and the line that a point of order is written in,
 * as one tab gives way to another (see `PointsOfOrderContext`).
 *
 * An entry has a draft from when its editor opens until its user saves or
 * gives up, whether or not anywhere is showing the editor. So one whose turn
 * ended is there again if the turn is given back.
 */

import { createContext, useContext, useEffect, useState } from 'react';

/** A selection in a text field, as the arguments of `setSelectionRange`. A caret is an empty one. */
export type TopicSelection = [start: number, end: number, direction: 'forward' | 'backward' | 'none'];

/** What an editor needs to carry on from where another left off. */
export interface TopicDraft {
  text: string;
  /** Whether the text is only the placeholder that a new entry's editor opens with, as its user has yet to type. */
  placeholder: boolean;
  /** The selection, if the field had the focus when it was last taken off the page, and otherwise null. */
  selection: TopicSelection | null;
  /** Whether the text has been sent to the server, which has yet to answer. */
  sending: boolean;
}

/**
 * The drafts, by the ID of the entry or the point of order. Nothing is drawn
 * from them except an editor as it opens, so changing one, as every key press
 * does, causes no renders.
 */
export interface TopicDrafts {
  get: (entryId: string) => TopicDraft | undefined;
  set: (entryId: string, draft: TopicDraft) => void;
  delete: (entryId: string) => void;
}

/** Provided by MeetingBody, around everywhere an editor can be. Without it, an editor that moves starts afresh. */
export const TopicDraftsContext = createContext<TopicDrafts>({ get: () => undefined, set: () => {}, delete: () => {} });

export function useTopicDrafts(): TopicDrafts {
  return useContext(TopicDraftsContext);
}

/**
 * Whether the viewer has the topic of the entry `entryId` open for editing,
 * and a function to change that, for whichever of the queue and the now card
 * is showing the entry. Or the same of the reason for a point of order, whose
 * ID can be null, while the viewer has none up, and can change: each starts
 * afresh.
 *
 * An editor opens by itself on a new entry that was added in this window
 * (`composing`), even when the row or card is already on screen as it turns
 * out to be one, and again if the page is refreshed. The author's other windows
 * show the entry as everyone else's do (see `MeetingContextState.addedHere`),
 * until they choose to edit it there.
 *
 * If they finish it there, the editor here closes, unless it has been typed
 * in, as they may have more to say than they saved.
 *
 * It also closes, whatever is in it, once the viewer may no longer edit the
 * entry (`allowed`), as when a chair who was editing someone else's is removed.
 */
export function useTopicEditing(
  entryId: string | null,
  composing: boolean,
  allowed: boolean,
): [boolean, (editing: boolean) => void] {
  const drafts = useTopicDrafts();
  /** Whether there is a draft to carry on from that has more in it than a new entry's placeholder. */
  const hasDraft = () => entryId !== null && drafts.get(entryId)?.placeholder === false;
  const [editing, setEditing] = useState(() => composing || hasDraft());
  // Adjusted while rendering.
  const [last, setLast] = useState({ entryId, composing });
  if (entryId !== last.entryId || composing !== last.composing) {
    setLast({ entryId, composing });
    if (entryId !== last.entryId) setEditing(composing || hasDraft());
    else if (composing) setEditing(true);
    else if (!hasDraft()) setEditing(false);
  }
  if (editing && !allowed) setEditing(false);

  // Drop the draft of an editor that closed by itself, just above.
  useEffect(() => {
    if (!editing && entryId !== null) drafts.delete(entryId);
  }, [drafts, entryId, editing]);

  /**
   * Open the editor, or close it for good, rather than for another to take
   * over from. Closing drops the draft at once, not after the next render:
   * that may also draw the entry as saved, or called, as the server sends
   * such changes right behind its acceptance of a save, and the editor would
   * then carry on from the draft.
   */
  function changeEditing(editing: boolean) {
    if (!editing && entryId !== null) drafts.delete(entryId);
    setEditing(editing);
  }

  return [editing, changeEditing];
}
