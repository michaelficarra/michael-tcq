/**
 * The form for writing a queue entry's topic in place: for its author to
 * finish a new entry, which is pending until they do, or for them or a chair
 * to edit one that has been saved. It is in the entry's row while the entry is
 * queued, and in the now card once it has been called, except on phones, where
 * it is in a sheet (see `TopicSheet`). It carries on in one from where it was
 * in another (see `TopicDraftsContext`).
 *
 * The reason for a point of order is written with it too, in the card or the
 * line that the point of order is in.
 *
 * Nobody else sees what is typed here until it is saved, which takes a
 * connection. Without one, whoever is typing can carry on, and save it later.
 */

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { MAX_QUEUE_TOPIC_LENGTH, withEomMarker, type QueueEntry } from '@tcq/shared';
import { useTopicDrafts, type TopicDraft, type TopicSelection } from '../contexts/TopicDraftsContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useSubmission } from '../hooks/useSubmission.js';
import type { AddableType } from '../lib/addable.js';
import { primaryButton } from '../lib/buttonStyles.js';
import { cancelOnEscape } from '../lib/inlineForm.js';
import { inputValidation, textField } from '../lib/inputStyles.js';
import { ActionButton } from './ActionButton.js';
import { AutoGrowTextarea } from './AutoGrowTextarea.js';
import { DialogError } from './DialogError.js';
import { InlineFormActions } from './InlineFormActions.js';

/**
 * What an editor needs to know of the entry, or of the turn it became once it
 * was called, or of a point of order (see `editorEntryOf`).
 */
export type TopicEditorEntry = Pick<QueueEntry, 'id' | 'topic' | 'eom' | 'pending'> & { type: AddableType };

interface TopicEditorProps {
  entry: TopicEditorEntry;
  /**
   * Where it is, which decides how it is drawn: in a row of the queue, the now
   * card or that of the points of order, a point of order's line above the other
   * tabs, or the phone's sheet.
   */
  place: 'row' | 'card' | 'line' | 'sheet';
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
  const { submit, sending, error } = useSubmission({ open, inDialog: inSheet });
  const drafts = useTopicDrafts();
  const { id } = entry;
  const isPending = entry.pending === true;
  const isPointOfOrder = entry.type === 'point-of-order';

  // For the sheet's Save, as `InlineFormActions` has its own. Enter clicks either.
  const disconnected = useDisconnectedReason('save this');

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
    (field: HTMLTextAreaElement | null) => {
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
          selection: document.activeElement === field ? [selectionStart, selectionEnd, selectionDirection] : null,
        });
      };
    },
    [drafts, id, start, updateDraft],
  );

  // Keep all of the editor in view while the user writes in it. The browser
  // brings only the field and its caret into view, and not the buttons below
  // it, which the end of a long queue would otherwise hide as the editor opens
  // or its field grows. By now the field has the focus, if it is to have it,
  // and is as tall as its text. The sheet has no need of this, as it always
  // has room for its buttons.
  const inlineFormRef = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    const form = inlineFormRef.current;
    if (form?.contains(document.activeElement)) form.scrollIntoView({ block: 'nearest' });
  }, [topic]);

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
   * - Non-empty input: emit `queue:edit` with the typed topic, or
   *   `pointOfOrder:edit` with the reason. If it is pending, the server takes
   *   any edit as finishing it.
   * - Empty input on a pending entry: treat as cancel. The input is pre-filled
   *   with the default-for-type, so reaching empty requires the author to have
   *   deliberately cleared it.
   * - Empty input on a saved entry: do nothing (existing entries can't be
   *   edited to nothing).
   */
  function save() {
    const trimmed = topic.trim();
    if (!trimmed) {
      if (isPending) onCancel();
    } else if (isPointOfOrder) {
      submit('pointOfOrder:edit', { id, reason: trimmed }, onSaved);
    } else {
      submit('queue:edit', { id, topic: trimmed }, onSaved);
    }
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
    onChange: change,
    // Submitting a pending entry empty cancels it. Edits to already-saved
    // entries still require non-empty.
    required: !isPending,
    maxLength: MAX_QUEUE_TOPIC_LENGTH,
    'aria-label': isPointOfOrder ? 'Reason for your point of order' : 'Topic description',
    'aria-describedby': describedBy,
    ref: fieldRef,
  };

  if (inSheet) {
    return (
      <form {...form} className="flex min-h-0 flex-col gap-3 px-4 pb-4">
        <AutoGrowTextarea
          {...field}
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
          <ActionButton type="submit" unavailable={disconnected} className={`${primaryButton} h-11 flex-1`}>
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
    <form
      {...form}
      ref={inlineFormRef}
      onKeyDown={cancelOnEscape(onCancel)}
      // Scrolled into view with the space that its row leaves around it.
      className="flex min-w-0 flex-1 scroll-my-2 flex-col gap-2"
    >
      <AutoGrowTextarea
        {...field}
        // The line doesn't scroll away with the tab below it, so a long reason
        // has to leave room for that.
        scrolls={place === 'line'}
        className={`${textField} w-full ${place === 'card' ? 'px-3 py-1.5 text-base' : 'px-2 py-1'} ${
          place === 'line' ? 'max-h-[30dvh]' : ''
        } ${
          // What is around it is tinted.
          isPointOfOrder ? 'bg-white' : ''
        } ${inputValidation}`}
      />
      <InlineFormActions submitLabel="Save" onCancel={onCancel} />
    </form>
  );
}
