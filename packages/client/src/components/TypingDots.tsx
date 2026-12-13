/**
 * Three bouncing dots in place of a topic that its author has yet to save (see
 * `QueueEntry.pending`), wherever they aren't writing it. They are drawn by
 * `.tcq-typing-dots` in index.css, at a size that follows the text around
 * them, and keep still for users who prefer reduced motion.
 */
export function TypingDots() {
  return (
    <span
      className="tcq-typing-dots text-stone-500 dark:text-stone-400 align-middle"
      role="status"
      aria-label="Composing topic"
    >
      <span />
      <span />
      <span />
    </span>
  );
}
