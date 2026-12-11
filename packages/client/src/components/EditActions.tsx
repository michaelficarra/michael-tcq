interface EditActionsProps {
  onCancel: () => void;
}

/**
 * The small Save and Cancel of a form that edits something in place: a queue
 * entry, an agenda item or session, or the agenda's prologue or epilogue.
 * The forms that add to the agenda have larger ones (see `InlineFormActions`).
 */
export function EditActions({ onCancel }: EditActionsProps) {
  return (
    <>
      <button
        type="submit"
        className="text-xs text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300 font-medium cursor-pointer"
      >
        Save
      </button>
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
