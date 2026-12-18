/**
 * The contents list of a long document, linking to each of its sections and
 * marking the one being read (see `useCurrentSection`). The Help tab's guide,
 * the Log tab, and the Agenda tab each have one.
 *
 * Beside the document, it is in a card, as the agenda beside the queue is (see
 * `AgendaBeside`), and each group's heading is a band across it. On wider
 * screens the card stays in view as the document scrolls, and once the list is
 * taller than the window allows, it scrolls inside the card, keeping the marked
 * link in view, and fades at the card's foot. The caller places it beside the
 * document, or where there is no room for that, in a `ContentsSheet`, where each
 * link is a row to fit a finger.
 *
 * Paper leaves it out. The caller's grid has to give way there too, with
 * `print:block`, or the document would take the list's narrow column.
 *
 * A `ContentsList` holds `ContentsGroup`s, and each of those `ContentsLink`s.
 */

import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { subheading, subheadingType } from './ui/headingStyles.js';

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
 * The list's card marks where it ends, so the gap is as narrow as the Agenda's.
 */
export const BESIDE_CONTENTS =
  'lg:grid-cols-[clamp(17rem,calc(24vw+1rem),19rem)_minmax(0,45rem)] lg:justify-center lg:gap-x-6';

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
 * The card the list is in beside the document. It stays where it starts, as far
 * from the top as every page does.
 */
const CARD =
  'overflow-hidden rounded-card border border-stone-200 bg-white shadow-sm dark:border-stone-700 dark:bg-stone-900 ' +
  'md:sticky md:top-page md:self-start';
/**
 * How the list fills its card, which ends at least twice as far from the bottom
 * as every page starts from the top: the list is 2px shorter than that space,
 * for the card's border. The other heights are those of whatever is above and
 * below the page.
 */
const IN_CARD =
  'md:max-h-[calc(100dvh-3*var(--spacing-page)-var(--spacing-top-bar)-var(--tcq-top-strips-height,0px)-var(--tcq-dock-height,0px)-2px)] ' +
  'md:overflow-y-auto';
/** How it fills a `ContentsSheet` below the title. Scrolling past either end leaves the document where it is. */
const IN_SHEET = 'min-h-0 overflow-y-auto overscroll-contain pb-2';

/** Whether the groups and links are in a `ContentsSheet`, rather than in the card beside the document. */
const InSheetContext = createContext(false);

export function ContentsList({ current, className = '', inSheet = false, children }: ContentsListProps) {
  const ref = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // Whether the list in the card is taller than it can be, and so scrolls, and
  // fades at its foot (`tcq-fade-end`). Measured against its greatest height,
  // as the fade's padding makes the list itself taller.
  const [overflows, setOverflows] = useState(false);

  useEffect(() => {
    const list = ref.current;
    const content = contentRef.current;
    if (!list || !content || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() =>
      setOverflows(content.offsetHeight > parseFloat(getComputedStyle(list).maxHeight)),
    );
    observer.observe(list);
    observer.observe(content);
    return () => observer.disconnect();
  }, [inSheet]);

  // Scrolls only the list: `scrollIntoView` could move the document too, and
  // so interrupt the very scrolling that changed the section. The marked link
  // stops above the fade, which is the list's bottom padding.
  useEffect(() => {
    const list = ref.current;
    const marked = list?.querySelector('[aria-current]');
    if (!list || !marked) return;
    const listBox = list.getBoundingClientRect();
    const markedBox = marked.getBoundingClientRect();
    const fade = parseFloat(getComputedStyle(list).paddingBottom) || 0;
    const above = listBox.top + MARKED_LINK_MARGIN_PX - markedBox.top;
    const below = markedBox.bottom - (listBox.bottom - fade - MARKED_LINK_MARGIN_PX);
    if (above > 0) list.scrollTop -= above;
    else if (below > 0) list.scrollTop += below;
  }, [current]);

  if (inSheet) {
    return (
      <nav ref={ref} aria-label="Contents" className={`${IN_SHEET} print:hidden ${className}`}>
        <InSheetContext value>{children}</InSheetContext>
      </nav>
    );
  }
  return (
    <div className={`${CARD} print:hidden ${className}`}>
      <nav ref={ref} aria-label="Contents" className={`${IN_CARD} ${overflows ? 'tcq-fade-end' : ''}`}>
        {/* Measured for the list's height. A flow root, so that it holds the
            margin of the last group's links. */}
        <div ref={contentRef} className="flow-root">
          {children}
        </div>
      </nav>
    </div>
  );
}

/**
 * A run of links under a heading, if it has one. In the card, the heading is a
 * band across it, as is the agenda's in the card beside the queue, and a line
 * divides each group from the one before.
 */
export function ContentsGroup({ heading, children }: { heading?: ReactNode; children: ReactNode }) {
  const headingId = useId();
  const inSheet = useContext(InSheetContext);
  return (
    <div className={inSheet ? '' : 'border-stone-200 not-first:border-t dark:border-stone-700'}>
      {heading !== undefined && (
        <p
          id={headingId}
          className={`wrap-break-word ${
            inSheet
              ? `px-4 pt-3 pb-2 ${subheading}`
              : `border-b border-stone-200 bg-band px-3 py-1.75 text-label dark:border-stone-700 ${subheadingType}`
          }`}
        >
          <bdi>{heading}</bdi>
        </p>
      )}
      <ol
        aria-labelledby={heading !== undefined ? headingId : undefined}
        className={inSheet ? '' : 'mx-3 my-2.5 border-l border-stone-200 dark:border-stone-700'}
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
  const inSheet = useContext(InSheetContext);
  return (
    <li className={inSheet ? 'border-t border-stone-200 dark:border-stone-700' : ''}>
      <a
        href={`#${sectionId}`}
        aria-current={current ? 'location' : undefined}
        className={`${
          current
            ? 'border-teal-600 font-medium text-teal-800 dark:border-teal-400 dark:text-teal-300'
            : 'border-transparent text-body hover:text-strong'
        } flex border-l-2 py-0.5 text-sm ${inSheet ? 'min-h-11 items-center px-3.5' : '-ml-px pl-3'}`}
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
