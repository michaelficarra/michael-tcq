/**
 * Keeps a queue entry's topic editor open as the entry moves between the
 * queue and the now card.
 *
 * Calling an entry takes its row out of the queue, and the editor in it, with
 * whatever its user was typing, possibly mid-word. The now card then opens an
 * editor of its own for the same entry, which picks up from the draft kept
 * here: the text, and the caret, if the user was typing. Undoing the call does
 * the reverse. Both editors change places in one React commit, so every key
 * that is pressed lands in one or the other, and none reaches the page, where
 * it would run as a shortcut. On phones, both are drawn in the same sheet (see
 * `TopicSheet`), and the draft passes between them in the same way.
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
 * The drafts, by entry ID. Nothing is drawn from them except an editor as it
 * opens, so changing one, as every key press does, causes no renders.
 */
export interface TopicDrafts {
  get: (entryId: string) => TopicDraft | undefined;
  set: (entryId: string, draft: TopicDraft) => void;
  delete: (entryId: string) => void;
}

/** Provided by the Queue tab, around both places an editor can be. Without it, an editor that moves starts afresh. */
export const TopicDraftsContext = createContext<TopicDrafts>({ get: () => undefined, set: () => {}, delete: () => {} });

export function useTopicDrafts(): TopicDrafts {
  return useContext(TopicDraftsContext);
}

/**
 * Whether the viewer has the topic of the entry `entryId` open for editing,
 * and a function to change that, for whichever of the queue and the now card
 * is showing the entry.
 *
 * An editor opens by itself on the viewer's own new entry (`ownPending`),
 * even when the row or card is already on screen as it turns out to be one.
 * That is so in each of their windows, of which they type in 1, so the others'
 * editors close once the entry is no longer pending. One that has been typed
 * in stays open until its user closes it: the server also stops waiting for a
 * topic when it loses the author's connection, and they may have more to write
 * once they are back.
 */
export function useTopicEditing(entryId: string, ownPending: boolean): [boolean, (editing: boolean) => void] {
  const drafts = useTopicDrafts();
  /** Whether there is a draft to carry on from that has more in it than a new entry's placeholder. */
  const hasDraft = () => drafts.get(entryId)?.placeholder === false;
  const [editing, setEditing] = useState(() => ownPending || hasDraft());
  // Adjusted while rendering.
  const [wasOwnPending, setWasOwnPending] = useState(ownPending);
  if (ownPending !== wasOwnPending) {
    setWasOwnPending(ownPending);
    if (ownPending) setEditing(true);
    else if (!hasDraft()) setEditing(false);
  }

  // Drop the draft of an editor that closed by itself, just above.
  useEffect(() => {
    if (!editing) drafts.delete(entryId);
  }, [drafts, entryId, editing]);

  /**
   * Open the editor, or close it for good, rather than for another to take
   * over from. Closing drops the draft at once, not after the next render:
   * that may also draw the entry as saved, or called, as the server sends
   * such changes right behind its acceptance of a save, and the editor would
   * then carry on from the draft.
   */
  function changeEditing(editing: boolean) {
    if (!editing) drafts.delete(entryId);
    setEditing(editing);
  }

  return [editing, changeEditing];
}
