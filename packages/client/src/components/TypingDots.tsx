/**
 * Three bouncing dots in place of a topic that its author has yet to save (see
 * `QueueEntry.pending`), wherever they aren't writing it. They are drawn by
 * `.tcq-typing-dots` in index.css, at a size that follows the text around
 * them, and keep still for users who prefer reduced motion.
 *
 * While the author is `disconnected` (see `QueueEntry.disconnected`), a word
 * after the dots says so. It is grey, as red is for the viewer's own
 * connection and for Points of Order, and outside the dots' live region, as a
 * connection can come and go too often to announce each time.
 */
export function TypingDots({ disconnected = false }: { disconnected?: boolean }) {
  return (
    <>
      <span
        className="tcq-typing-dots text-stone-500 dark:text-stone-400 align-middle"
        role="status"
        aria-label="Composing topic"
      >
        <span />
        <span />
        <span />
      </span>
      {disconnected && (
        <>
          {' '}
          <span
            title="The author is disconnected. They can finish this once they’re back."
            className="ml-1 align-middle text-sm text-stone-600 dark:text-stone-300"
          >
            Disconnected
          </span>
        </>
      )}
    </>
  );
}
