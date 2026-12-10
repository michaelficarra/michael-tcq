/**
 * Home page — shown when the user is not in a meeting.
 *
 * Tabs:
 * - "Home" — one row for joining a meeting or starting a new one, above the
 *   user's live and recent meetings.
 * - "Admin" — active-meetings list and server diagnostics. Only rendered for admin users.
 * - "Help" — usage guide (shared HelpPanel component).
 */

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { MAX_MEETING_TITLE_LENGTH } from '@tcq/shared';
import { useAuth } from '../contexts/AuthContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { AdminPanel } from '../components/AdminPanel.js';
import { DiagnosticsPanel } from '../components/DiagnosticsPanel.js';
import { PremiumUsersPanel } from '../components/PremiumUsersPanel.js';
import { HelpPanel } from '../components/HelpPanel.js';
import { KeyboardShortcuts } from '../components/KeyboardShortcuts.js';
import { LinkIcon, PlusIcon } from '../components/icons.js';
import { Logo } from '../components/Logo.js';
import { MyMeetingsPanel } from '../components/MyMeetingsPanel.js';
import { UserMenu } from '../components/UserMenu.js';
import { type Shortcut } from '../hooks/useKeyboardShortcuts.js';
import { useMenuPlacement } from '../hooks/useMenuPlacement.js';
import { usePopover } from '../hooks/usePopover.js';
import { useSlidingTabUnderline } from '../hooks/useSlidingTabUnderline.js';
import { inputValidation } from '../lib/inputStyles.js';
import { meetingIdFromInput } from '../lib/meetingLink.js';

type HomeTab = 'home' | 'admin' | 'help';
const HOME_TABS: readonly HomeTab[] = ['home', 'admin', 'help'];

// Single source of truth for the nav labels and the shortcut descriptions, so
// the `?` dialogue can't drift from what the tabs actually say.
const HOME_TAB_LABELS: Record<HomeTab, string> = {
  home: 'Home',
  admin: 'Admin',
  help: 'Help',
};

/**
 * One tab in the home-page nav. Anchor-based so middle-click and modifier-
 * click hand off to the browser (open in new tab/window); plain left-click
 * is intercepted to drive the SPA tab state.
 */
function HomeTabLink({
  tab,
  visibleTab,
  setActiveTab,
  onSpanRef,
}: {
  tab: HomeTab;
  visibleTab: HomeTab;
  setActiveTab: (tab: HomeTab) => void;
  // Registers the inner <span> so the nav can measure it for the sliding underline.
  onSpanRef?: (el: HTMLElement | null) => void;
}) {
  const isActive = visibleTab === tab;
  const label = HOME_TAB_LABELS[tab];
  return (
    <a
      role="tab"
      href={`#${tab}`}
      aria-selected={isActive}
      className={`group flex items-center py-3 text-base font-medium cursor-pointer transition-colors ${
        isActive
          ? 'text-stone-900 dark:text-stone-100'
          : 'text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100'
      }`}
      onClick={(e) => {
        // Modifier-clicks fall through so the browser opens a new tab/window;
        // middle-click fires `auxclick`, not `click`, and is handled natively.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        setActiveTab(tab);
      }}
    >
      {/*
        The active tab's teal underline is drawn by the single sliding indicator in the nav
        (so it can animate between tabs), not by this border. All tabs keep a transparent
        border-b-2 to reserve the space and to host the faint hover hint on inactive tabs.
      */}
      <span
        ref={onSpanRef}
        className={`pb-1 border-b-2 transition-colors ${
          isActive
            ? 'border-transparent'
            : 'border-transparent group-hover:border-stone-300 dark:group-hover:border-stone-600'
        }`}
      >
        {label}
      </span>
    </a>
  );
}

export function HomePage() {
  const { isAdmin } = useAuth();
  // Initialise from the URL fragment so /#admin or /#help link directly into
  // a tab. Falls through to 'home' for missing/invalid hashes.
  const [activeTab, setActiveTab] = useState<HomeTab>(() => {
    const hash = window.location.hash.slice(1);
    return HOME_TABS.includes(hash as HomeTab) ? (hash as HomeTab) : 'home';
  });

  // The Admin tab is admin-gated. Derive the displayed tab so that if the user
  // loses admin access while parked on Admin (e.g. via the dev user-switcher),
  // they fall back to Home without us needing a state-sync effect (which would
  // trip `react-hooks/set-state-in-effect`).
  const visibleTab = activeTab === 'admin' && !isAdmin ? 'home' : activeTab;

  // Sliding teal underline that tracks the visible tab. The Admin tab is
  // conditionally rendered, so the hook's ResizeObserver repositions the
  // underline when it appears/disappears and shifts the other tabs.
  const { tablistRef, registerTab, indicator } = useSlidingTabUnderline(visibleTab);

  // Sync the *visible* tab to the URL fragment, but only when activeTab
  // actually changes — not on initial mount. Mounting at a hashless `/`
  // should leave it as `/` (the visible default tab is still 'home');
  // rewriting it on mount creates a brief `/` → `/#home` history flicker
  // that races Playwright's `waitForURL('/')` in Firefox. We compare the
  // current activeTab against a ref of the last value we synced from, so
  // StrictMode's double-invoke of effects in dev is also a no-op (the ref
  // and the current value match the second time round). An in-session
  // hashchange to #admin by a non-admin still flips activeTab and trips
  // the comparison, so the URL gets corrected back to #home.
  const prevActiveTabRef = useRef<HomeTab>(activeTab);
  useEffect(() => {
    if (prevActiveTabRef.current === activeTab) return;
    prevActiveTabRef.current = activeTab;
    window.history.replaceState(null, '', `#${visibleTab}`);
  }, [activeTab, visibleTab]);

  // Listen for hashchange events so browser back/forward updates the tab.
  useEffect(() => {
    function handleHashChange() {
      const hash = window.location.hash.slice(1);
      if (HOME_TABS.includes(hash as HomeTab)) {
        setActiveTab(hash as HomeTab);
      }
    }
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  // The tabs this user actually gets, in nav order. Both the nav and the
  // number-key shortcuts render from this one list, so the `?` dialogue can't
  // drift from the tabs on screen — adding or re-gating a tab updates both.
  // (Distinct from `visibleTab` above, which is the single *active* tab.)
  const availableTabs = useMemo(() => HOME_TABS.filter((tab) => tab !== 'admin' || isAdmin), [isAdmin]);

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
        action: () => setActiveTab(tab),
        category: 'Navigation',
      })),
    [availableTabs],
  );

  return (
    <div className="h-dvh flex flex-col bg-stone-50 dark:bg-stone-900 text-stone-900 dark:text-stone-100">
      <nav
        className="scrollbar-hide shrink-0 z-50 flex items-stretch gap-3 sm:gap-6 border-b border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 px-3 sm:px-6 overflow-x-auto shadow-md"
        aria-label="Main navigation"
      >
        {/* Branding */}
        <span className="shrink-0 flex items-center py-3">
          <Logo />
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
            <HomeTabLink
              key={tab}
              tab={tab}
              visibleTab={visibleTab}
              setActiveTab={setActiveTab}
              onSpanRef={registerTab(tab)}
            />
          ))}
          {/* Decorative sliding underline tracking the active tab. */}
          {indicator}
        </div>

        {/* Spacer */}
        <div className="flex-1" />

        {/* User menu */}
        <div className="shrink-0 flex items-stretch">
          <UserMenu />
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

// -- Admin tab (active meetings + diagnostics) --

function AdminTab() {
  return (
    <div className="p-6 max-w-3xl mx-auto">
      <AdminSection />
    </div>
  );
}

// -- Admin section (owns the shared refresh timer) --

/**
 * Wraps the two admin panels and drives both of their refreshes from a
 * single setInterval, so the meetings list and the diagnostics snapshot
 * fetch on exactly the same tick rather than on two independent timers
 * that happen to share a cadence.
 */
function AdminSection() {
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setRefreshTick((t) => t + 1);
    }, 10_000);
    return () => clearInterval(interval);
  }, []);

  return (
    <>
      <AdminPanel refreshTick={refreshTick} />
      <PremiumUsersPanel refreshTick={refreshTick} />
      <DiagnosticsPanel refreshTick={refreshTick} />
    </>
  );
}

// -- Join --

/** Joins the meeting named by a pasted meeting link or a typed meeting ID. */
function JoinMeetingForm() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [input, setInput] = useState('');

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();

    const meetingId = meetingIdFromInput(input);
    if (!meetingId) return;

    // Check the meeting exists before navigating
    const res = await fetch(`/api/meetings/${encodeURIComponent(meetingId)}`);
    if (!res.ok) {
      showToast({ message: 'Meeting not found' });
      return;
    }

    navigate(`/meeting/${encodeURIComponent(meetingId)}`);
  }

  // In the form's flex row, Join stretches to the field's height.
  return (
    <form onSubmit={handleSubmit} className="flex gap-2 sm:flex-1">
      {/* The placeholder and the link icon say what the field takes, so its
          label is for screen readers only. */}
      <label htmlFor="meeting-id" className="sr-only">
        Meeting link or ID
      </label>
      <div className="relative flex-1">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-stone-400 dark:text-stone-500"
        >
          <LinkIcon className="h-4 w-4" />
        </span>
        <input
          id="meeting-id"
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Paste a meeting link or ID"
          required
          // Firefox would otherwise offer past entries in a dropdown that
          // covers the buttons beside it, swallowing a click meant for them.
          autoComplete="off"
          className={`w-full border border-stone-300 dark:border-stone-600 rounded pl-9 pr-3 py-2 text-sm
                     bg-white dark:bg-stone-700 text-stone-900 dark:text-stone-100
                     focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 ${inputValidation}`}
        />
      </div>

      <button
        type="submit"
        className="bg-teal-700 text-white px-4 py-2 rounded text-sm font-medium
                   hover:bg-teal-800 transition-colors cursor-pointer
                   focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2
                   dark:focus-visible:ring-offset-stone-900"
      >
        Join
      </button>
    </form>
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
                   dark:border-teal-400 dark:bg-stone-800 dark:text-teal-300 dark:hover:bg-stone-700 dark:aria-expanded:bg-stone-700
                   focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2
                   dark:focus-visible:ring-offset-stone-900"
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
              className="w-full border border-stone-300 dark:border-stone-600 rounded px-3 py-2 text-sm
                         bg-white dark:bg-stone-700 text-stone-900 dark:text-stone-100
                         focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500"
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
                           dark:border-stone-600 dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700
                           focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2
                           dark:focus-visible:ring-offset-stone-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={loading || !user}
                className="rounded bg-teal-700 px-4 py-1.5 text-sm font-medium text-white transition-colors
                           enabled:cursor-pointer enabled:hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50
                           focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2
                           dark:focus-visible:ring-offset-stone-800"
              >
                {loading ? 'Creating…' : 'Start meeting'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
