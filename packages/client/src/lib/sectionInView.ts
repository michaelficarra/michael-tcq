/**
 * Which section of a long document the reader is on, for a contents list to
 * mark (see `useCurrentSection`). The rule is ecmarkup's, from how it marks
 * the clause being read in a specification's table of contents
 * (https://github.com/tc39/ecmarkup/pull/526).
 *
 * Of the sections that start in the upper half of the view, that is:
 *
 * 1. the first that is wholly on the screen, or if there is none,
 * 2. the last, if any of it is on the screen: the one across the middle.
 *
 * So a section that is scrolling away gives way to the next as soon as that
 * is the one to read, and a section taller than the view stays marked all the
 * way through. Being the last to have started, rather than being at the
 * middle, means that a gap between 2 sections there, as for a heading over a
 * group of them, belongs to the one before it.
 */

/** Where a section is, by its top and bottom edges, in CSS pixels down the window. */
export interface SectionBox {
  id: string;
  top: number;
  bottom: number;
}

/**
 * How far past the view's edge, in CSS pixels, a section may reach and still
 * count as wholly on the screen, as layout and scrolling don't always land on
 * whole pixels.
 */
const TOLERANCE_PX = 1;

/**
 * The ID of the section being read, or null when there is none, as while the
 * view shows only what comes before the first section. `sections` are in
 * document order, and don't overlap.
 *
 * `linkedId` is for a view that can scroll no further down, where following a
 * link to one of the last sections can't bring it to the top. It names the
 * section whose link was followed, which is the one being read for as long as
 * its start is on the screen.
 */
export function sectionInView(
  sections: readonly SectionBox[],
  view: { top: number; bottom: number },
  linkedId?: string,
): string | null {
  const startsBelowTop = (section: SectionBox) => section.top >= view.top - TOLERANCE_PX;

  const linked = sections.find((section) => section.id === linkedId);
  if (linked && startsBelowTop(linked) && linked.top < view.bottom) return linked.id;

  const middle = (view.top + view.bottom) / 2;
  let lastStarted: SectionBox | undefined;
  for (const section of sections) {
    if (section.top > middle) break;
    if (startsBelowTop(section) && section.bottom <= view.bottom + TOLERANCE_PX) return section.id;
    lastStarted = section;
  }
  return lastStarted && lastStarted.bottom > view.top ? lastStarted.id : null;
}
