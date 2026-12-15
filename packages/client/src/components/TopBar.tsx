/**
 * The bar along the top of every page (see `PageFrame`), holding the logo,
 * whatever tabs the page has, and the user menu, in a row. It is as tall on
 * every page, whatever is in it, which either fills that height or is centred
 * in it.
 *
 * The bar has to fit: one that can scroll sideways does so as its ≡ takes
 * focus, which closes the menu that ≡ has just opened. So each page shortens
 * what it puts in the bar, as far as it must (see `useStepsToFit`). Scrolling
 * is the last resort, for what is left once every part is shortened, as with
 * much enlarged text or the dev user-switcher's form.
 */

import type { ReactNode, Ref } from 'react';

interface TopBarProps {
  /**
   * The row that is measured, apart from the bar, whose padding would count in
   * the measurement. What is in it mustn't shrink until every part is in its
   * short form, so that a bar too narrow for it overflows, which
   * `useStepsToFit` looks for.
   */
  rowRef: Ref<HTMLDivElement>;
  /** The gaps between the parts, and any other layout of the row. */
  className: string;
  children: ReactNode;
}

export function TopBar({ rowRef, className, children }: TopBarProps) {
  return (
    <nav
      className="scrollbar-hide z-50 flex h-top-bar shrink-0 overflow-x-auto border-b border-stone-200 bg-white px-3 shadow-md
                 sm:px-6 dark:border-stone-700 dark:bg-stone-900"
      aria-label="Main navigation"
    >
      <div ref={rowRef} className={`flex min-w-0 flex-1 items-stretch ${className}`}>
        {children}
      </div>
    </nav>
  );
}
