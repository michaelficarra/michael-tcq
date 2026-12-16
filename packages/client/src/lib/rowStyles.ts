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
 * in the queue, over a teal tint. The caller takes the edge's 3px off the
 * padding beside it, so that nothing shifts as a turn begins.
 */
// eslint-disable-next-line no-restricted-syntax -- It goes on square corners, where a border is straight.
export const ownTurn = 'border-l-3 border-l-own bg-tint';

/**
 * Marks the current agenda item's row, wherever a list of the agenda shows it.
 * In the high contrast themes a tint alone is too faint for that, so an outline
 * does too.
 */
export const currentRow = 'bg-marked contrast-more:outline-2 contrast-more:-outline-offset-2';

/**
 * The line below each row of a list of queue entries or agenda items, whose
 * colour the caller gives. The light and dark themes tell the rows apart by
 * their alternating backgrounds, or by the space around them, and have no line.
 * The high contrast themes need one, as those backgrounds are too faint there,
 * and so do forced colours, such as those of Windows contrast themes, which
 * leave them out.
 */
export const rowLine = 'contrast-more:border-b forced-colors:border-b';

/**
 * The colours of a queue entry's row, on the Queue tab and in presentation
 * mode alike: the list's alternating backgrounds, and the line below the row in
 * the themes that have one (see `rowLine`).
 *
 * `index` is the entry's place in the queue, from 0.
 */
export function queueRowColours(index: number): string {
  const stripe = index % 2 === 0 ? 'bg-white dark:bg-stone-900' : 'bg-stone-100 dark:bg-stone-800';
  return `${stripe} border-stone-100 dark:border-stone-700`;
}
