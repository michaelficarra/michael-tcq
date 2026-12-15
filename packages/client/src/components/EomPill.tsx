/**
 * Marks a queue topic as EOM ("end of message"): its author doesn't need to
 * speak, so the chair can read it out and move on. Rendered immediately
 * before the topic text wherever an EOM topic appears (queue rows, the
 * current speaker and topic, the log, the saved-topics dropdown), so a chair
 * scanning the queue finds it in the same place on every row.
 *
 * The visible "EOM" is the community's own term for this; the `<abbr>`
 * title expands it on hover for anyone who hasn't met it.
 *
 * The pill's letters are smaller than the text beside it, so sitting them
 * on the shared baseline leaves the box looking low next to the larger
 * capitals; raising it by 0.1em centres the box on them instead.
 */
export function EomPill({ className = '' }: { className?: string }) {
  return (
    <abbr
      title="End of message"
      className={`inline-block shrink-0 rounded-control px-2 py-0.5 align-[0.1em] text-xs leading-4 font-bold
                  no-underline cursor-help select-none print-fill bg-violet-600 text-white
                  dark:bg-violet-400 dark:text-violet-950 ${className}`}
    >
      EOM
    </abbr>
  );
}
