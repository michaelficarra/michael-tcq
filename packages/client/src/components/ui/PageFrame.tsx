/**
 * The frame that every page of the app sits in, so that nothing moves as
 * somebody goes from 1 page to another. `PageFrame` fills the window with a
 * column: the bar along the top, which is as tall on every page (`h-top-bar`;
 * see `TopBar`), then the page, then whatever is docked along the bottom.
 *
 * `PageContent` is the page, and has the padding that every page starts with
 * unless it asks to do without, so that none can be left without by mistake.
 * `PageMain` puts it in a scroller. A meeting's tabs, which differ in width,
 * share a scroller, so each is a `PageContent` of its own there (see
 * `MeetingTab`).
 *
 * The bar's height and the padding are `--spacing-top-bar` and
 * `--spacing-page`, in index.css, and whatever depends on either reads them.
 */

import type { HTMLAttributes, ReactNode, Ref } from 'react';

interface PageFrameProps {
  /** Any other classes for the column. */
  className?: string;
  children: ReactNode;
}

/** In the dark theme, text with no colour of its own takes the strongest of the palette's, as the browser's is pure white. */
export function PageFrame({ className = '', children }: PageFrameProps) {
  return (
    <div className={`flex h-dvh flex-col bg-stone-50 dark:bg-stone-900 dark:text-strong ${className}`}>{children}</div>
  );
}

const LAYOUTS = {
  /** As wide as the window, as a page is unless it says otherwise. */
  wide: 'p-page',
  /** In a column in the middle, no wider than is comfortable to read. */
  column: 'mx-auto max-w-3xl p-page',
  /**
   * Exactly as big as the scroller that it is in, without padding, for what is
   * laid out for itself: a tab as a room sees it, or one that scrolls within
   * itself, and so has a `PageContent` within that.
   */
  fill: 'h-full',
} as const;

type PageLayout = keyof typeof LAYOUTS;

interface PageContentProps extends HTMLAttributes<HTMLDivElement> {
  layout?: PageLayout;
  ref?: Ref<HTMLDivElement>;
}

export function PageContent({ layout = 'wide', className = '', ...attributes }: PageContentProps) {
  return <div className={`${LAYOUTS[layout]} ${className}`} {...attributes} />;
}

/** A page that scrolls as a whole, in the room that the rest of the frame leaves it. */
export function PageMain({ layout, children }: { layout?: PageLayout; children: ReactNode }) {
  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <PageContent layout={layout}>{children}</PageContent>
    </main>
  );
}
