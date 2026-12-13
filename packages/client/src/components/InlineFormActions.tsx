import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';
import { ActionButton } from './ActionButton.js';

interface InlineFormActionsProps {
  /** What submitting the form does, as its button says. */
  submitLabel: 'Create' | 'Save';
  onCancel: () => void;
}

/**
 * The submit and Cancel buttons below the fields of an inline form that is
 * given room of its own, with a reminder of the keys that do the same: the
 * agenda's forms for a new item or session, a queue entry's topic, and the
 * reason for a point of order. The forms that fit on a line have smaller
 * buttons beside their fields (see `EditActions`).
 */
export function InlineFormActions({ submitLabel, onCancel }: InlineFormActionsProps) {
  const disconnected = useDisconnectedReason('save this');
  return (
    <div className="flex flex-wrap items-center gap-3">
      <ActionButton type="submit" unavailable={disconnected} className={`${primaryButton} px-4 py-1.5`}>
        {submitLabel}
      </ActionButton>
      <button type="button" onClick={onCancel} className={textButton}>
        Cancel
      </button>
      <span className="ml-auto text-xs text-stone-600 dark:text-stone-300">Enter to save · Esc to cancel</span>
    </div>
  );
}
