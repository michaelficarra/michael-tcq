/**
 * The looks of the headings in capitals, of which there are 2: one for what
 * heads a part of a page, and one for what is inside a part. A heading's look
 * goes by that alone, whatever element it is. Spacing around it, and whether
 * its text can be selected, are the caller's.
 *
 * Not for what is in capitals but heads nothing, such as a chip or a key cap.
 * The agenda in presentation mode (see `PresentedAgenda`) and the headings that
 * chairs write in Markdown (see `BlockMarkdown`) have scales of their own.
 */

/**
 * The heading of a part of a page, such as Speaker queue, Chairs, or one of the
 * home page's lists. A session's name is one wherever its items are listed under
 * it, except in a list of contents (see `subheading`).
 */
export const sectionHeading = 'text-sm font-bold tracking-wider text-stone-700 uppercase dark:text-stone-200';

/** A `subheading` without its colour, for one whose colour says something, such as a point of order's red. */
export const subheadingType = 'text-xs font-bold tracking-wider uppercase';

/**
 * A heading inside a part of a page, a dialog, or a menu, such as the now card's
 * Speaking and Up next, or a group's in a list of contents.
 */
export const subheading = `${subheadingType} text-stone-500 dark:text-stone-400`;
