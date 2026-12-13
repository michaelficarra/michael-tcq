import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { ActionButton } from './ActionButton.js';

interface EditActionsProps {
  onCancel: () => void;
}

/**
 * The small Save and Cancel of a form that edits part of the agenda in place:
 * an item, a session, or the prologue or epilogue. The forms that add to the
 * agenda, and those for a queue entry's topic, have larger ones (see
 * `InlineFormActions`).
 */
export function EditActions({ onCancel }: EditActionsProps) {
  const disconnected = useDisconnectedReason('save this');
  return (
    <>
      <ActionButton
        type="submit"
        unavailable={disconnected}
        className="text-xs cursor-pointer font-medium text-teal-700 not-aria-disabled:hover:text-teal-800
                   aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:text-teal-400
                   dark:not-aria-disabled:hover:text-teal-300 contrast-more:underline
                   contrast-more:underline-offset-3"
      >
        Save
      </ActionButton>
      <button
        type="button"
        onClick={onCancel}
        className="text-xs text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-stone-100 cursor-pointer"
      >
        Cancel
      </button>
    </>
  );
}
