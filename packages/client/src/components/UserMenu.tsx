/**
 * User menu — shows either a Log Out link (real OAuth) or a clickable
 * username that opens a user-switcher input (dev mock auth mode).
 *
 * Used in the NavBar (meeting page) and in the HomePage and MeetingNotFound
 * headers. Only the meeting page passes `onShare` and `onPresent`, so only its
 * menu offers Share and Present. On a phone the meeting page passes `compact`:
 * the user shows as their avatar alone, and the ≡ menu's items move to the
 * bottom tab bar's More (see `AppMenuItems`). Wherever else the top bar is
 * short of room, the page passes `avatarOnly`, which hides just the name.
 */

import { useRef, useState } from 'react';
import { userDisplayName, userLabel } from '@tcq/shared';
import { useAuth } from '../contexts/AuthContext.js';
import { usePreferences } from '../contexts/PreferencesContext.js';
import { useKeyShortcutProps } from '../hooks/useKeyShortcutProps.js';
import { useMenuButton } from '../hooks/useMenuButton.js';
import { textField } from '../lib/inputStyles.js';
import { PRESENT_SHORTCUT_KEY } from '../lib/shortcutKeys.js';
import { KeyHint } from './KeyHint.js';
import { UserBadge } from './UserBadge.js';
import { UserCombobox, type SelectedUser } from './UserCombobox.js';
import { MenuItem, MenuPanel } from './Menu.js';
import { textButton } from '../lib/buttonStyles.js';

interface UserMenuProps {
  /** Opens the meeting's Share dialog. When omitted, the menu has no Share item. */
  onShare?: () => void;
  /** Starts presentation mode. When omitted, the menu has no Present item. */
  onPresent?: () => void;
  /**
   * Show the user by their avatar alone, with their name left to screen
   * readers, and leave out the ≡ menu, whose items the phone layout's bottom
   * tab bar holds under More.
   */
  compact?: boolean;
  /** Show the user by their avatar alone, with their name left to screen readers, as `compact` also does. */
  avatarOnly?: boolean;
}

export function UserMenu({ onShare, onPresent, compact = false, avatarOnly = compact }: UserMenuProps) {
  const { user, mockAuth, switchUser } = useAuth();

  if (mockAuth && user) {
    return (
      <DevUserSwitcher
        user={user}
        switchUser={switchUser}
        onShare={onShare}
        onPresent={onPresent}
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
      {!compact && <HamburgerMenu onShare={onShare} onPresent={onPresent} />}
    </span>
  );
}

// -- The app menu's items --

interface AppMenuItemsProps {
  /**
   * Opens the Help tab. Only the phone layout's More offers Help, as wider
   * screens have a Help tab of their own.
   */
  onHelp?: () => void;
  /** Opens the meeting's Share dialog. When omitted, there is no Share item. */
  onShare?: () => void;
  /** Starts presentation mode. When omitted, there is no Present item. */
  onPresent?: () => void;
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
 * and Present (inside a meeting), Preferences, Report an issue, and Log out.
 */
export function AppMenuItems({ onHelp, onShare, onPresent, close }: AppMenuItemsProps) {
  const { openPreferences } = usePreferences();
  const presentShortcutProps = useKeyShortcutProps(PRESENT_SHORTCUT_KEY);

  /** Closes the menu, then acts within the page. */
  const closeThen = (act: () => void) => () => {
    close();
    act();
  };

  return (
    <>
      {onHelp && <MenuItem onClick={closeThen(onHelp)}>Help</MenuItem>}
      {onShare && <MenuItem onClick={closeThen(onShare)}>Share</MenuItem>}
      {onPresent && (
        <MenuItem onClick={closeThen(onPresent)} {...presentShortcutProps}>
          <span className="flex-1">Present</span>
          <KeyHint shortcut={PRESENT_SHORTCUT_KEY} />
        </MenuItem>
      )}
      <MenuItem onClick={closeThen(openPreferences)}>Preferences</MenuItem>
      <MenuItem href="https://github.com/michaelficarra/michael-tcq" target="_blank" rel="noopener noreferrer">
        {/* `external-link` appends the NE arrow indicator (see index.css),
            which follows the label only within it, as the item is a flex box. */}
        <span className="external-link">Report an issue</span>
      </MenuItem>
      <MenuItem href="/auth/logout">Log out</MenuItem>
    </>
  );
}

// -- Hamburger dropdown --

/**
 * Renders a hamburger icon button that opens a small dropdown anchored
 * beneath it, holding Share and Present (on the meeting page), Preferences,
 * Report an issue, and Log out.
 */
function HamburgerMenu({ onShare, onPresent }: Pick<UserMenuProps, 'onShare' | 'onPresent'>) {
  // Dev (mock-auth) and production (real OAuth) get different icons: a playful
  // 🍔 emoji for local hacking, a conventional three-line SVG for real users.
  const { mockAuth } = useAuth();
  // The button is as tall as the nav, so the menu is placed beside the icon
  // in it instead, which keeps the two close.
  const iconRef = useRef<HTMLSpanElement | null>(null);
  const { open, close, buttonProps, menuProps } = useMenuButton('end', iconRef);

  return (
    <>
      <button
        {...buttonProps}
        aria-label="Open menu"
        // Its icon draws the focus ring: the nav clips what overflows it,
        // which would cut off the top and bottom of a ring around the button,
        // the full height of the nav.
        className="group self-stretch inline-flex items-center text-3xl leading-none cursor-pointer focus-visible:outline-none"
      >
        {mockAuth ? (
          <span
            ref={iconRef}
            aria-hidden="true"
            className={`inline-block rounded-control transition duration-300 ease-out group-focus-visible:focus-ring ${
              open ? 'saturate-100' : 'saturate-[.5] group-hover:saturate-100'
            }`}
          >
            🍔
          </span>
        ) : (
          <span
            ref={iconRef}
            aria-hidden="true"
            className={`inline-flex items-center rounded-control transition-colors duration-200 ease-out group-focus-visible:focus-ring ${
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
      {open && (
        <MenuPanel menuProps={menuProps} className="min-w-32">
          <AppMenuItems onShare={onShare} onPresent={onPresent} close={close} />
        </MenuPanel>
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
function DevUserSwitcher({ user, switchUser, onShare, onPresent, compact, avatarOnly }: DevUserSwitcherProps) {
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
        {!compact && <HamburgerMenu onShare={onShare} onPresent={onPresent} />}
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
        // As tall on phones too, where the bar has no room for a taller field.
        inputClassName={`${textField} w-32 px-3 py-1.5`}
      />
      <button type="button" onClick={() => setOpen(false)} className={textButton}>
        Cancel
      </button>
    </span>
  );
}
