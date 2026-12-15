/** Bring the error into view, for a form long enough to scroll in its dialog. */
function scrollIntoView(el: HTMLElement | null): void {
  el?.scrollIntoView({ block: 'nearest' });
}

/**
 * Why the server refused what was submitted in a modal dialog, shown above
 * the dialog's buttons (see `useSubmission`). Looks as the agenda import's
 * error does.
 */
export function DialogError({ error }: { error: string | null }) {
  if (error === null) return null;
  return (
    <p ref={scrollIntoView} role="alert" className="mb-3 text-sm text-red-700 dark:text-red-400">
      {error}
    </p>
  );
}
