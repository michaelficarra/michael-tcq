/**
 * The looks of the headings in capitals, of which a page has 2: one for what
 * heads a part of it, and one for what is inside a part. A heading's look goes
 * by that alone, whatever element it is. Spacing around it, and whether its text
 * can be selected, are the caller's.
 *
 * Nothing else is in capitals, for which the lint rules ask for one of these,
 * except a tag beside a name, and the smallest of the headings that chairs write
 * in Markdown, which have a scale of their own (see `BlockMarkdown`).
 */

/**
 * The heading of a part of a page, such as Speaker queue, Chairs, or one of the
 * home page's lists. A session's name is one wherever its items are listed under
 * it, except in a list of contents (see `subheading`).
 */
export const sectionHeading = 'text-sm font-bold tracking-wider text-label uppercase';

/** A `subheading` without its colour, for one whose colour says something, such as a point of order's red. */
export const subheadingType = 'text-xs font-bold tracking-wider uppercase';

/**
 * A heading inside a part of a page, a dialog, or a menu, such as the now card's
 * Speaking and Up next, or a group's in a list of contents.
 */
export const subheading = `${subheadingType} text-stone-500 dark:text-stone-400`;

/** A `sectionHeading` in presentation mode, for the session's name above its items (see `PresentedAgenda`). */
export const stageHeading = 'text-lg font-bold tracking-wide text-label uppercase';
