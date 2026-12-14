import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';
import { ActionButton } from './ActionButton.js';

interface InlineFormActionsProps {
  /** What submitting the form does, as its button says. */
  submitLabel: 'Create' | 'Save';
  /** Whether Enter starts a new line in the form's field, so that saving takes another key with it. */
  multiline?: boolean;
  onCancel: () => void;
}

/**
 * The submit and Cancel buttons below the fields of every form for something on
 * the meeting's tabs: a queue entry's topic, the reason for a point of order, an
 * agenda item or session, the prologue or epilogue, and an item's conclusion.
 *
 * In place, a reminder of the keys that do the same is beside them. On phones,
 * where they are in a sheet (see `FormSheet`), they are as tall as a fingertip
 * needs, and unequal, as they are side by side.
 */
export function InlineFormActions({ submitLabel, multiline = false, onCancel }: InlineFormActionsProps) {
  const disconnected = useDisconnectedReason('save this');
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-3 max-sm:gap-2">
      <ActionButton
        type="submit"
        unavailable={disconnected}
        className={`${primaryButton} px-4 py-1.5 max-sm:h-11 max-sm:flex-1`}
      >
        {submitLabel}
      </ActionButton>
      <button
        type="button"
        onClick={onCancel}
        className={`${textButton} max-sm:h-11 max-sm:rounded max-sm:border max-sm:border-stone-300 max-sm:px-6
                    max-sm:font-medium max-sm:text-stone-700 max-sm:hover:bg-stone-50 max-sm:dark:border-stone-600
                    max-sm:dark:text-stone-200 max-sm:dark:hover:bg-stone-800`}
      >
        Cancel
      </button>
      <span className="ml-auto text-xs text-stone-600 max-sm:hidden dark:text-stone-300">
        {multiline ? 'Ctrl/Cmd+Enter to save' : 'Enter to save · Esc to cancel'}
      </span>
    </div>
  );
}
