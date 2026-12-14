/**
 * Modal dialog in which a chair adds or edits the queue saved with an agenda
 * item, which becomes the meeting's queue once the item is reached. Opened from
 * the item's ⋯ menu. The queue is edited as text, in the format that Copy Queue
 * writes and Restore Queue reads, so that a queue can be moved between them.
 * Saving an empty field leaves the item without one. The dialog closes once the
 * server accepts it.
 */

import { useId, useState, type FormEvent } from 'react';
import { MAX_QUEUE_ENTRIES, MAX_QUEUE_TOPIC_LENGTH, type AgendaItem } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useTabHidden } from '../contexts/TabDraftsContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { dialogAutoFocusAtEnd } from '../hooks/useNativeDialog.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';
import { submitOnModifiedEnter } from '../lib/inlineForm.js';
import { inputValidation, phoneField, textField } from '../lib/inputStyles.js';
import { fitsInOneMessage } from '../lib/messageSize.js';
import { parseSavedQueue, QUEUE_TEXT_EXAMPLE, savedQueueAsText, type InvalidLine } from '../lib/queueText.js';
import { ActionButton } from './ActionButton.js';
import { Dialog } from './Dialog.js';
import { DialogError } from './DialogError.js';
import { DialogHeader } from './DialogHeader.js';
import { InlineMarkdown } from './InlineMarkdown.js';

interface SavedQueueDialogProps {
  /** The item whose saved queue to edit, as the agenda now has it, or null while the dialog is closed. */
  item: AgendaItem | null;
  onClose: () => void;
}

/** The most of a line that can't be saved to quote, in characters. */
const MAX_QUOTED_LENGTH = 40;

/** Says which line can't be saved, and how to put it right. */
function invalidLineError({ tooLong, text, number }: InvalidLine): string {
  const quoted = text.length > MAX_QUOTED_LENGTH ? `${text.slice(0, MAX_QUOTED_LENGTH - 1)}…` : text;
  const line = `Line ${number} (“${quoted}”)`;
  if (tooLong) {
    const most = MAX_QUEUE_TOPIC_LENGTH.toLocaleString('en-US');
    return `${line} is too long. A topic can have at most ${most} characters.`;
  }
  return (
    `${line} isn’t a queue entry. ` +
    'Start it with “New Topic:”, “Reply:”, or “Clarifying Question:”, then say what it is about.'
  );
}

export function SavedQueueDialog({ item, onClose }: SavedQueueDialogProps) {
  const { meeting } = useMeetingState();
  const open = item !== null;
  // The dialog closes while its tab is hidden, as a modal that nobody could see
  // would still hold the rest of the page, but what has been typed is kept.
  const hidden = useTabHidden();
  const { submit, error } = useSubmission({ open, inDialog: true });
  const disconnected = useDisconnectedReason('save this');
  const fieldId = useId();
  const noteId = useId();

  // What has been typed, and why it can't be sent as it is, if it can't. Each
  // opening starts from the queue that the item has saved by then, as `initial`.
  // The item is kept for the dialog to name through its closing animation. All
  // adjusted while rendering.
  const [initial, setInitial] = useState('');
  const [draft, setDraft] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [shown, setShown] = useState<AgendaItem | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (item && item !== shown) setShown(item);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      const text = savedQueueAsText(item.savedQueue ?? [], meeting?.users ?? {});
      setInitial(text);
      setDraft(text);
      setProblem(null);
    }
  }

  // Another chair can save one while this one is open. One the same as the draft
  // leaves nothing to replace: it may be this dialog's own, saved as the
  // connection dropped.
  const saved = item ? savedQueueAsText(item.savedQueue ?? [], meeting?.users ?? {}) : initial;
  const overtaken = saved !== initial && saved !== draft.trim();

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!item) return;
    const { entries, invalid } = parseSavedQueue(draft);
    const payload = { id: item.id, entries };
    let reason: string | undefined;
    if (invalid) reason = invalidLineError(invalid);
    else if (entries.length > MAX_QUEUE_ENTRIES) reason = `A queue can have at most ${MAX_QUEUE_ENTRIES} entries`;
    else if (!fitsInOneMessage(payload))
      reason = 'There is too much to save at once. Shorten it, or save fewer entries.';

    if (reason === undefined) {
      submit('agenda:setSavedQueue', payload, onClose);
      return;
    }
    setProblem(reason);
    const field = e.currentTarget.querySelector('textarea');
    field?.setCustomValidity(reason);
    field?.focus();
    if (invalid) field?.setSelectionRange(invalid.start, invalid.end);
  }

  // As the item's menu had it, whatever is saved while the dialog is open.
  const title = initial === '' ? 'Add saved queue' : 'Edit saved queue';

  return (
    <Dialog
      open={open && !hidden}
      // It also reports closing when it is the tab that closed it.
      onClose={() => {
        if (!hidden) onClose();
      }}
      label={title}
      size="2xl"
      // A queue can be long, so once it has been changed, only the dialog's own
      // buttons discard it, as with the agenda's and the Log's long texts.
      closedBy={draft === initial ? 'any' : 'none'}
    >
      {/* Not validated by the browser, whose message would go as soon as anything is pressed. */}
      <form onSubmit={handleSubmit} onKeyDown={submitOnModifiedEnter} noValidate>
        <DialogHeader title={title} onClose={onClose} focusTitle={false} />
        <p className="mb-3 text-sm text-stone-600 dark:text-stone-300">
          This becomes the queue when{' '}
          <InlineMarkdown className="font-semibold text-stone-800 dark:text-stone-100">
            {shown?.name ?? ''}
          </InlineMarkdown>{' '}
          starts.
        </p>
        <label htmlFor={fieldId} className="mb-1 block text-xs font-medium text-stone-600 dark:text-stone-400">
          Queue entries, one per line
        </label>
        <textarea
          id={fieldId}
          ref={dialogAutoFocusAtEnd}
          value={draft}
          onChange={(e) => {
            e.target.setCustomValidity('');
            setProblem(null);
            setDraft(e.target.value);
          }}
          aria-describedby={noteId}
          placeholder={QUEUE_TEXT_EXAMPLE}
          rows={10}
          className={`${textField} ${phoneField} w-full px-3 py-2 font-mono ${inputValidation}`}
        />
        <p id={noteId} className="mt-1 mb-4 text-xs text-stone-600 dark:text-stone-400">
          Write each as “Type: topic (author)”. An entry without an author is yours.
        </p>
        {overtaken && (
          <p role="alert" className="mb-4 text-sm text-amber-900 dark:text-amber-200">
            This queue has changed since you opened it. Saving will replace the new one.
          </p>
        )}
        <DialogError error={problem ?? error} />
        <div className="flex justify-end gap-3">
          <button type="button" onClick={onClose} className={textButton}>
            Cancel
          </button>
          <ActionButton type="submit" unavailable={disconnected} className={`${primaryButton} px-4 py-1.5`}>
            Save
          </ActionButton>
        </div>
      </form>
    </Dialog>
  );
}
