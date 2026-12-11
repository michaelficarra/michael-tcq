/**
 * The Queue tab's form for restoring a copied queue (Restore Queue): a
 * textarea for pasting entries, one per line, which the server adds on
 * behalf of their original authors.
 */

import type { Ref } from 'react';
import { utf8ByteLength, MAX_QUEUE_ENTRIES, MAX_SOCKET_MESSAGE_BYTES, type QueueRestorePayload } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { textField } from '../lib/inputStyles.js';
import { parseRestoreText } from '../lib/queueText.js';

interface RestoreQueueFormProps {
  /**
   * What has been pasted, which the Queue tab keeps while the form is closed
   * (see QueuePanel).
   */
  text: string;
  onTextChange: (text: string) => void;
  /** Receives the textarea, which opening the form focuses (see `QueuePanelHandle`). */
  textareaRef: Ref<HTMLTextAreaElement>;
  onClose: () => void;
}

/** The restore form, mounted while it is open and can be shown. */
export function RestoreQueueForm({ text: restoreText, onTextChange, textareaRef, onClose }: RestoreQueueFormProps) {
  const { meeting } = useMeetingState();
  const socket = useSocket();
  // Set while a restore awaits the server's answer.
  const { submit: submitRestore, sending: restoring } = useSubmission();
  const { showToast } = useToast();

  /**
   * Restore the pasted queue in one `queue:restore`, which the server
   * accepts or refuses as a whole. Only as many entries as the queue has
   * room for are sent, and the paste stays open until the server accepts
   * it, so a refused restore can be corrected and retried.
   */
  function handleRestoreQueue() {
    if (!socket || !meeting || !restoreText.trim() || restoring) return;

    const parsed = parseRestoreText(restoreText);
    if (parsed.length === 0) {
      onTextChange('');
      onClose();
      return;
    }
    const room = Math.max(0, MAX_QUEUE_ENTRIES - meeting.queue.orderedIds.length);
    if (room === 0) {
      showToast({ message: `The queue is full (at most ${MAX_QUEUE_ENTRIES} entries).` });
      return;
    }
    const payload: QueueRestorePayload = { entries: parsed.slice(0, room) };
    // JSON overstates the size of the MessagePack the socket sends, so
    // anything that passes this fits in one message.
    if (utf8ByteLength(JSON.stringify(payload)) > MAX_SOCKET_MESSAGE_BYTES) {
      showToast({ message: 'There is too much to restore at once. Restore the queue in smaller parts.' });
      return;
    }
    const dropped = parsed.length - payload.entries.length;
    if (dropped > 0) {
      showToast({
        variant: 'warning',
        message:
          `The queue only has room for ${room} more ${room === 1 ? 'entry' : 'entries'}, ` +
          `so the last ${dropped === 1 ? 'one was' : `${dropped} were`} not restored.`,
      });
    }

    submitRestore('queue:restore', payload, () => {
      onTextChange('');
      onClose();
    });
  }

  return (
    <div className="mb-3 border border-stone-200 dark:border-stone-700 rounded-lg p-3 bg-white dark:bg-stone-900">
      <label htmlFor="restore-queue" className="block text-xs font-medium text-stone-600 dark:text-stone-400 mb-1">
        Paste queue items (one per line: "Type: topic")
      </label>
      <textarea
        id="restore-queue"
        ref={textareaRef}
        value={restoreText}
        onChange={(e) => onTextChange(e.target.value)}
        placeholder={
          'New Topic: My discussion point\nClarifying Question: How does this work?\nReply: I agree with the previous speaker\nPoint of Order: We should timebox this'
        }
        rows={5}
        // 16px on phones: iOS zooms the page into a smaller field it focuses.
        className={`${textField} w-full px-3 py-2 max-sm:text-base mb-2 font-mono`}
      />
      <div className="flex items-center gap-3">
        <button
          onClick={handleRestoreQueue}
          disabled={!restoreText.trim() || restoring}
          className="bg-teal-700 text-white px-4 py-1.5 rounded text-sm font-medium
                           enabled:hover:bg-teal-800 transition-colors cursor-pointer
                           disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Add to Queue
        </button>
        <button
          onClick={onClose}
          className="text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100
                           transition-colors cursor-pointer"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
