/**
 * Home page — shown when the user is not in a meeting.
 *
 * Tabs:
 * - "Home" — one row for joining a meeting or starting a new one, above the
 *   user's live and recent meetings.
 * - "Admin" — active-meetings list and server diagnostics. Only rendered for admin users.
 * - "Help" — usage guide (shared HelpPanel component).
 *
 * A phone can be too narrow for the whole of the top bar. As on the meeting
 * page (see `NavBar`), the bar shortens its parts one at a time, only as far
 * as it must to fit (see `SHORTENING_STEPS`). The tabs always stay whole.
 */

import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { MAX_MEETING_TITLE_LENGTH } from '@tcq/shared';
import { useAuth } from '../contexts/AuthContext.js';
import { usePreferences } from '../contexts/PreferencesContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { ActionButton } from '../components/ActionButton.js';
import { AdminPanel } from '../components/AdminPanel.js';
import { DiagnosticsPanel } from '../components/DiagnosticsPanel.js';
import { PremiumUsersPanel } from '../components/PremiumUsersPanel.js';
import { HelpPanel } from '../components/HelpPanel.js';
import { KeyboardShortcuts } from '../components/KeyboardShortcuts.js';
import { JoinMeetingForm } from '../components/JoinMeetingForm.js';
import { PlusIcon } from '../components/icons.js';
import { TabLink } from '../components/TabLink.js';
import { Logo } from '../components/Logo.js';
import { MyMeetingsPanel } from '../components/MyMeetingsPanel.js';
import { UserMenu } from '../components/UserMenu.js';
import { type Shortcut } from '../hooks/useKeyboardShortcuts.js';
import { useMenuPlacement } from '../hooks/useMenuPlacement.js';
import { usePopover } from '../hooks/usePopover.js';
import { useFragmentTab } from '../hooks/useFragmentTab.js';
import { useSlidingTabUnderline } from '../hooks/useSlidingTabUnderline.js';
import { useStepsToFit } from '../hooks/useStepsToFit.js';
import { textField } from '../lib/inputStyles.js';
import { primaryButton } from '../lib/buttonStyles.js';
import { userBadgeContent } from '../lib/userNames.js';

type HomeTab = 'home' | 'admin' | 'help';
const HOME_TABS: readonly HomeTab[] = ['home', 'admin', 'help'];

// Single source of truth for the nav labels and the shortcut descriptions, so
// the `?` dialogue can't drift from what the tabs actually say.
const HOME_TAB_LABELS: Record<HomeTab, string> = {
  home: 'Home',
  admin: 'Admin',
  help: 'Help',
};

/** A part of the top bar that can take a short form. */
type TopBarPart = 'user-name' | 'wordmark';

/**
 * What the top bar shortens for its contents to fit, in order: what is missed
 * least goes first. The user's avatar stands for their name, and the logo's
 * icon for the word beside it.
 */
const SHORTENING_STEPS: readonly TopBarPart[] = ['user-name', 'wordmark'];

export function HomePage() {
  const { user, isAdmin } = useAuth();
  // The tabs this user actually gets, in nav order. Both the nav and the
  // number-key shortcuts render from this one list, so the `?` dialogue can't
  // drift from the tabs on screen — adding or re-gating a tab updates both.
  // (Distinct from `visibleTab` below, which is the single *active* tab.)
  const availableTabs = useMemo(() => HOME_TABS.filter((tab) => tab !== 'admin' || isAdmin), [isAdmin]);

  // Opens at the tab the URL's fragment names, so /#admin or /#help link
  // directly into a tab, as does /#help/now, which names a section of the
  // guide. A fragment that names no tab is ignored, and a non-admin sees Home
  // in place of Admin. Choosing a tab replaces the fragment, rather than
  // adding to the history.
  const [visibleTab, selectTab] = useFragmentTab({
    tabs: HOME_TABS,
    available: availableTabs,
    fallback: 'home',
    history: 'replace',
    onUnknown: 'ignore',
  });

  // Sliding teal underline that tracks the visible tab. The Admin tab is
  // conditionally rendered, so the hook's ResizeObserver repositions the
  // underline when it appears/disappears and shifts the other tabs.
  const { tablistRef, registerTab, indicator } = useSlidingTabUnderline(visibleTab);

  // What changes the width the top bar needs: its tabs, the weight of their
  // labels (see TabLink), and the user's badge.
  const { highContrast } = usePreferences();
  const [rowRef, steps] = useStepsToFit(
    SHORTENING_STEPS.length,
    [availableTabs.join(), highContrast, userBadgeContent(user)].join('|'),
  );
  const isShort = (part: TopBarPart) => SHORTENING_STEPS.slice(0, steps).includes(part);

  // Number keys select tabs by position in the nav rather than by identity, so
  // they always match what the user sees left-to-right. Since the Admin tab is
  // admin-gated, the mapping differs by role: an admin gets 1/2/3 =
  // Home/Admin/Help, everyone else gets 1/2 = Home/Help and no `3` binding at
  // all — rather than a `3` that is advertised but does nothing.
  const shortcuts = useMemo<Shortcut[]>(
    () =>
      availableTabs.map((tab, index) => ({
        key: String(index + 1),
        description: `${HOME_TAB_LABELS[tab]} tab`,
        action: () => selectTab(tab),
        category: 'Navigation',
      })),
    [availableTabs, selectTab],
  );

  return (
    <div className="h-dvh flex flex-col bg-stone-50 dark:bg-stone-900 text-stone-900 dark:text-stone-100">
      {/* The bar has to fit: one that can scroll sideways does so as its ≡
          takes focus, which closes the menu that ≡ has just opened. Scrolling
          is the last resort, for what is left once every part is shortened,
          as with much enlarged text or the dev user-switcher's form. */}
      <nav
        className="scrollbar-hide shrink-0 z-50 flex border-b border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 px-3 sm:px-6 overflow-x-auto shadow-md"
        aria-label="Main navigation"
      >
        {/* The row that is measured, apart from the nav, whose padding would
            count in the measurement. Nothing in it shrinks, so that a bar too
            narrow for it overflows, which `useStepsToFit` looks for. */}
        <div ref={rowRef} className="flex min-w-0 flex-1 items-stretch gap-3 sm:gap-6">
          {/* Branding */}
          <span className="shrink-0 flex items-center py-3">
            <Logo hideText={isShort('wordmark')} />
          </span>

          {/* Tab toggles. Rendered as <a> so middle/modifier-click open in a new
              tab; left-click is intercepted to drive the SPA tab state. The active
              tab has a teal underline that slides between tabs. */}
          <div
            ref={tablistRef}
            className="relative flex shrink-0 items-stretch gap-4"
            role="tablist"
            aria-label="Home views"
          >
            {availableTabs.map((tab) => (
              <TabLink
                key={tab}
                tab={tab}
                label={HOME_TAB_LABELS[tab]}
                selected={visibleTab === tab}
                onSelect={selectTab}
                onLabelRef={registerTab(tab)}
              />
            ))}
            {/* Decorative sliding underline tracking the active tab. */}
            {indicator}
          </div>

          {/* Spacer */}
          <div className="flex-1" />

          {/* User menu */}
          <div className="shrink-0 flex items-stretch">
            <UserMenu avatarOnly={isShort('user-name')} />
          </div>
        </div>
      </nav>

      <main className="flex-1 overflow-y-auto min-h-0">
        {visibleTab === 'home' && <HomeTabContent />}
        {visibleTab === 'admin' && <AdminTab />}
        {visibleTab === 'help' && <HelpPanel showChairHelp={true} />}
      </main>

      {/* Registers the tab shortcuts plus the app-wide General group (`?` and
          `,`), and renders the help dialogue. */}
      <KeyboardShortcuts pageShortcuts={shortcuts} />
    </div>
  );
}

// -- Home tab --

/**
 * One row for joining a meeting or starting a new one, above the user's
 * meetings, which are what most visits come for. On narrow screens the row
 * wraps, putting New meeting at full width beneath the join field.
 */
function HomeTabContent() {
  return (
    <div className="p-6 max-w-3xl mx-auto">
      <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
        <JoinMeetingForm />
        <span className="hidden sm:inline text-sm text-stone-500 dark:text-stone-400">or</span>
        <NewMeetingButton />
      </div>
      <MyMeetingsPanel />
    </div>
  );
}

// -- Admin tab (active meetings, premium users, and diagnostics) --

function AdminTab() {
  return (
    <div className="p-6 max-w-3xl mx-auto">
      <AdminPanel />
      <PremiumUsersPanel />
      <DiagnosticsPanel />
    </div>
  );
}

// -- New meeting --

/**
 * Starts a meeting with the current user as its only chair. The button opens
 * a small popover asking for the meeting's optional title, so only someone
 * starting a meeting is asked for one.
 *
 * The popover is a non-modal dialog on `usePopover`, which closes it when the
 * user clicks elsewhere. It takes focus on opening, and Esc or Cancel closes
 * it and returns focus to the button. It follows the button as the page
 * scrolls rather than closing, since on a phone, focusing its field opens
 * the keyboard, which can scroll or resize the window.
 */
function NewMeetingButton() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [title, setTitle] = useState('');
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const titleRef = useRef<HTMLInputElement | null>(null);
  const popoverId = useId();
  const headingId = useId();
  const titleId = useId();
  const noteId = useId();

  const { popoverRef, popoverElementRef, triggerProps, consumeTriggerClick } = usePopover(open, () => setOpen(false));
  useMenuPlacement(open, popoverElementRef, buttonRef, 'end', { follow: true });

  // Focus the title field on opening. A hidden popover's field can't take
  // focus, so this must follow `useMenuPlacement`, whose layout effect shows
  // the popover.
  useLayoutEffect(() => {
    if (open) titleRef.current?.focus({ preventScroll: true });
  }, [open]);

  function toggle() {
    // If this click is the tail of the gesture that just light-dismissed the
    // open popover, leave it closed rather than reopen it.
    if (consumeTriggerClick()) {
      setOpen(false);
      return;
    }
    // Each opening starts a fresh title.
    if (!open) setTitle('');
    setOpen(!open);
  }

  /** Closes the popover, returning focus to the button, which Safari's clicks don't focus. */
  function close() {
    buttonRef.current?.focus();
    setOpen(false);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    // Handled here rather than left to the popover's own Esc handling, which
    // doesn't return focus to the button in Safari.
    if (e.key !== 'Escape') return;
    e.preventDefault();
    close();
  }

  /** Create a new meeting with the current user as the only chair. */
  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!user || loading) return;
    setLoading(true);

    // A blank title is left out, and the server titles the meeting with its ID.
    const trimmedTitle = title.trim();
    try {
      const res = await fetch('/api/meetings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chairs: [{ provider: user.provider, accountId: user.accountId }],
          ...(trimmedTitle ? { title: trimmedTitle } : {}),
        }),
      });

      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Failed to create meeting' }));
        showToast({ message: body.error ?? 'Failed to create meeting' });
        return;
      }

      const meeting = await res.json();
      // Land on the Agenda tab so the chair can immediately add items and
      // co-chairs — the Queue is empty and uninteresting for a fresh meeting.
      navigate(`/meeting/${meeting.id}#agenda`);
    } catch {
      showToast({ message: 'Failed to create meeting' });
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggle}
        {...triggerProps}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        className="inline-flex items-center justify-center gap-1.5 rounded border px-4 py-2 text-sm font-medium
                   transition-colors cursor-pointer border-teal-700 bg-white text-teal-700
                   hover:bg-teal-50 aria-expanded:bg-teal-50
                   dark:border-teal-400 dark:bg-stone-800 dark:text-teal-300 dark:hover:bg-stone-700 dark:aria-expanded:bg-stone-700"
      >
        <PlusIcon className="h-4 w-4" />
        New meeting
      </button>
      {open && (
        // Rendered right after its button, so Tab moves from the button into the form. On
        // the narrowest phones its width is capped to keep `menuPosition`'s 8px margin on
        // each side.
        <div
          ref={popoverRef}
          id={popoverId}
          popover="auto"
          role="dialog"
          aria-labelledby={headingId}
          onKeyDown={handleKeyDown}
          className="tcq-popover fixed w-80 max-w-[calc(100vw_-_16px)] rounded-lg border border-stone-200 dark:border-stone-700
                     bg-white dark:bg-stone-800 p-4 shadow-lg text-stone-900 dark:text-stone-100"
        >
          <form onSubmit={handleCreate}>
            <h2 id={headingId} className="mb-3 text-base font-semibold text-stone-800 dark:text-stone-200">
              New meeting
            </h2>
            <label htmlFor={titleId} className="mb-1 block text-sm font-medium text-stone-700 dark:text-stone-300">
              Title <span className="font-normal text-stone-500 dark:text-stone-400">(optional)</span>
            </label>
            <input
              id={titleId}
              ref={titleRef}
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={MAX_MEETING_TITLE_LENGTH}
              // Firefox would otherwise offer past titles in a dropdown that
              // covers the buttons below, swallowing a click meant for them.
              autoComplete="off"
              placeholder="e.g. TC39 112th plenary"
              aria-describedby={noteId}
              className={`${textField} w-full bg-white px-3 py-2 text-stone-900`}
            />
            <p id={noteId} className="mt-2 text-sm text-balance text-stone-500 dark:text-stone-400">
              You'll be its first chair, and can rename it later.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={close}
                className="rounded border px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer
                           border-stone-300 bg-white text-stone-700 hover:bg-stone-100
                           dark:border-stone-600 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700"
              >
                Cancel
              </button>
              <ActionButton
                type="submit"
                unavailable={loading ? 'Your meeting is being created' : undefined}
                className={`${primaryButton} px-4 py-1.5`}
              >
                {loading ? 'Creating…' : 'Start meeting'}
              </ActionButton>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
