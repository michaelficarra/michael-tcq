import { useFormsInSheet } from '../contexts/FormSheetContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { ActionButton } from './ui/ActionButton.js';

interface InlineFormActionsProps {
  /** What submitting the form does, as its button says. */
  submitLabel: 'Add' | 'Save';
  /** Whether Enter starts a new line in the form's field, so that submitting takes another key with it. */
  multiline?: boolean;
  /** Whether submitting sends nothing, and so needs no connection. */
  sendsNothing?: boolean;
  onCancel: () => void;
}

/**
 * The submit and Cancel buttons below the fields of every form for something on
 * the meeting's tabs: a queue entry's topic, the reason for a point of order, an
 * agenda item or session, the prologue or epilogue, and an item's conclusion,
 * which phones also have as the item ends.
 *
 * In place, a reminder of the keys that do the same is beside them. On phones,
 * where they are in a sheet (see `FormSheet`), they are as tall as a fingertip
 * needs, and unequal, as they are side by side.
 */
export function InlineFormActions({
  submitLabel,
  multiline = false,
  sendsNothing = false,
  onCancel,
}: InlineFormActionsProps) {
  const inSheet = useFormsInSheet();
  const verb = submitLabel === 'Add' ? 'add' : 'save';
  const disconnected = useDisconnectedReason(`${verb} this`);
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-3 max-sm:gap-2">
      <ActionButton
        type="submit"
        unavailable={sendsNothing ? undefined : disconnected}
        look="primary"
        size="sheet"
        className="max-sm:flex-1"
      >
        {submitLabel}
      </ActionButton>
      {inSheet ? (
        <ActionButton look="neutral" size="sheet" className="max-sm:px-6" onClick={onCancel}>
          Cancel
        </ActionButton>
      ) : (
        <ActionButton look="text" onClick={onCancel}>
          Cancel
        </ActionButton>
      )}
      <span className="ml-auto text-xs text-body max-sm:hidden">
        {multiline ? `Ctrl/Cmd+Enter to ${verb}` : `Enter to ${verb} · Esc to cancel`}
      </span>
    </div>
  );
}
