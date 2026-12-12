interface EditActionsProps {
  onCancel: () => void;
  /** Whether to draw them larger, beside a field whose text is. */
  large?: boolean;
}

/**
 * The small Save and Cancel of a form that edits something in place: a queue
 * entry, an agenda item or session, or the agenda's prologue or epilogue.
 * The forms that add to the agenda have larger ones (see `InlineFormActions`).
 */
export function EditActions({ onCancel, large = false }: EditActionsProps) {
  const size = large ? 'text-sm' : 'text-xs';
  return (
    <>
      <button
        type="submit"
        className={`${size} text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300 font-medium cursor-pointer`}
      >
        Save
      </button>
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
