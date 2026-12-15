/**
 * The Queue tab's form for restoring a copied queue (Restore queue): a
 * textarea for pasting entries, one per line, which the server adds on
 * behalf of their original authors.
 */

import type { Ref } from 'react';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { QUEUE_BEING_RESTORED, useRestoreQueue } from '../hooks/useRestoreQueue.js';
import { fieldSize, textField } from '../lib/inputStyles.js';
import { parseRestoreText, QUEUE_TEXT_EXAMPLE } from '../lib/queueText.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';
import { ActionButton } from './ActionButton.js';
import { Field } from './Field.js';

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
  const disconnected = useDisconnectedReason();
  const { restore, restoring } = useRestoreQueue();

  /** Restore the pasted queue. The paste stays until the server accepts it, so a refused one can be corrected and retried. */
  function handleRestoreQueue() {
    if (!restoreText.trim()) return;
    const close = () => {
      onTextChange('');
      onClose();
    };
    const entries = parseRestoreText(restoreText);
    if (entries.length === 0) close();
    else restore(entries, close);
  }

  return (
    <div className="mb-3 border border-stone-200 dark:border-stone-700 rounded-card p-3 bg-white dark:bg-stone-900">
      <Field label={'Paste queue items (one per line: "Type: topic")'} className="mb-3">
        {(field) => (
          <textarea
            {...field}
            ref={textareaRef}
            value={restoreText}
            onChange={(e) => onTextChange(e.target.value)}
            placeholder={QUEUE_TEXT_EXAMPLE}
            rows={5}
            className={`${textField} ${fieldSize} w-full font-mono`}
          />
        )}
      </Field>
      <div className="flex items-center gap-3">
        <ActionButton
          onClick={handleRestoreQueue}
          unavailable={
            disconnected ??
            (restoring ? QUEUE_BEING_RESTORED : restoreText.trim() ? undefined : 'Paste at least 1 entry to add')
          }
          className={`${primaryButton} px-4 py-1.5`}
        >
          Add to queue
        </ActionButton>
        <button onClick={onClose} className={textButton}>
          Cancel
        </button>
      </div>
    </div>
  );
}
