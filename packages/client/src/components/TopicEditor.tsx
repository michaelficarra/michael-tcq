/**
 * The form for writing a queue entry's topic in place: for its author to
 * finish a new entry, which is pending until they do, or for them or a chair
 * to edit one that has been saved. It is in the entry's row while the entry is
 * queued, and in the now card once it has been called, except on phones, where
 * it is in a sheet (see `TopicSheet`). It carries on in one from where it was
 * in another (see `TopicDraftsContext`).
 *
 * Nobody else sees what is typed here until it is saved.
 */

import { useCallback, useEffect, useEffectEvent, useState, type FormEvent, type ReactNode } from 'react';
import { MAX_QUEUE_TOPIC_LENGTH, withEomMarker, type QueueEntry } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useTopicDrafts, type TopicDraft, type TopicSelection } from '../contexts/TopicDraftsContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { primaryButton } from '../lib/buttonStyles.js';
import { inputValidation, textField } from '../lib/inputStyles.js';
import { DISCONNECTED_FROM_NEW_ENTRY } from '../lib/unavailable.js';
import { ActionButton } from './ActionButton.js';
import { AutoGrowTextarea } from './AutoGrowTextarea.js';
import { DialogError } from './DialogError.js';
import { EditActions } from './EditActions.js';

/** What an editor needs to know of the entry, or of the turn it became once it was called. */
export type TopicEditorEntry = Pick<QueueEntry, 'id' | 'topic' | 'eom' | 'pending'>;

interface TopicEditorProps {
  entry: TopicEditorEntry;
  /** Where it is, which decides how it is drawn. */
  place: 'row' | 'card' | 'sheet';
  /** Whether it is still wanted, rather than only being shown as the sheet it is in animates closed. */
  open?: boolean;
  /** The ID of an element that says more about the field. */
  describedBy?: string;
  /** Called once the server has accepted the topic, to close the editor. */
  onSaved: () => void;
  /** Give up on the topic, and close the editor. A pending entry has no saved topic to go back to. */
  onCancel: () => void;
  /** In the sheet, shown between the field and the buttons. */
  children?: ReactNode;
}

export function TopicEditor({ entry, place, open = true, describedBy, onSaved, onCancel, children }: TopicEditorProps) {
  const inSheet = place === 'sheet';
  const inCard = place === 'card';
  const { submit, sending, error } = useSubmission({ open, inDialog: inSheet });
  const drafts = useTopicDrafts();
  const { id } = entry;
  const isPending = entry.pending === true;

  // Without a connection, an edit can be saved later, as can the topic of an
  // entry that has been called, whose turn goes on. A new entry that is still
  // queued will have gone by then.
  const queued = useMeetingState().meeting?.queue.entries[id] !== undefined;
  const disconnected = useDisconnectedReason('save this');
  const saveUnavailable = disconnected && isPending && queued ? DISCONNECTED_FROM_NEW_ENTRY : disconnected;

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
   * In a sheet that has yet to open, the field can't take the focus, so it is
   * marked for the sheet to focus as it opens, which keeps its selection (see
   * `useNativeDialog`).
   *
   * React runs the cleanup while the field is still on the page, and before
   * it runs this for a field that appears in the same commit.
   */
  const fieldRef = useCallback(
    (field: HTMLInputElement | HTMLTextAreaElement | null) => {
      // Only for the types: with a cleanup, React never passes null.
      if (!field) return;
      if (!drafts.get(id)) drafts.set(id, start);
      const { text, selection } = drafts.get(id) ?? start;
      const dialog = field.closest('dialog');
      if (dialog && !dialog.open) {
        const atEnd: TopicSelection = [text.length, text.length, 'none'];
        field.setAttribute('autofocus', '');
        field.setSelectionRange(...(selection ?? atEnd));
      } else if (selection) {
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
    if (trimmed) submit('queue:edit', { id, topic: trimmed }, onSaved);
    else if (isPending) onCancel();
  }

  function change(text: string) {
    setTopic(text);
    updateDraft({ text, placeholder: false });
  }

  const form = {
    onSubmit: (e: FormEvent) => {
      e.preventDefault();
      save();
    },
  };
  const field = {
    value: topic,
    // Submitting a pending entry empty cancels it. Edits to already-saved
    // entries still require non-empty.
    required: !isPending,
    maxLength: MAX_QUEUE_TOPIC_LENGTH,
    'aria-label': 'Topic description',
    'aria-describedby': describedBy,
    ref: fieldRef,
  };

  if (inSheet) {
    return (
      <form {...form} className="flex min-h-0 flex-col gap-3 px-4 pb-4">
        <AutoGrowTextarea
          {...field}
          onChange={change}
          rows={3}
          // The sheet is only so tall, so the field gives up height to keep
          // the buttons in view.
          scrolls
          enterKeyHint="done"
          // 16px text: iOS zooms the page into a field with smaller, once it
          // has the focus.
          className={`${textField} min-h-12 w-full px-3 py-2 text-base ${inputValidation}`}
        />
        {children}
        <DialogError error={error} />
        {/* As tall as a fingertip needs, and unequal, as they are side by side. */}
        <div className="flex shrink-0 gap-2">
          <ActionButton type="submit" unavailable={saveUnavailable} className={`${primaryButton} h-11 flex-1`}>
            Save
          </ActionButton>
          <button
            type="button"
            onClick={onCancel}
            className="h-11 cursor-pointer rounded border border-stone-300 px-6 text-sm font-medium text-stone-700
                       transition-colors hover:bg-stone-50 dark:border-stone-600 dark:text-stone-200
                       dark:hover:bg-stone-800"
          >
            Cancel
          </button>
        </div>
      </form>
    );
  }

  return (
    <form {...form} className={`flex flex-1 items-center ${inCard ? 'gap-3' : 'gap-2'}`}>
      <input
        {...field}
        type="text"
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
        }}
        className={`${textField} flex-1 min-w-[100px] ${inCard ? 'px-3 py-1.5 text-base' : 'px-2 py-0.5'} ${inputValidation}`}
      />
      <EditActions onCancel={onCancel} unavailable={saveUnavailable} large={inCard} />
    </form>
  );
}
