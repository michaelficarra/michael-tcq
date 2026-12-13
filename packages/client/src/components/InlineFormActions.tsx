import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';
import { ActionButton } from './ActionButton.js';

interface InlineFormActionsProps {
  onCancel: () => void;
}

/**
 * The Create and Cancel buttons of the agenda's inline forms for a new item
 * or session, with a reminder of the keys that do the same.
 */
export function InlineFormActions({ onCancel }: InlineFormActionsProps) {
  const disconnected = useDisconnectedReason('save this');
  return (
    <div className="flex flex-wrap items-center gap-3">
      <ActionButton type="submit" unavailable={disconnected} className={`${primaryButton} px-4 py-1.5`}>
        Create
      </ActionButton>
      <button type="button" onClick={onCancel} className={textButton}>
        Cancel
      </button>
      <span className="ml-auto text-xs text-stone-600 dark:text-stone-300">Enter to save · Esc to cancel</span>
    </div>
  );
}
