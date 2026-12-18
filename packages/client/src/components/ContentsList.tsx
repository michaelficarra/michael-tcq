/**
 * The contents list of a long document, linking to each of its sections and
 * marking the one being read (see `useCurrentSection`). The Help tab's guide,
 * the Log tab, and the Agenda tab each have one.
 *
 * On wider screens it stays in view beside the document as that scrolls, and
 * once it is taller than the window allows, it scrolls by itself, keeping the
 * marked link in view. The caller places it beside the document, or where there
 * is no room for that, in a `ContentsSheet`, where each link is a row to fit a
 * finger. The groups and links tell that they are in one by the list's
 * `data-sheet` attribute.
 *
 * Paper leaves it out. The caller's grid has to give way there too, with
 * `print:block`, or the document would take the list's narrow column.
 *
 * A `ContentsList` holds `ContentsGroup`s, and each of those `ContentsLink`s.
 */

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { subheading } from './ui/headingStyles.js';

/**
 * Matches windows with room for a contents list beside the minutes or the
 * agenda: 1024px at the default text size. It is the same width as Tailwind's
 * `lg`, by which the caller's grid makes the list's column. From `md` to `lg`,
 * the Help tab's guide has a narrower list beside it, and is narrower itself.
 */
export const CONTENTS_MEDIA_QUERY = '(width >= 64rem)';

/**
 * The columns of a grid with a contents list beside a document, from `lg`: the
 * list, and the document as wide as a `column` page's. The Log and the Help
 * tab share them, so that switching between the 2 moves neither the list nor
 * the text. Their page is a `document` one (see `PageContent`), which widens to
 * fit both, the gap, and its padding, once the grid has `data-has-contents`.
 */
export const BESIDE_CONTENTS = 'lg:grid-cols-[clamp(16rem,24vw,18rem)_minmax(0,45rem)] lg:justify-center lg:gap-x-10';

/** How close to either end of the list, in pixels, the marked link may come before the list scrolls. */
const MARKED_LINK_MARGIN_PX = 24;

interface ContentsListProps {
  /** The element ID of the section being read, which its link marks. */
  current: string | null;
  /** Classes that place the list beside the document. */
  className?: string;
  /** Whether it is in a `ContentsSheet`, rather than beside the document. */
  inSheet?: boolean;
  children: ReactNode;
}

/**
 * How the list sits beside the document. It stays where it starts, as far from
 * the top as every page does, and ends at least twice as far from the bottom.
 * The other heights are those of whatever is above and below the page.
 */
const BESIDE_DOCUMENT =
  'md:sticky md:top-page md:max-h-[calc(100dvh-3*var(--spacing-page)-var(--spacing-top-bar)-var(--tcq-top-strips-height,0px)-var(--tcq-dock-height,0px))] ' +
  'md:self-start md:overflow-y-auto';
/** How it fills a `ContentsSheet` below the title. Scrolling past either end leaves the document where it is. */
const IN_SHEET = 'min-h-0 overflow-y-auto overscroll-contain pb-2';

export function ContentsList({ current, className = '', inSheet = false, children }: ContentsListProps) {
  const ref = useRef<HTMLElement>(null);

  // Scrolls only the list: `scrollIntoView` could move the document too, and
  // so interrupt the very scrolling that changed the section.
  useEffect(() => {
    const list = ref.current;
    const marked = list?.querySelector('[aria-current]');
    if (!list || !marked) return;
    const listBox = list.getBoundingClientRect();
    const markedBox = marked.getBoundingClientRect();
    const above = listBox.top + MARKED_LINK_MARGIN_PX - markedBox.top;
    const below = markedBox.bottom - (listBox.bottom - MARKED_LINK_MARGIN_PX);
    if (above > 0) list.scrollTop -= above;
    else if (below > 0) list.scrollTop += below;
  }, [current]);

  return (
    <nav
      ref={ref}
      aria-label="Contents"
      data-sheet={inSheet || undefined}
      className={`${inSheet ? IN_SHEET : BESIDE_DOCUMENT} print:hidden ${className}`}
    >
      {children}
    </nav>
  );
}

/** A run of links under a heading, if it has one. */
export function ContentsGroup({ heading, children }: { heading?: ReactNode; children: ReactNode }) {
  const headingId = useId();
  return (
    <div className="mb-4 in-data-sheet:mb-0">
      {heading !== undefined && (
        <p
          id={headingId}
          className={`mb-1 wrap-break-word in-data-sheet:mb-0 in-data-sheet:px-4 in-data-sheet:pt-3 in-data-sheet:pb-2
                      ${subheading}`}
        >
          <bdi>{heading}</bdi>
        </p>
      )}
      <ol
        aria-labelledby={heading !== undefined ? headingId : undefined}
        className="border-l border-stone-200 in-data-sheet:border-l-0 dark:border-stone-700"
      >
        {children}
      </ol>
    </div>
  );
}

interface ContentsLinkProps {
  /** The element ID of the section it links to. */
  sectionId: string;
  /** Whether that section is the one being read. */
  current: boolean;
  /** The section's number, if it has one. */
  number?: ReactNode;
  /** Classes for the number's column, such as its width. A list without numbers leaves it out, and the column with it. */
  numberClassName?: string;
  /** The section's title. One that wraps lines up with itself rather than with the number. */
  children: ReactNode;
}

export function ContentsLink({ sectionId, current, number, numberClassName, children }: ContentsLinkProps) {
  return (
    <li className="border-stone-200 in-data-sheet:border-t dark:border-stone-700">
      <a
        href={`#${sectionId}`}
        aria-current={current ? 'location' : undefined}
        className={`${
          current
            ? 'border-teal-600 font-medium text-teal-800 dark:border-teal-400 dark:text-teal-300'
            : 'border-transparent text-body hover:text-strong'
        } -ml-px flex border-l-2 py-0.5 pl-3 text-sm in-data-sheet:ml-0 in-data-sheet:min-h-11 in-data-sheet:items-center
          in-data-sheet:px-3.5`}
      >
        {numberClassName !== undefined && (
          <>
            <span className={`shrink-0 tabular-nums ${numberClassName}`}>{number}</span>{' '}
          </>
        )}
        <span className="min-w-0 flex-1">{children}</span>
      </a>
    </li>
  );
}

/**
 * Labels the link to where the meeting is now, with anything that says more
 * exactly where. Plainer than `NowChip`, whose outline would compete with the
 * mark on the section being read.
 */
export function ContentsNow({ children }: { children?: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 font-medium text-teal-700 dark:text-teal-400">
      <span aria-hidden="true" className="size-2 rounded-full bg-current" />
      <span>Now{children}</span>
    </span>
  );
}
