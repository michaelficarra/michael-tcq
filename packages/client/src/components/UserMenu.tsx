/**
 * User menu — shows either a Log Out link (real OAuth) or a clickable
 * username that opens a user-switcher input (dev mock auth mode).
 *
 * Used in the NavBar (meeting page) and in the HomePage and MeetingNotFound
 * headers. Only the meeting page passes `onShare`, so only its menu offers
 * Share. On a phone the meeting page passes `compact`: the user shows as their
 * avatar alone, and the ≡ menu's items move to the bottom tab bar's More (see
 * `AppMenuItems`). In a wider window that is still short of room it passes
 * `avatarOnly`, which hides just the name.
 */

import { useRef, useState } from 'react';
import { userDisplayName, userLabel } from '@tcq/shared';
import { useAuth } from '../contexts/AuthContext.js';
import { usePreferences } from '../contexts/PreferencesContext.js';
import { usePopover } from '../hooks/usePopover.js';
import { UserBadge } from './UserBadge.js';
import { UserCombobox, type SelectedUser } from './UserCombobox.js';

interface UserMenuProps {
  /** Opens the meeting's Share dialog. When omitted, the menu has no Share item. */
  onShare?: () => void;
  /**
   * Show the user by their avatar alone, with their name left to screen
   * readers, and leave out the ≡ menu, whose items the phone layout's bottom
   * tab bar holds under More.
   */
  compact?: boolean;
  /** Show the user by their avatar alone, with their name left to screen readers, as `compact` also does. */
  avatarOnly?: boolean;
}

export function UserMenu({ onShare, compact = false, avatarOnly = compact }: UserMenuProps) {
  const { user, mockAuth, switchUser } = useAuth();

  if (mockAuth && user) {
    return (
      <DevUserSwitcher
        user={user}
        switchUser={switchUser}
        onShare={onShare}
        compact={compact}
        avatarOnly={avatarOnly}
      />
    );
  }

  return (
    <span className="inline-flex items-center gap-3">
      {user && (
        // The avatar's hover text, which says who is signed in while their
        // name is hidden. The name, while shown, has hover text of its own.
        <span
          title={`${userDisplayName(user)} (${userLabel(user)})`}
          className="text-sm text-stone-500 dark:text-stone-400"
        >
          <UserBadge user={user} size={20} nameClassName={avatarOnly ? 'sr-only' : ''} />
        </span>
      )}
      {!compact && <HamburgerMenu onShare={onShare} />}
    </span>
  );
}

// -- The app menu's items --

/** The chrome of an item in the ≡ menu and in More. */
const MENU_ITEM_CLASSES =
  'block w-full text-left px-3 py-1.5 text-sm text-stone-700 dark:text-stone-200 ' +
  'hover:bg-stone-100 dark:hover:bg-stone-700 transition-colors cursor-pointer';

interface AppMenuItemsProps {
  /**
   * Opens the Help tab. Only the phone layout's More offers Help, as wider
   * screens have a Help tab of their own.
   */
  onHelp?: () => void;
  /** Opens the meeting's Share dialog. When omitted, there is no Share item. */
  onShare?: () => void;
  /**
   * Closes the menu the items are in and focuses its button. Each item that
   * acts within the page calls it first: the item is removed with the menu,
   * and a modal returns focus, on closing, to whatever had it when it opened.
   */
  close: () => void;
}

/**
 * The items of the app's menu, in the ≡ menu at the end of the top bar and,
 * on a phone, under More in the bottom tab bar: Help (in More only), Share
 * (inside a meeting), Preferences, Report an issue, and Log out.
 */
export function AppMenuItems({ onHelp, onShare, close }: AppMenuItemsProps) {
  const { openPreferences } = usePreferences();

  /** An item that closes the menu, then acts within the page. */
  function actionItem(label: string, act: () => void) {
    return (
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          close();
          act();
        }}
        className={MENU_ITEM_CLASSES}
      >
        {label}
      </button>
    );
  }

  return (
    <>
      {onHelp && actionItem('Help', onHelp)}
      {onShare && actionItem('Share', onShare)}
      {actionItem('Preferences', openPreferences)}
      <a
        href="https://github.com/michaelficarra/michael-tcq"
        target="_blank"
        rel="noopener noreferrer"
        role="menuitem"
        // `external-link` appends the NE arrow indicator — see index.css.
        className={`external-link ${MENU_ITEM_CLASSES}`}
      >
        Report an issue
      </a>
      <a href="/auth/logout" role="menuitem" className={MENU_ITEM_CLASSES}>
        Log out
      </a>
    </>
  );
}

// -- Hamburger dropdown --

/**
 * Renders a hamburger icon button that opens a small dropdown anchored
 * beneath it, holding Share (on the meeting page), Preferences, Report an
 * issue, and Log out. The dropdown is a native `popover="auto"`, so
 * outside-click and Esc dismissal come from the platform; we measure its
 * `top`/`right` in JS since CSS anchor positioning isn't yet in
 * Firefox/Safari.
 */
function HamburgerMenu({ onShare }: Pick<UserMenuProps, 'onShare'>) {
  // Dev (mock-auth) and production (real OAuth) get different icons: a playful
  // 🍔 emoji for local hacking, a conventional three-line SVG for real users.
  const { mockAuth } = useAuth();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  // Inner icon ref — the button stretches to the full nav height so we anchor
  // the dropdown to the emoji's bottom rather than the button's to keep the
  // dropdown close to the visible icon.
  const iconRef = useRef<HTMLSpanElement | null>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const { popoverRef, triggerProps, consumeTriggerClick } = usePopover(open, () => setOpen(false));

  function closeMenu() {
    buttonRef.current?.focus();
    setOpen(false);
  }

  function toggleMenu() {
    // If this click is the tail of the gesture that just light-dismissed the
    // open menu, leave it closed rather than reopen it.
    if (consumeTriggerClick()) {
      setOpen(false);
      return;
    }
    if (open) {
      setOpen(false);
      return;
    }
    const iconRect = iconRef.current?.getBoundingClientRect();
    const buttonRect = buttonRef.current?.getBoundingClientRect();
    if (!iconRect || !buttonRect) return;
    setPos({ top: iconRect.bottom + 8, right: window.innerWidth - buttonRect.right });
    setOpen(true);
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggleMenu}
        {...triggerProps}
        aria-label="Open menu"
        aria-haspopup="menu"
        aria-expanded={open}
        // Its icon draws the focus ring: the nav clips what overflows it,
        // which would cut off the top and bottom of a ring around the button,
        // the full height of the nav.
        className="group self-stretch inline-flex items-center text-3xl leading-none cursor-pointer focus-visible:outline-none"
      >
        {mockAuth ? (
          <span
            ref={iconRef}
            aria-hidden="true"
            className={`inline-block rounded transition duration-300 ease-out group-focus-visible:focus-ring ${
              open ? 'saturate-100' : 'saturate-[.5] group-hover:saturate-100'
            }`}
          >
            🍔
          </span>
        ) : (
          <span
            ref={iconRef}
            aria-hidden="true"
            className={`inline-flex items-center rounded transition-colors duration-200 ease-out group-focus-visible:focus-ring ${
              open
                ? 'text-teal-500 dark:text-teal-400'
                : 'text-stone-500 dark:text-stone-400 group-hover:text-stone-900 dark:group-hover:text-stone-100'
            }`}
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              className="h-7 w-7"
            >
              <line x1="4" y1="7" x2="20" y2="7" />
              <line x1="4" y1="12" x2="20" y2="12" />
              <line x1="4" y1="17" x2="20" y2="17" />
            </svg>
          </span>
        )}
      </button>
      {open && pos && (
        // Native popover: top-layer (escapes the navbar's `overflow-x-auto`
        // clipping and `z-index` cap with no portal) plus platform light
        // dismiss / Esc. Rendered inline so natural tab order flows from the
        // button into the items — no manual Tab routing needed.
        <div
          ref={popoverRef}
          popover="auto"
          role="menu"
          className="tcq-popover fixed min-w-32 rounded border border-stone-200 dark:border-stone-700
                     bg-white dark:bg-stone-800 shadow-lg py-1"
          style={{ top: pos.top, right: pos.right }}
        >
          <AppMenuItems onShare={onShare} close={closeMenu} />
        </div>
      )}
    </>
  );
}

// -- Dev user-switcher --

interface DevUserSwitcherProps extends UserMenuProps {
  user: import('@tcq/shared').User;
  switchUser: (username: string) => Promise<void>;
}

/**
 * In dev mode, shows the current user's avatar and name as a clickable
 * button. Clicking it reveals an input to switch to a different mock user.
 */
function DevUserSwitcher({ user, switchUser, onShare, compact, avatarOnly }: DevUserSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);

  async function handleCommit(sel: SelectedUser) {
    // The dev switcher routes through the mock-auth handle lookup, so
    // reduce the selection to a handle: a picked account uses its handle
    // (falling back to accountId), free text uses the typed handle.
    const username = 'user' in sel ? (sel.user.handle ?? sel.user.accountId) : sel.handle;
    if (!username || switching) return;
    setSwitching(true);
    await switchUser(username);
    setSwitching(false);
    setOpen(false);
  }

  if (!open) {
    return (
      <span className="inline-flex items-center gap-3">
        <button
          onClick={() => setOpen(true)}
          className="self-stretch inline-flex items-center text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100 transition-colors cursor-pointer"
          title="Click to switch user (dev mode)"
        >
          <UserBadge user={user} size={20} nameClassName={avatarOnly ? 'sr-only' : ''} />
        </button>
        {!compact && <HamburgerMenu onShare={onShare} />}
      </span>
    );
  }

  return (
    <span className="flex items-center gap-2">
      <UserCombobox
        mode="single"
        autoFocus
        disabled={switching}
        initialValue={user.handle ?? user.accountId}
        placeholder="username"
        ariaLabel="Switch to GitHub username"
        onCommit={handleCommit}
        onCancel={() => setOpen(false)}
        inputClassName="border border-field rounded px-2 py-0.5 text-sm w-32
                        dark:bg-stone-700 dark:text-stone-100"
      />
      <button
        type="button"
        onClick={() => setOpen(false)}
        className="text-sm text-stone-600 dark:text-stone-300 hover:text-stone-600 dark:hover:text-stone-300 transition-colors cursor-pointer"
      >
        Cancel
      </button>
    </span>
  );
}
