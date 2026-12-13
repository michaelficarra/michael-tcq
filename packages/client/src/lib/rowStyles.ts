/**
 * Classes that raise a queue or agenda row above the list while it is
 * dragged: a shadow and an outline. The row stays at full strength, so that
 * its text can be read as it moves and the rows it passes over don't show
 * through. The caller gives it an opaque background and, where the row itself
 * is what moves, a place above its siblings.
 */
export const liftedRow = 'shadow-lg ring-1 ring-stone-300 dark:ring-stone-600';

/**
 * Goes on everything that slides aside for a dragged row. The slide is an
 * inline style, which only an important rule can turn off for people who
 * prefer reduced motion.
 */
export const slidesAside = 'motion-reduce:transition-none!';

/**
 * Marks what says who is speaking, the now card and the strips that stand in
 * for it, during the viewer's own turn: the teal edge that marks their entries
 * in the queue, over a teal tint. The tint is translucent in dark mode, so it
 * goes on an element inside the one with the background. The caller takes the
 * edge's 3px off the padding beside it, so that nothing shifts as a turn
 * begins.
 */
export const ownTurn =
  'border-l-3 border-l-teal-600 bg-teal-50 dark:border-l-teal-500 dark:bg-teal-950/40 contrast-more:dark:bg-teal-900';

/**
 * Goes on the current agenda item's row, beside its teal tint, wherever a list
 * of the agenda shows it. In the high contrast themes a tint alone is too
 * faint to mark it, so an outline does too, and in the dark one the tint is as
 * strong as text on it allows.
 */
export const currentRow = 'contrast-more:outline-2 contrast-more:-outline-offset-2 contrast-more:dark:bg-teal-900';

/**
 * The colours of a queue entry's row, on the Queue tab and in presentation
 * mode alike: the list's alternating backgrounds, with a border to match. The
 * caller says which edges have the border.
 *
 * `index` is the entry's place in the queue, from 0.
 */
export function queueRowColours(index: number): string {
  const stripe = index % 2 === 0 ? 'bg-white dark:bg-stone-900' : 'bg-stone-100 dark:bg-stone-800';
  return `${stripe} border-stone-100 dark:border-stone-700`;
}

/** The teal edge of a queue entry's row that marks it as the viewer's own. */
export const ownQueueRow = 'border-l-3 border-l-teal-600 dark:border-l-teal-500';
