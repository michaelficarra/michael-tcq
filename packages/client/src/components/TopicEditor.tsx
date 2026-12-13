/**
 * The form for writing a queue entry's topic in place: for its author to
 * finish a new entry, which is pending until they do, or for them or a chair
 * to edit one that has been saved. It is in the entry's row while the entry is
 * queued, and in the now card once it has been called, and carries on in one
 * from where it was in the other (see `TopicDraftsContext`).
 *
 * Nobody else sees what is typed here until it is saved.
 */

import { useCallback, useEffect, useEffectEvent, useState, type FormEvent } from 'react';
import { MAX_QUEUE_TOPIC_LENGTH, withEomMarker, type QueueEntry } from '@tcq/shared';
import { useTopicDrafts, type TopicDraft } from '../contexts/TopicDraftsContext.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { inputValidation, textField } from '../lib/inputStyles.js';
import { EditActions } from './EditActions.js';

interface TopicEditorProps {
  /** The entry, or the turn it became once it was called. */
  entry: Pick<QueueEntry, 'id' | 'topic' | 'eom' | 'pending'>;
  /** Give up on a pending entry, which has no saved topic to go back to. `onClose` is called as well. */
  onAbandon: () => void;
  /** Close the editor: once the server has accepted the topic, or on Cancel. */
  onClose: () => void;
  /** Whether it is in the now card, where text is larger than in the queue. */
  inCard?: boolean;
  /** The ID of an element that says more about the field. */
  describedBy?: string;
}

export function TopicEditor({ entry, onAbandon, onClose, inCard = false, describedBy }: TopicEditorProps) {
  const { submit, sending } = useSubmission();
  const drafts = useTopicDrafts();
  const { id } = entry;
  const isPending = entry.pending === true;

  // What this editor starts with: the draft of the entry's last editor, if it
  // takes over from one. Otherwise, both pending entries (server stamps the
  // default-for-type as the topic) and edits to already-saved entries start
  // with the current topic, all of it selected, so that the user can type over
  // it or submit it as it is. An EOM entry's is shown with its "(EOM)" marker
  // as ordinary text: the server derives the flag from the submitted text, so
  // deleting the marker clears it.
  const [start] = useState((): TopicDraft => {
    const draft = drafts.get(id);
    if (draft) return draft;
    const text = withEomMarker(entry.topic, entry.eom);
    return { text, placeholder: isPending, selection: [0, text.length, 'none'], sending: false };
  });
  const [topic, setTopic] = useState(start.text);

  /** Note `changes` in the entry's draft, unless it has been dropped, as a closed editor's is. */
  const updateDraft = useCallback(
    (changes: Partial<TopicDraft>) => {
      const draft = drafts.get(id);
      if (draft) drafts.set(id, { ...draft, ...changes });
    },
    [drafts, id],
  );

  /**
   * Put the focus and the caret where they belong as the field appears. If
   * the user had left the field that this one takes over from, the focus is
   * left alone.
   *
   * React runs the cleanup while the field is still on the page, and before
   * it runs this for a field that appears in the same commit.
   */
  const fieldRef = useCallback(
    (field: HTMLInputElement) => {
      if (!drafts.get(id)) drafts.set(id, start);
      const { selection } = drafts.get(id) ?? start;
      if (selection) {
        field.focus();
        field.setSelectionRange(...selection);
      }
      return () => {
        const { selectionStart, selectionEnd, selectionDirection } = field;
        updateDraft({
          selection:
            document.activeElement === field
              ? [selectionStart ?? 0, selectionEnd ?? 0, selectionDirection ?? 'none']
              : null,
        });
      };
    },
    [drafts, id, start, updateDraft],
  );

  // If the entry moved before the server had answered a save, the answer finds
  // the old editor gone, and this one would stay open. So send it again: the
  // server takes the same topic twice as readily as once.
  const resend = useEffectEvent(() => {
    if (start.sending) save();
  });
  useEffect(() => resend(), []);
  useEffect(() => updateDraft({ sending }), [sending, updateDraft]);

  /**
   * Send the topic, closing the form once the server accepts it.
   *
   * - Non-empty input: emit `queue:edit` with the typed topic. If the entry
   *   is pending, the server takes any edit as finishing it.
   * - Empty input on a pending entry: treat as cancel. The input is pre-filled
   *   with the default-for-type, so reaching empty requires the author to have
   *   deliberately cleared it.
   * - Empty input on a saved entry: do nothing (existing entries can't be
   *   edited to nothing).
   */
  function save() {
    const trimmed = topic.trim();
    if (trimmed) submit('queue:edit', { id, topic: trimmed }, onClose);
    else if (isPending) cancel();
  }

  /** Close without saving. A saved entry keeps the topic it has. */
  function cancel() {
    if (isPending) onAbandon();
    onClose();
  }

  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        save();
      }}
      className={`flex flex-1 items-center ${inCard ? 'gap-3' : 'gap-2'}`}
    >
      <input
        type="text"
        value={topic}
        onChange={(e) => {
          setTopic(e.target.value);
          updateDraft({ text: e.target.value, placeholder: false });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') cancel();
        }}
        // Submitting a pending entry empty cancels it. Edits to already-saved
        // entries still require non-empty.
        required={!isPending}
        maxLength={MAX_QUEUE_TOPIC_LENGTH}
        aria-label="Topic description"
        aria-describedby={describedBy}
        ref={fieldRef}
        // 16px on phones: iOS zooms the page into a smaller field it focuses.
        className={`${textField} flex-1 min-w-[100px] ${inCard ? 'px-3 py-1.5 text-base' : 'px-2 py-0.5 max-sm:text-base'} ${inputValidation}`}
      />
      <EditActions onCancel={cancel} large={inCard} />
    </form>
  );
}
