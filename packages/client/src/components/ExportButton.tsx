/**
 * The small outlined Export button that saves a tab's content to a file:
 * the Log's minutes and the Agenda. One component, so the two tabs offer
 * export the same way. Hidden in presentation mode, and on paper.
 */
export function ExportButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="shrink-0 text-xs border border-stone-300 dark:border-stone-600 rounded px-2 py-0.5
                 text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors cursor-pointer presentation-hidden"
    >
      Export
    </button>
  );
}
