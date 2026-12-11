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
