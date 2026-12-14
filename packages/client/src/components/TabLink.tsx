/**
 * One tab in a page's top bar: on the meeting page (see NavBar) and on the
 * home page.
 */

import { tabLinkClick } from '../lib/meetingTabs.js';

interface TabLinkProps<T extends string> {
  tab: T;
  label: string;
  selected: boolean;
  onSelect: (tab: T) => void;
  /** The id of the panel that the tab shows, if the page gives it one. */
  controls?: string;
  /**
   * Receives the label's element, by which the tab list places its sliding
   * underline (see `useSlidingTabUnderline`).
   */
  onLabelRef?: (el: HTMLElement | null) => void;
}

/**
 * A tab that links to its own fragment (`#queue`), rather than a button, so
 * that a middle click or a modified click opens it in a new browser tab or
 * window (see `tabLinkClick`). The link spans the bar's height, and its
 * padding around the label sets that height; the label carries the hover
 * underline, so that it stays close to the text. The label draws the link's
 * focus ring too: the bar clips what overflows it, which would cut off the
 * top and bottom of a ring around the link.
 */
export function TabLink<T extends string>({ tab, label, selected, onSelect, controls, onLabelRef }: TabLinkProps<T>) {
  return (
    <a
      role="tab"
      href={`#${tab}`}
      aria-selected={selected}
      aria-controls={controls}
      className={`group flex items-center py-2.25 text-base font-medium cursor-pointer transition-colors focus-visible:outline-none ${
        selected
          ? 'text-stone-900 dark:text-stone-100'
          : 'text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100'
      }`}
      onClick={tabLinkClick(tab, onSelect)}
    >
      {/*
        The selected tab's teal underline is drawn by the tab list's single sliding indicator
        (so it can animate between tabs), not by this border. All tabs keep a transparent
        border-b-2 to reserve the space and to host the faint hover hint on the others.
        The top padding matches the bottom padding and border, so the label is centred in
        the bar, level with what is beside the tabs.

        Where the system forces its colours, a transparent border shows like any other,
        so it takes the page's colour.

        The high contrast themes set the selected tab in bold. The hidden `::after`, a bold
        copy of the label, keeps every label as wide as it is in bold, so that the tabs
        don't move as the selection does.
      */}
      <span
        ref={onLabelRef}
        data-label={label}
        className={`pt-1.5 pb-1 border-b-2 forced-colors:border-[Canvas] transition-colors group-focus-visible:focus-ring contrast-more:after:invisible
                    contrast-more:after:block contrast-more:after:h-0 contrast-more:after:overflow-hidden
                    contrast-more:after:font-bold contrast-more:after:content-[attr(data-label)] ${
                      selected
                        ? 'border-transparent contrast-more:font-bold'
                        : 'border-transparent group-hover:border-stone-300 dark:group-hover:border-stone-600'
                    }`}
      >
        {label}
      </span>
    </a>
  );
}
