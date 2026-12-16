import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { NavBar } from './NavBar.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { makeMeeting } from '../test/makeMeeting.js';

// jsdom has no layout, so every row fits in it. Tests of a nav that doesn't
// say here how many steps it takes to fit; the measuring is covered in
// useStepsToFit.test.tsx, and in a real browser in
// e2e/meetings-and-navigation.spec.ts.
const fit = vi.hoisted(() => ({ steps: 0 }));
vi.mock('../hooks/useStepsToFit.js', () => ({
  useStepsToFit: (maxSteps: number) => [() => {}, Math.min(fit.steps, maxSteps)],
}));

// Mock useAuth so NavBar can render UserMenu without a real AuthProvider
const mockUseAuth = vi.fn();
vi.mock('../contexts/AuthContext.js', () => ({
  useAuth: () => mockUseAuth(),
}));

/** Render NavBar with the providers it depends on transitively (UserMenu reads from PreferencesContext). */
function renderNav(ui: ReactElement) {
  return render(
    <PreferencesProvider>
      <MemoryRouter>{ui}</MemoryRouter>
    </PreferencesProvider>,
  );
}

beforeEach(() => {
  // Default: real OAuth mode (shows Sign out link)
  mockUseAuth.mockReturnValue({
    user: {
      provider: 'github',
      accountId: 'alice',
      handle: 'alice',
      name: 'Alice',
      organisation: '',
      avatarUrl: 'https://github.com/alice.png?size=80',
    },
    mockAuth: false,
    switchUser: async () => {},
  });
});

describe('NavBar', () => {
  it('renders TCQ branding', () => {
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} />);
    expect(screen.getByText('TCQ')).toBeInTheDocument();
  });

  it('renders Agenda, Queue, and Help tab buttons', () => {
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} />);
    expect(screen.getByRole('tab', { name: 'Agenda' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Queue' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Help' })).toBeInTheDocument();
  });

  it('marks the active tab as selected', () => {
    renderNav(<NavBar activeTab="agenda" onTabChange={() => {}} />);
    expect(screen.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'false');
  });

  it('calls onTabChange when a tab is clicked', () => {
    const onTabChange = vi.fn();
    renderNav(<NavBar activeTab="queue" onTabChange={onTabChange} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Agenda' }));
    expect(onTabChange).toHaveBeenCalledWith('agenda');
  });

  it('exposes a Sign out link via the hamburger menu in OAuth mode', () => {
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} />);
    // The Sign out link lives behind a hamburger dropdown; open it first.
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    const signOut = screen.getByRole('menuitem', { name: 'Sign out' });
    expect(signOut).toHaveAttribute('href', '/auth/logout');
  });

  it('renders the username button and hamburger menu in mock auth mode', () => {
    mockUseAuth.mockReturnValue({
      user: {
        provider: 'github',
        accountId: 'testuser',
        handle: 'testuser',
        name: 'Test User',
        organisation: '',
        avatarUrl: 'https://github.com/testuser.png?size=80',
      },
      mockAuth: true,
      switchUser: async () => {},
    });

    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} />);
    // UserBadge displays user.name, not ghUsername
    expect(screen.getByText('Test User')).toBeInTheDocument();
    // The hamburger is rendered alongside the user-switcher button; Sign out appears once it's clicked.
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toHaveAttribute('href', '/auth/logout');
  });

  it('has an accessible navigation landmark', () => {
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} />);
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
  });

  it('links the TCQ logo to the home page', () => {
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} />);
    const logo = screen.getByText('TCQ');
    expect(logo.closest('a')).toHaveAttribute('href', '/');
  });

  it('shows the meeting title beside the logo, which keeps its accessible name', () => {
    renderNav(
      <TestMeetingProvider meeting={makeMeeting({ title: 'TC39 plenary' })}>
        <NavBar activeTab="queue" onTabChange={() => {}} />
      </TestMeetingProvider>,
    );
    expect(screen.getByText('TC39 plenary')).toBeInTheDocument();
    // The logo shows only its icon, but the wordmark still names the link.
    expect(screen.getByRole('link', { name: 'TCQ' })).toHaveAttribute('href', '/');
  });

  it('shows the logo without its wordmark, before and after the meeting loads', () => {
    const { unmount } = renderNav(<NavBar activeTab="queue" onTabChange={() => {}} />);
    expect(screen.getByText('TCQ')).toHaveClass('sr-only');
    unmount();

    renderNav(
      <TestMeetingProvider meeting={makeMeeting()}>
        <NavBar activeTab="queue" onTabChange={() => {}} />
      </TestMeetingProvider>,
    );
    expect(screen.getByText('TCQ')).toHaveClass('sr-only');
  });

  it('shows the connection status in words', () => {
    renderNav(
      <TestMeetingProvider meeting={makeMeeting()} connected={false}>
        <NavBar activeTab="queue" onTabChange={() => {}} />
      </TestMeetingProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Disconnected');
  });

  it('says "Connecting…" while the meeting is still loading', () => {
    renderNav(
      <TestMeetingProvider meeting={null} connected={false}>
        <NavBar activeTab="queue" onTabChange={() => {}} />
      </TestMeetingProvider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Connecting…');
  });

  it("names the user in their avatar's tooltip, for when their name is hidden", () => {
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} />);
    expect(screen.getByTitle('Alice (@alice · github)')).toContainElement(screen.getByText('Alice'));
  });

  it('offers Share in the menu when the page provides it', () => {
    const onShare = vi.fn();
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} onShare={onShare} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share' }));
    expect(onShare).toHaveBeenCalledTimes(1);
  });

  it('offers no Share when the page provides none', () => {
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(screen.queryByRole('menuitem', { name: 'Share' })).not.toBeInTheDocument();
  });

  it('has an accessible tablist', () => {
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} />);
    expect(screen.getByRole('tablist', { name: 'Meeting views' })).toBeInTheDocument();
  });

  it('renders the sliding underline as a decorative, aria-hidden element', () => {
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} />);
    // The underline is purely visual; aria-selected on the tabs is the real cue, so the
    // indicator must be hidden from assistive tech.
    const tablist = screen.getByRole('tablist', { name: 'Meeting views' });
    const indicator = tablist.querySelector('[aria-hidden="true"]');
    expect(indicator).toBeInTheDocument();
  });
});

describe('NavBar, shortened to fit', () => {
  afterEach(() => {
    fit.steps = 0;
  });

  /** Which of its short forms the nav has taken after `steps` steps, and whether the title may then be cut short. */
  function formsAfter(steps: number, compact = false) {
    fit.steps = steps;
    const { unmount } = renderNav(
      <TestMeetingProvider meeting={makeMeeting({ title: 'TC39 plenary' })} activeConnections={12}>
        <NavBar activeTab="queue" onTabChange={() => {}} compact={compact} />
      </TestMeetingProvider>,
    );
    const nav = screen.getByRole('navigation');
    const forms = {
      avatarOnly: screen.getByText('Alice').closest('.sr-only') !== null,
      status: screen.getByRole('status').nextElementSibling!.textContent,
      tightGaps: screen.queryByRole('tablist')?.classList.contains('gap-3'),
      titleYields: !nav.querySelector('a')!.parentElement!.classList.contains('shrink-0'),
    };
    unmount();
    return forms;
  }

  it('gives up the user name, then the word "Live", then room between its parts, and only then the title', () => {
    const full = { avatarOnly: false, status: '(12)', tightGaps: false, titleYields: false };
    expect(formsAfter(0)).toEqual(full);
    expect(formsAfter(1)).toEqual({ ...full, avatarOnly: true });
    expect(formsAfter(2)).toEqual({ ...full, avatarOnly: true, status: '12' });
    expect(formsAfter(3)).toEqual({ avatarOnly: true, status: '12', tightGaps: true, titleYields: true });
  });

  it('takes no steps on a phone, where the tabs leave the status room and only the title yields', () => {
    expect(formsAfter(3, true)).toEqual({
      avatarOnly: true,
      status: '(12)',
      tightGaps: undefined,
      titleYields: true,
    });
  });
});

describe('NavBar on a phone (compact)', () => {
  it('leaves the meeting views and the menu to the bottom tab bar', () => {
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} compact />);
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open menu' })).not.toBeInTheDocument();
  });

  it('keeps the logo, the meeting title, and the connection status', () => {
    renderNav(
      <TestMeetingProvider meeting={makeMeeting({ title: 'TC39 plenary' })}>
        <NavBar activeTab="queue" onTabChange={() => {}} compact />
      </TestMeetingProvider>,
    );
    expect(screen.getByRole('link', { name: 'TCQ' })).toHaveAttribute('href', '/');
    expect(screen.getByText('TC39 plenary')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Live');
  });

  it('shows who is signed in by their avatar, keeping their name for screen readers', () => {
    renderNav(<NavBar activeTab="queue" onTabChange={() => {}} compact />);
    expect(screen.getByText('Alice').closest('.sr-only')).toBeInTheDocument();
  });

  it('draws the tab underline again once the window widens', () => {
    const { rerender } = renderNav(<NavBar activeTab="queue" onTabChange={() => {}} compact />);
    rerender(
      <PreferencesProvider>
        <MemoryRouter>
          <NavBar activeTab="queue" onTabChange={() => {}} />
        </MemoryRouter>
      </PreferencesProvider>,
    );
    const tablist = screen.getByRole('tablist', { name: 'Meeting views' });
    expect(tablist.querySelector<HTMLElement>('[aria-hidden="true"]')).toHaveStyle({ opacity: '1' });
  });
});
