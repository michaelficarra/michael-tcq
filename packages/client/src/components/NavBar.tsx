/**
 * Top navigation bar shown on the meeting page.
 *
 * Layout: the TCQ logo and the meeting title on the left, Agenda/Queue/
 * Log/Help tab toggles, then the connection status and the user menu (Log
 * out or dev user-switcher) on the right. On a phone (`compact`) the tabs
 * and the user menu's ≡ move to the bottom tab bar (`BottomTabBar`), leaving
 * the logo, the title, the status, and the user's avatar on one row.
 *
 * In a wider window the bar still holds the tabs, and can run short of room.
 * The title tells one meeting from another, so everything else gives way
 * first: the bar shortens its other parts one at a time, only as far as it
 * must to fit (see `SHORTENING_STEPS`), and only then truncates the title.
 */

import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext.js';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { usePreferences } from '../contexts/PreferencesContext.js';
import { ConnectionStatus } from './ConnectionStatus.js';
import { UserMenu } from './UserMenu.js';
import { Logo } from './Logo.js';
import { MeetingTitle } from './MeetingTitle.js';
import { TabLink } from './TabLink.js';
import { useSlidingTabUnderline } from '../hooks/useSlidingTabUnderline.js';
import { useStepsToFit } from '../hooks/useStepsToFit.js';
import { TABS, TAB_LABELS, type Tab } from '../lib/meetingTabs.js';
import { userBadgeContent } from '../lib/userNames.js';

/** A part of the bar that can take a short form. */
type NavPart = 'user-name' | 'status' | 'gaps';

/**
 * What the bar shortens to make room for the meeting's title, in order: what
 * is missed least goes first. Nobody needs to read their own name, which
 * their avatar stands for; the connection count still says that the meeting
 * is live; and the gaps, which are tightened last, keep the parts distinct.
 */
const SHORTENING_STEPS: readonly NavPart[] = ['user-name', 'status', 'gaps'];

interface NavBarProps {
  activeTab: Tab;
  onTabChange: (tab: Tab) => void;
  /** Opens the meeting's Share dialog, offered in the menu. Omitted until the meeting loads. */
  onShare?: () => void;
  /** Starts presentation mode, offered in the menu. Omitted until the meeting loads. */
  onPresent?: () => void;
  /** Lay the bar out for a phone, leaving the tabs and the ≡ menu to the bottom tab bar. */
  compact?: boolean;
}

/**
 * The tab toggles, with a teal underline that slides between them. A
 * component of its own so that the underline, which is measured as the
 * tablist mounts, is placed again when the window widens from a phone's and
 * the tablist returns.
 */
function NavTabs({
  activeTab,
  onTabChange,
  tight,
}: Pick<NavBarProps, 'activeTab' | 'onTabChange'> & {
  /** Draw the tabs closer together, for a bar short of room. */
  tight: boolean;
}) {
  const { tablistRef, registerTab, indicator } = useSlidingTabUnderline(activeTab);
  return (
    <div
      ref={tablistRef}
      className={`relative flex shrink-0 items-stretch ${tight ? 'gap-3' : 'gap-4'}`}
      role="tablist"
      aria-label="Meeting views"
    >
      {TABS.map((tab) => (
        <TabLink
          key={tab}
          tab={tab}
          label={TAB_LABELS[tab]}
          selected={activeTab === tab}
          onSelect={onTabChange}
          controls={`panel-${tab}`}
          onLabelRef={registerTab(tab)}
        />
      ))}
      {/* Decorative sliding underline tracking the active tab. */}
      {indicator}
    </div>
  );
}

export function NavBar({ activeTab, onTabChange, onShare, onPresent, compact = false }: NavBarProps) {
  const { meeting, connected, activeConnections } = useMeetingState();
  const { user } = useAuth();
  const { highContrast } = usePreferences();
  // What changes the width the bar needs: its layout, the title, the user's
  // badge, the weight of the tabs' labels (see TabLink), and the status. The
  // status's digits are all as wide as each other, so the count matters only
  // by its length, and people joining and leaving seldom have the bar measured
  // afresh.
  const [rowRef, steps] = useStepsToFit(
    compact ? 0 : SHORTENING_STEPS.length,
    [
      compact,
      meeting?.title,
      userBadgeContent(user),
      highContrast,
      connected,
      String(activeConnections || '').length,
    ].join('|'),
  );

  const isShort = (part: NavPart) => SHORTENING_STEPS.slice(0, steps).includes(part);
  const tight = isShort('gaps');
  /** Whether nothing is left to shorten, as on a phone from the start. The title must then truncate if it doesn't fit. */
  const titleYields = compact || steps === SHORTENING_STEPS.length;
  const gap = compact ? 'gap-3' : tight ? 'gap-3.5' : 'gap-6';

  return (
    <nav
      className="scrollbar-hide shrink-0 z-50 flex border-b border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 px-3 sm:px-6 overflow-x-auto shadow-md"
      aria-label="Main navigation"
    >
      {/* The row that is measured, apart from the nav, whose padding would count in the measurement. */}
      <div ref={rowRef} className={`group/row flex min-w-0 flex-1 items-stretch ${gap}`}>
        {/* The logo's icon, then the meeting title. The title is the one item
            that truncates when the nav runs out of room, and it can shrink to
            nothing, but the logo can't. This is a grid because the title's
            `minmax(0,auto)` column says exactly that. Were this box a flex
            row, it could either shrink past the logo, leaving the logo under
            the tabs, or not shrink below the title's full width at all, so
            the title would never truncate.

            Until the title yields, the box refuses to shrink, so that a bar
            too narrow for it overflows, which `useStepsToFit` looks for. The
            dev user-switcher's form is the exception: it is wider than the
            badge it replaces, and opens without the bar being measured
            afresh, so the title gives way to it at once. */}
        <div
          className={`grid grid-cols-[auto_minmax(0,auto)] items-center gap-2 sm:gap-3 ${
            titleYields ? '' : 'shrink-0 group-has-[[role=combobox]]/row:shrink'
          }`}
        >
          {/* As with the tabs, the logo draws the link's focus ring, which the
              nav would otherwise clip. */}
          <Link to="/" className="group flex items-center py-3 focus-visible:outline-none">
            <Logo hideText className="text-xl sm:text-2xl rounded group-focus-visible:focus-ring" />
          </Link>
          <MeetingTitle />
        </div>

        {!compact && <NavTabs activeTab={activeTab} onTabChange={onTabChange} tight={tight} />}

        {/* Spacer */}
        <div className="flex-1" />

        {/* A span, not a button: the e2e and screenshot `switchUser` helpers
            click this nav's last button with text, which must stay the user
            badge. */}
        <div className="shrink-0 flex items-center">
          <ConnectionStatus
            connected={connected}
            activeConnections={activeConnections}
            connecting={meeting === null}
            short={isShort('status')}
          />
        </div>

        {/* User menu: Log out in real OAuth, user-switcher in dev mode. */}
        <div className="shrink-0 flex items-stretch">
          <UserMenu
            onShare={onShare}
            onPresent={onPresent}
            compact={compact}
            avatarOnly={compact || isShort('user-name')}
          />
        </div>
      </div>
    </nav>
  );
}
