/**
 * The meeting page's tab bar on a phone, along the bottom of the screen:
 * Agenda · Queue · Log · More. MeetingPage renders it in place of the top
 * bar's tabs below 40rem (see `usePhoneLayout`), where the top bar has room
 * for only the logo, the meeting title, the connection status, and the
 * user's avatar.
 *
 * Help, the fourth view, moves under More, with the items of the top bar's
 * ≡ menu (`AppMenuItems`), which on a phone has no room of its own. As no
 * tab is selected while Help is open, More is marked instead.
 *
 * While the reader scrolls a tab down, the bar stows away to give the
 * content its room, and it comes back as they scroll up (see
 * `useStowOnScroll`). Its row collapses, and the bar goes with the row's top
 * edge, off the bottom of the screen. It stays in the tab order, and shows
 * while it holds keyboard focus, so that a keyboard can always reach it.
 *
 * The bar publishes the height it takes up as `--tcq-tab-bar-height` (see
 * `usePublishedHeight`), which the toasts read to sit above it.
 */

import { useRef } from 'react';
import { useMenuButton } from '../hooks/useMenuButton.js';
import { usePublishedHeight } from '../hooks/usePublishedHeight.js';
import { useStowOnScroll } from '../hooks/useStowOnScroll.js';
import { TAB_LABELS, tabLinkClick, type Tab } from '../lib/meetingTabs.js';
import { AppMenuItems } from './UserMenu.js';
import { CalendarDaysIcon, ChatBubbleLeftRightIcon, EllipsisHorizontalIcon, NotepadIcon } from './icons.js';
import { MenuPanel } from './Menu.js';

/** The views with a tab of their own, and each one's icon. */
const TABS = [
  ['agenda', CalendarDaysIcon],
  ['queue', ChatBubbleLeftRightIcon],
  ['log', NotepadIcon],
] as const;

/**
 * The chrome of the tabs and of More: an icon over a label, filling an equal
 * share of the bar, with a teal edge along the top of the selected tab (or of
 * More, while Help is open). The focus ring is drawn inside the item, which
 * fills the bar's height: outside it, the ring would run off the bottom of
 * the screen.
 */
const ITEM_CLASSES =
  'flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 border-t-2 border-transparent pt-1.5 pb-1 ' +
  '-outline-offset-2 ' +
  // A thicker edge, with as much less padding beneath it, and bold text.
  'contrast-more:border-t-4 contrast-more:pt-1 contrast-more:aria-selected:font-bold contrast-more:data-active:font-bold ' +
  'text-xs font-medium text-stone-500 transition-colors cursor-pointer ' +
  'hover:text-stone-800 dark:text-stone-400 dark:hover:text-stone-100 ' +
  'aria-selected:border-teal-600 aria-selected:text-teal-700 ' +
  'dark:aria-selected:border-teal-500 dark:aria-selected:text-teal-300 ' +
  'data-active:border-teal-600 data-active:text-teal-700 ' +
  'dark:data-active:border-teal-500 dark:data-active:text-teal-300';

interface BottomTabBarProps {
  activeTab: Tab;
  onTabChange: (tab: Tab) => void;
  /** Opens the meeting's Share dialog, offered under More. Omitted until the meeting loads. */
  onShare?: () => void;
  /** Starts presentation mode, offered under More. Omitted until the meeting loads. */
  onPresent?: () => void;
}

export function BottomTabBar({ activeTab, onTabChange, onShare, onPresent }: BottomTabBarProps) {
  const barRef = useRef<HTMLElement>(null);
  const shownRef = useRef<HTMLDivElement>(null);
  usePublishedHeight(shownRef, '--tcq-tab-bar-height');
  const stowed = useStowOnScroll(activeTab, barRef);

  return (
    // The row the bar takes, which collapses (grid-template-rows: 0fr) while
    // the bar is stowed and doesn't hold keyboard focus. A tab that was tapped
    // holds focus too, but shouldn't keep the bar in sight: it would then slide
    // away at the next tap elsewhere, moving what had just been tapped. The
    // element inside it clips the bar, and is the part of it in view.
    <div
      data-stowed={stowed || undefined}
      className="shrink-0 grid grid-rows-[1fr] transition-[grid-template-rows] duration-200 ease-out
                 motion-reduce:transition-none data-stowed:not-has-focus-visible:grid-rows-[0fr]"
    >
      <div ref={shownRef} className="min-h-0 overflow-hidden">
        <nav
          ref={barRef}
          aria-label="Meeting sections"
          className="flex border-t border-stone-200 bg-white dark:border-stone-700 dark:bg-stone-900"
        >
          {/* Named as the top bar's tablist is: only one of the two renders. */}
          <div role="tablist" aria-label="Meeting views" className="flex flex-3">
            {TABS.map(([tab, Icon]) => (
              <a
                key={tab}
                role="tab"
                href={`#${tab}`}
                aria-selected={activeTab === tab}
                aria-controls={`panel-${tab}`}
                onClick={tabLinkClick(tab, onTabChange)}
                className={ITEM_CLASSES}
              >
                <Icon className="h-5 w-5" />
                {TAB_LABELS[tab]}
              </a>
            ))}
          </div>
          <MoreMenu
            helpOpen={activeTab === 'help'}
            onHelp={() => onTabChange('help')}
            onShare={onShare}
            onPresent={onPresent}
          />
        </nav>
      </div>
    </div>
  );
}

interface MoreMenuProps {
  /** Whether the Help tab is open, which marks More as the tabs mark theirs. */
  helpOpen: boolean;
  onHelp: () => void;
  onShare?: () => void;
  onPresent?: () => void;
}

/** More, and the menu it opens upwards. */
function MoreMenu({ helpOpen, onHelp, onShare, onPresent }: MoreMenuProps) {
  // There is no room below the bar, so the menu flips above it.
  const { open, close, buttonProps, menuProps } = useMenuButton('end');

  return (
    <>
      <button {...buttonProps} data-active={helpOpen || undefined} className={ITEM_CLASSES}>
        <EllipsisHorizontalIcon className="h-5 w-5" />
        More
      </button>
      {open && (
        <MenuPanel menuProps={menuProps} label="More" className="min-w-44">
          <AppMenuItems onHelp={onHelp} onShare={onShare} onPresent={onPresent} close={close} />
        </MenuPanel>
      )}
    </>
  );
}
