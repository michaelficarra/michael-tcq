interface InlineFormActionsProps {
  onCancel: () => void;
}

/**
 * The Create and Cancel buttons of the agenda's inline forms for a new item
 * or session, with a reminder of the keys that do the same.
 */
export function InlineFormActions({ onCancel }: InlineFormActionsProps) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="submit"
        className="bg-teal-700 text-white px-4 py-1.5 rounded text-sm font-medium
                   hover:bg-teal-800 transition-colors cursor-pointer
                   focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 dark:focus:ring-offset-stone-900"
      >
        Create
      </button>
      <button
        type="button"
        onClick={onCancel}
        className="text-sm text-stone-600 dark:text-stone-300 hover:text-stone-900 dark:hover:text-stone-100 cursor-pointer"
      >
        Cancel
      </button>
      <span className="ml-auto text-xs text-stone-600 dark:text-stone-300">Enter to save · Esc to cancel</span>
    </div>
  );
}
