import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { ActionButton } from './ActionButton.js';

interface EditActionsProps {
  onCancel: () => void;
  /** Why Save can't be used, where that isn't just that it must wait for the connection. */
  unavailable?: string;
  /** Whether to draw them larger, beside a field whose text is. */
  large?: boolean;
}

/**
 * The small Save and Cancel of a form that edits something in place: a queue
 * entry, an agenda item or session, or the agenda's prologue or epilogue.
 * The forms that add to the agenda have larger ones (see `InlineFormActions`).
 */
export function EditActions({ onCancel, unavailable, large = false }: EditActionsProps) {
  const disconnected = useDisconnectedReason('save this');
  const size = large ? 'text-sm' : 'text-xs';
  return (
    <>
      <ActionButton
        type="submit"
        unavailable={unavailable ?? disconnected}
        className={`${size} cursor-pointer font-medium text-teal-700 not-aria-disabled:hover:text-teal-800
                    aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:text-teal-400
                    dark:not-aria-disabled:hover:text-teal-300`}
      >
        Save
      </ActionButton>
      <button
        type="button"
        onClick={onCancel}
        className={`${size} text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-stone-100 cursor-pointer`}
      >
        Cancel
      </button>
    </>
  );
}
