import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { render, screen, fireEvent, act, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  asUserKey,
  MEETING_NOT_FOUND_ERROR,
  type Ack,
  type AdvanceResponse,
  type CurrentSpeaker,
  type MeetingState,
  type PointOfOrder,
  type QueueEntry,
  type QueueEntryType,
  type User,
} from '@tcq/shared';
import { MeetingPage } from './MeetingPage.js';
import {
  NEXT_SPEAKER_SHORTCUT_KEY,
  POINT_OF_ORDER_SHORTCUT_KEY,
  PRESENT_SHORTCUT_KEY,
  QUEUE_ENTRY_SHORTCUT_KEYS,
  UNDO_NEXT_SPEAKER_SHORTCUT_KEY,
} from '../lib/shortcutKeys.js';
import type { MeetingAction } from '../contexts/MeetingContext.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import type { TypedSocket } from '../contexts/SocketContext.js';
import { ToastProvider } from '../contexts/ToastContext.js';
import { createMockSocket, type MockSocketHarness } from '../test/mockSocket.js';
import { UNDO_TOAST_MS } from '../hooks/useNextSpeaker.js';
import { __resetSavedTopicsCacheForTests } from '../hooks/useSavedTopics.js';
import { expectExplained } from '../test/availability.js';
import { matchPhone } from '../test/matchPhone.js';

// -- Mocks --

const chairUser: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};

vi.mock('../contexts/AuthContext.js', () => ({
  useAuth: () => ({
    user: chairUser,
    isAdmin: false,
    loading: false,
    mockAuth: false,
    switchUser: async () => {},
  }),
}));

// The socket the page connects with. Null (never connected) unless a test
// installs a mock to observe what the page emits.
let mockSocket: TypedSocket | null = null;
vi.mock('../hooks/useSocketConnection.js', () => ({
  useSocketConnection: () => mockSocket,
}));

import { AGENDA_BESIDE_MEDIA_QUERY } from '../hooks/useAgendaBeside.js';
import { CONCLUDED_CURRENT, makeMeeting as buildMeeting, pausedAfter, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { matchMediaQuery } from '../test/matchMediaQuery.js';

function makeMeeting(overrides?: Partial<MeetingState>): MeetingState {
  return buildMeeting(overrides, {
    id: 'test-meeting',
    users: { 'github:alice': chairUser },
    chairIds: ['github:alice'],
  });
}

// Inject meeting state into the MeetingContext by dispatching a 'state' action
// via the socket connection mock. Since we mock useSocketConnection to return null,
// we instead reach into the MeetingProvider by importing its internals.
// A simpler approach: mock useMeetingState to return pre-populated state.
const mockMeetingState = {
  meeting: null as MeetingState | null,
  user: chairUser,
  connected: true,
  activeConnections: 1,
  error: null as string | null,
  addedHere: new Set<string>(),
  closedPoll: null,
};
/** Takes note of the entries added in this window, as the real one does, and of nothing else. */
const mockDispatch = (action: MeetingAction) => {
  if (action.type === 'entryAddedHere') mockMeetingState.addedHere.add(action.id);
};
vi.mock('../contexts/MeetingContext.js', async () => {
  const actual = await vi.importActual('../contexts/MeetingContext.js');
  return {
    ...actual,
    useMeetingState: () => mockMeetingState,
    useConnected: () => mockMeetingState.connected,
    useMeetingDispatch: () => mockDispatch,
    useIsChair: () => true,
  };
});

/** The MeetingPage at /meeting/test with the given hash, inside its providers. */
function meetingPageTree(hash: string) {
  return (
    <PreferencesProvider>
      <ToastProvider>
        <MemoryRouter initialEntries={[`/meeting/test${hash}`]}>
          <Routes>
            <Route path="/meeting/:id" element={<MeetingPage />} />
          </Routes>
        </MemoryRouter>
      </ToastProvider>
    </PreferencesProvider>
  );
}

/** A queue holding a topic of the chair's, so that Next speaker has someone to call. */
const ONE_QUEUED: MeetingState['queue'] = {
  entries: { q1: { id: 'q1', type: 'topic', topic: 'A point', userId: asUserKey('github:alice') } },
  orderedIds: ['q1'],
  closed: false,
};

/** Render the MeetingPage at /meeting/test with the given hash. */
function renderMeetingPage(hash = '') {
  window.location.hash = hash;
  return render(meetingPageTree(hash));
}

// -- Tests --

let savedHash: string;

beforeEach(() => {
  savedHash = window.location.hash;
  mockMeetingState.meeting = makeMeeting();
  mockMeetingState.addedHere = new Set();
});

afterEach(() => {
  window.location.hash = savedHash;
});

describe('MeetingPage tab–hash sync', () => {
  describe('initial tab from hash', () => {
    it('defaults to the queue tab when there is no hash', () => {
      renderMeetingPage();
      expect(screen.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
    });

    it('selects the agenda tab when hash is #agenda', () => {
      renderMeetingPage('#agenda');
      expect(screen.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'false');
    });

    it('selects the log tab when hash is #log', () => {
      renderMeetingPage('#log');
      expect(screen.getByRole('tab', { name: 'Log' })).toHaveAttribute('aria-selected', 'true');
    });

    it('selects the help tab when hash is #help', () => {
      renderMeetingPage('#help');
      expect(screen.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');
    });

    it('selects the help tab when the hash names a section of the guide', () => {
      renderMeetingPage('#help/now');
      expect(screen.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');
    });

    it('falls back to queue for an invalid hash', () => {
      renderMeetingPage('#nonsense');
      expect(screen.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
    });
  });

  describe('once the meeting has concluded', () => {
    const concluded = () => makeMeeting({ current: CONCLUDED_CURRENT });
    const openTab = () => screen.getByRole('tab', { selected: true }).textContent;

    it.each(['', '#nonsense'])('opens at the log when the hash is "%s", and names no tab', (hash) => {
      mockMeetingState.meeting = concluded();
      renderMeetingPage(hash);
      expect(openTab()).toBe('Log');
      expect(screen.getByRole('tabpanel', { name: 'Log' })).toBeInTheDocument();
      expect(window.location.hash).toBe(hash);
    });

    it('opens at the log once the meeting has loaded', () => {
      mockMeetingState.meeting = null;
      const { rerender } = renderMeetingPage();
      mockMeetingState.meeting = concluded();
      rerender(meetingPageTree(''));
      expect(openTab()).toBe('Log');
    });

    it('keeps to a tab chosen while the meeting was loading', () => {
      mockMeetingState.meeting = null;
      const { rerender } = renderMeetingPage();
      fireEvent.click(screen.getByRole('tab', { name: 'Agenda' }));
      mockMeetingState.meeting = concluded();
      rerender(meetingPageTree(''));
      expect(openTab()).toBe('Agenda');
    });

    it('opens at the tab that the hash names, if it names one', () => {
      mockMeetingState.meeting = concluded();
      renderMeetingPage('#queue');
      expect(openTab()).toBe('Queue');
    });

    it('opens at the queue if the meeting is only paused', () => {
      mockMeetingState.meeting = makeMeeting({ current: pausedAfter(null) });
      renderMeetingPage();
      expect(openTab()).toBe('Queue');
    });

    it('moves nobody to another tab as the meeting concludes, or as it resumes', () => {
      mockMeetingState.meeting = makeMeeting({ current: RUNNING_CURRENT });
      const { rerender, unmount } = renderMeetingPage();
      mockMeetingState.meeting = concluded();
      rerender(meetingPageTree(''));
      expect(openTab()).toBe('Queue');
      unmount();

      const resumed = renderMeetingPage();
      expect(openTab()).toBe('Log');
      mockMeetingState.meeting = makeMeeting({ current: RUNNING_CURRENT });
      resumed.rerender(meetingPageTree(''));
      expect(openTab()).toBe('Log');
    });

    it('goes back to the log, where the page opened, from a tab chosen since', () => {
      mockMeetingState.meeting = concluded();
      renderMeetingPage();
      fireEvent.click(screen.getByRole('tab', { name: 'Agenda' }));
      expect(openTab()).toBe('Agenda');

      act(() => {
        window.location.hash = '';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      expect(openTab()).toBe('Log');
    });

    it('adds nothing to the history when the tab that it opened at is chosen', () => {
      mockMeetingState.meeting = concluded();
      renderMeetingPage();
      fireEvent.click(screen.getByRole('tab', { name: 'Log' }));
      expect(window.location.hash).toBe('');
    });
  });

  describe('tab change updates hash', () => {
    it('updates the hash when a tab is clicked', () => {
      renderMeetingPage();
      fireEvent.click(screen.getByRole('tab', { name: 'Agenda' }));
      expect(window.location.hash).toBe('#agenda');
    });

    it('updates the hash for each successive tab click', () => {
      renderMeetingPage();
      fireEvent.click(screen.getByRole('tab', { name: 'Log' }));
      expect(window.location.hash).toBe('#log');

      fireEvent.click(screen.getByRole('tab', { name: 'Help' }));
      expect(window.location.hash).toBe('#help');

      fireEvent.click(screen.getByRole('tab', { name: 'Queue' }));
      expect(window.location.hash).toBe('#queue');
    });
  });

  describe('hashchange updates the active tab', () => {
    it('switches tab when the hash changes externally', () => {
      renderMeetingPage('#queue');
      expect(screen.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');

      act(() => {
        window.location.hash = '#agenda';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });

      expect(screen.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
    });

    it('shows the Queue tab for a hash that names no tab, as for none at all', () => {
      renderMeetingPage('#agenda');

      act(() => {
        window.location.hash = '#invalid';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });

      expect(screen.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
    });

    it('stays on Help when the hash moves to a section of the guide', () => {
      renderMeetingPage('#help');

      act(() => {
        window.location.hash = '#help/polls';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });

      expect(screen.getByRole('tab', { name: 'Help' })).toHaveAttribute('aria-selected', 'true');
    });

    it('still records the next tab switch after the hash moves within a tab', () => {
      renderMeetingPage('#help');

      act(() => {
        window.location.hash = '#help/polls';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });
      fireEvent.click(screen.getByRole('tab', { name: 'Queue' }));

      expect(window.location.hash).toBe('#queue');
    });

    it('moves focus into the new tab from a link that goes with the old one, as the speaker strip’s does', async () => {
      mockMeetingState.meeting = makeMeeting({
        agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: [asUserKey('github:alice')] }],
        current: {
          ...RUNNING_CURRENT,
          speaker: {
            id: 'turn-1',
            type: 'topic',
            topic: 'A point',
            userId: asUserKey('github:bob'),
            source: 'queue',
            startTime: '2026-01-01T00:00:00.000Z',
          },
        },
      });
      renderMeetingPage('#log');
      const strip = screen.getByRole('region', { name: 'Speaking' });
      const link = within(strip).getByRole('link', { name: 'Queue' });
      link.focus();
      fireEvent.click(link);

      await waitFor(() => expect(screen.getByRole('tabpanel', { name: 'Queue' })).toHaveFocus());
      expect(strip).not.toBeInTheDocument();
    });

    it('leaves focus where it is on something outside the tabs', () => {
      renderMeetingPage('#log');
      const logTab = screen.getByRole('tab', { name: 'Log' });
      logTab.focus();

      act(() => {
        window.location.hash = '#agenda';
        window.dispatchEvent(new HashChangeEvent('hashchange'));
      });

      expect(screen.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
      expect(logTab).toHaveFocus();
    });
  });

  describe('agenda beside the queue', () => {
    let restoreWindow: (() => void) | undefined;
    const setRoom = (room: boolean) => {
      restoreWindow?.();
      restoreWindow = matchMediaQuery(AGENDA_BESIDE_MEDIA_QUERY, room);
    };
    const panel = () => screen.queryByRole('complementary', { name: 'Agenda' });
    const pressA = () => act(() => void fireEvent.keyDown(document, { key: 'a' }));

    beforeEach(() => {
      setRoom(true);
      mockMeetingState.meeting = makeMeeting({
        agenda: [{ kind: 'item', id: 'item-1', name: 'Iterator helpers', presenterIds: ['github:alice'] }],
        current: RUNNING_CURRENT,
      });
    });
    afterEach(() => {
      restoreWindow?.();
      restoreWindow = undefined;
    });

    it('is open as the page loads, and stays as it was left across tabs', () => {
      renderMeetingPage('#queue');
      expect(panel()).toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Hide the agenda' }));
      expect(panel()).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('tab', { name: 'Log' }));
      fireEvent.click(screen.getByRole('tab', { name: 'Queue' }));
      expect(panel()).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole('button', { name: 'Show the agenda' }));
      expect(panel()).toBeInTheDocument();
    });

    it('is left out, with its switch, in a window without room for it', () => {
      setRoom(false);
      renderMeetingPage('#queue');
      expect(panel()).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Show the agenda' })).not.toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Agenda item' })).toHaveTextContent('Iterator helpers');
    });

    it('opens and closes with A, on the Queue tab alone', () => {
      renderMeetingPage('#queue');
      pressA();
      expect(panel()).not.toBeInTheDocument();
      pressA();
      expect(panel()).toBeInTheDocument();

      fireEvent.click(screen.getByRole('tab', { name: 'Log' }));
      pressA();
      fireEvent.click(screen.getByRole('tab', { name: 'Queue' }));
      expect(panel()).toBeInTheDocument();
    });

    it('isn’t closed by A in a window without room for it', () => {
      setRoom(false);
      const { unmount } = renderMeetingPage('#queue');
      pressA();
      setRoom(true);
      // Another render reads the window again, as a resize would.
      act(() => void fireEvent.keyDown(document, { key: 'f' }));
      act(() => void fireEvent.keyDown(document, { key: 'f' }));
      expect(panel()).toBeInTheDocument();
      unmount();
    });

    it('keeps keyboard focus on the switch as it moves, and only if it had it', () => {
      renderMeetingPage('#queue');
      screen.getByRole('button', { name: 'Hide the agenda' }).focus();
      pressA();
      expect(screen.getByRole('button', { name: 'Show the agenda' })).toHaveFocus();
      pressA();
      expect(screen.getByRole('button', { name: 'Hide the agenda' })).toHaveFocus();

      const queueTab = screen.getByRole('tab', { name: 'Queue' });
      queueTab.focus();
      pressA();
      expect(queueTab).toHaveFocus();
    });

    it('is left out of presentation mode, with its switch', () => {
      renderMeetingPage('#queue');
      act(() => void fireEvent.keyDown(document, { key: 'f' }));
      expect(panel()).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /the agenda$/ })).not.toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'Agenda item' })).toBeInTheDocument();
    });

    it.each<[string, Partial<MeetingState>]>([
      ['the agenda has no items', { agenda: [], current: { topicSpeakers: [] } }],
      ['the meeting has concluded', { current: { topicSpeakers: [], startedAt: RUNNING_CURRENT.startedAt } }],
    ])('is left out, with its switch, while %s', (_state, overrides) => {
      mockMeetingState.meeting = { ...mockMeetingState.meeting!, ...overrides };
      renderMeetingPage('#queue');
      expect(panel()).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Show the agenda' })).not.toBeInTheDocument();
    });
  });

  describe('presentation mode', () => {
    /** Enter presentation mode by pressing the 'f' shortcut key. */
    function enterPresentationMode() {
      act(() => {
        fireEvent.keyDown(document, { key: 'f' });
      });
    }

    it.each(['Agenda', 'Queue', 'Log', 'Help'])('shows the %s tab in presentation mode, without the nav', (tab) => {
      renderMeetingPage(`#${tab.toLowerCase()}`);
      enterPresentationMode();
      expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument();
      expect(screen.getByRole('tabpanel', { name: tab })).toBeVisible();
    });

    it('moves the connection status from the hidden nav to the corner', () => {
      renderMeetingPage();
      const nav = screen.getByRole('navigation', { name: 'Main navigation' });
      expect(within(nav).getByRole('status')).toHaveTextContent('Live');
      expect(screen.getAllByText('Live')).toHaveLength(1);

      enterPresentationMode();
      expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument();
      expect(screen.getAllByText('Live')).toHaveLength(1);
    });

    it('shows the connection status on the other tabs too, once', () => {
      renderMeetingPage('#agenda');
      enterPresentationMode();
      // By role, which leaves out the hidden Queue tab's own status.
      expect(screen.getAllByRole('status').filter((status) => status.textContent === 'Live')).toHaveLength(1);
    });

    /** The page presents whenever its nav isn't there. */
    const nav = () => screen.queryByRole('navigation', { name: 'Main navigation' });
    const press = (key: string) => act(() => void fireEvent.keyDown(document, { key }));

    it('starts from Present in the menu, which is there once the meeting has loaded', () => {
      mockMeetingState.meeting = null;
      const { rerender } = renderMeetingPage('#agenda');
      fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
      expect(screen.queryByRole('menuitem', { name: 'Present' })).not.toBeInTheDocument();

      mockMeetingState.meeting = makeMeeting();
      rerender(meetingPageTree('#agenda'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'Present' }));
      expect(nav()).not.toBeInTheDocument();
      expect(screen.getByRole('tabpanel', { name: 'Agenda' })).toBeVisible();
    });

    it('says how to leave as it starts, and leaves by either key', () => {
      renderMeetingPage();
      for (const key of ['f', 'Escape']) {
        press('f');
        expect(screen.getByText(/to stop presenting$/)).toHaveTextContent('Press F or Esc to stop presenting');
        press(key);
        expect(nav()).toBeInTheDocument();
        expect(screen.queryByText(/to stop presenting$/)).not.toBeInTheDocument();
      }
    });

    it('leaves by Esc with shortcuts off, and where the browser gave no fullscreen to leave', () => {
      localStorage.setItem('tcq-keyboard-shortcuts-enabled', 'false');
      try {
        renderMeetingPage();
        fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
        fireEvent.click(screen.getByRole('menuitem', { name: 'Present' }));
        expect(nav()).not.toBeInTheDocument();
        press('f');
        expect(nav()).not.toBeInTheDocument();
        press('Escape');
        expect(nav()).toBeInTheDocument();
      } finally {
        localStorage.removeItem('tcq-keyboard-shortcuts-enabled');
      }
    });

    it('leaves Esc to a dialog while one is open', () => {
      renderMeetingPage();
      press('f');
      press('?');
      expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toHaveAttribute('open');
      press('Escape');
      expect(nav()).not.toBeInTheDocument();
    });

    it('enters and leaves the browser’s fullscreen with it', () => {
      const request = vi.fn(() => Promise.resolve());
      const exit = vi.fn(() => Promise.resolve());
      document.documentElement.requestFullscreen = request;
      document.exitFullscreen = exit;
      try {
        const { unmount } = renderMeetingPage();
        press('f');
        expect(request).toHaveBeenCalledOnce();
        press('f');
        expect(exit).toHaveBeenCalledOnce();

        // Leaving fullscreen by the browser's own means stops presenting too.
        press('f');
        act(() => void document.dispatchEvent(new Event('fullscreenchange')));
        expect(nav()).toBeInTheDocument();

        // And going to another page, as by Back, leaves both.
        press('f');
        exit.mockClear();
        unmount();
        expect(exit).toHaveBeenCalledOnce();
      } finally {
        delete (document.documentElement as Partial<HTMLElement>).requestFullscreen;
        delete (document as Partial<Document>).exitFullscreen;
      }
    });
  });
});

describe('MeetingPage shortcuts that talk to the server', () => {
  afterEach(() => {
    mockSocket = null;
  });

  // `s` advances through a hook called by the meeting page itself rather
  // than by one of the panels beneath it, so the page's own hooks need the
  // connection too.
  it('pressing "s" asks the server to advance to the next speaker', () => {
    const harness = createMockSocket();
    mockSocket = harness.socket;
    mockMeetingState.meeting = makeMeeting({ queue: ONE_QUEUED });
    renderMeetingPage();

    act(() => {
      fireEvent.keyDown(document, { key: 's' });
    });
    expect(harness.emitted.map((e) => e.event)).toContain('queue:next');
  });

  it('pressing "s" sends nothing while there is nobody to call', () => {
    const harness = createMockSocket();
    mockSocket = harness.socket;
    renderMeetingPage();

    act(() => {
      fireEvent.keyDown(document, { key: 's' });
    });
    expect(harness.emitted.map((e) => e.event)).not.toContain('queue:next');
  });

  describe('without a connection', () => {
    beforeEach(() => {
      mockMeetingState.connected = false;
      mockMeetingState.meeting = makeMeeting({
        agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: [] }],
        current: RUNNING_CURRENT,
        queue: ONE_QUEUED,
      });
    });
    afterEach(() => {
      mockMeetingState.connected = true;
    });

    it.each([...Object.values(QUEUE_ENTRY_SHORTCUT_KEYS).map((key) => [key, 'add'] as const), ['s', 'do'] as const])(
      'pressing %j sends nothing, and says why, on any tab',
      (key, action) => {
        const harness = createMockSocket();
        mockSocket = harness.socket;
        renderMeetingPage('#log');

        act(() => void fireEvent.keyDown(document, { key }));
        expectExplained(`You’re disconnected. You can ${action} this once the connection is back.`);
        expect(harness.emitted).toEqual([]);
        expect(screen.getByRole('tab', { name: 'Log' })).toHaveAttribute('aria-selected', 'true');
      },
    );
  });

  it.each([
    ...Object.values(QUEUE_ENTRY_SHORTCUT_KEYS),
    POINT_OF_ORDER_SHORTCUT_KEY,
    NEXT_SPEAKER_SHORTCUT_KEY,
    UNDO_NEXT_SPEAKER_SHORTCUT_KEY,
  ])('pressing %j does nothing while presenting, and works again afterwards', (key) => {
    const harness = createMockSocket();
    mockSocket = harness.socket;
    // Every one of the shortcuts can be used: there is an item to queue for,
    // a topic to reply to, and someone to call.
    mockMeetingState.meeting = makeMeeting({
      agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: [] }],
      current: {
        ...RUNNING_CURRENT,
        topic: { speakerId: 'turn-1', userId: 'github:bob', topic: 'Their topic', startTime: '2026-01-01T10:00:00Z' },
      },
      queue: ONE_QUEUED,
    });
    renderMeetingPage('#agenda');
    const press = (pressed: string) => act(() => void fireEvent.keyDown(document, { key: pressed }));

    press(PRESENT_SHORTCUT_KEY);
    press(key);
    expect(harness.emitted).toEqual([]);
    expect(screen.getByRole('tabpanel', { name: 'Agenda' })).toBeVisible();

    press(PRESENT_SHORTCUT_KEY);
    expect(harness.emitted).toEqual([]);
    press(key);
    expect(harness.emitted).toHaveLength(1);
  });

  it('"?" lists only the shortcuts that work while presenting', () => {
    renderMeetingPage();
    const press = (key: string) => act(() => void fireEvent.keyDown(document, { key }));
    const listed = () => {
      press('?');
      const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Keyboard shortcuts' });
      const keys = within(dialog)
        .getAllByRole('term')
        .map((term) => term.textContent);
      act(() => dialog.close());
      return keys;
    };
    expect(listed()).toEqual(['N', 'R', 'C', 'P', 'S', 'U', 'A', 'F', '1', '2', '3', '4', '?', ',']);
    press(PRESENT_SHORTCUT_KEY);
    expect(listed()).toEqual(['F', '1', '2', '3', '4', '?', ',']);
  });

  it('pressing "u" undoes an advance while presenting only for as long as a toast offers to', () => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const harness = createMockSocket();
    mockSocket = harness.socket;
    const running = (speaker?: CurrentSpeaker) =>
      makeMeeting({
        agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: [] }],
        current: { ...RUNNING_CURRENT, ...(speaker ? { speaker } : {}) },
        ...(speaker ? {} : { queue: ONE_QUEUED }),
      });
    mockMeetingState.meeting = running();
    const { rerender } = renderMeetingPage();
    const press = (key: string) => act(() => void fireEvent.keyDown(document, { key }));
    const undone = () => harness.emitted.filter(({ event }) => event === 'queue:undoNext');

    press(NEXT_SPEAKER_SHORTCUT_KEY);
    const ack = harness.emitted.at(-1)!.args.at(-1) as Ack;
    act(() => ack({ ok: true, turnId: 'turn-1' }));
    mockMeetingState.meeting = running({
      id: 'turn-1',
      type: 'topic',
      topic: 'Their topic',
      userId: 'github:bob',
      source: 'queue',
      startTime: '2026-01-01T10:00:00Z',
    });
    rerender(meetingPageTree(''));
    press(PRESENT_SHORTCUT_KEY);
    expect(screen.getByRole('button', { name: /^Undo/ })).toBeVisible();
    press(UNDO_NEXT_SPEAKER_SHORTCUT_KEY);
    expect(undone()).toHaveLength(1);

    act(() => vi.advanceTimersByTime(UNDO_TOAST_MS + 1000));
    expect(screen.queryByRole('button', { name: /^Undo/ })).not.toBeInTheDocument();
    press(UNDO_NEXT_SPEAKER_SHORTCUT_KEY);
    expect(undone()).toHaveLength(1);
  });

  it('pressing "u" asks the server to undo the last advance, on any tab', () => {
    const harness = createMockSocket();
    mockSocket = harness.socket;
    renderMeetingPage('#log');

    act(() => {
      fireEvent.keyDown(document, { key: 'u' });
    });
    expect(harness.emitted.map((e) => e.event)).toContain('queue:undoNext');
    expect(screen.getByRole('tab', { name: 'Log' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('MeetingPage queue actions on another tab', () => {
  beforeEach(() => {
    localStorage.clear();
    __resetSavedTopicsCacheForTests();
    mockMeetingState.meeting = makeMeeting({
      agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: ['github:alice'] }],
      current: RUNNING_CURRENT,
    });
  });
  afterEach(() => {
    mockSocket = null;
  });

  const emittedEvents = (harness: MockSocketHarness) => harness.emitted.map((e) => e.event);
  /** Answer the last `event` that the page sent, as the server would. */
  const answer = (harness: MockSocketHarness, event: string, response: AdvanceResponse) => {
    const ack = harness.emitted.findLast((e) => e.event === event)?.args.at(-1);
    act(() => (ack as Ack)(response));
  };

  it('pressing "s" on the Agenda tab advances without leaving the tab', () => {
    const harness = createMockSocket();
    mockSocket = harness.socket;
    mockMeetingState.meeting = makeMeeting({ queue: ONE_QUEUED });
    renderMeetingPage('#agenda');

    act(() => {
      fireEvent.keyDown(document, { key: 's' });
    });
    expect(emittedEvents(harness)).toContain('queue:next');
    expect(screen.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
  });

  it('pressing "n" on the Agenda tab opens the Queue tab, where only the new entry is edited', () => {
    const harness = createMockSocket();
    mockSocket = harness.socket;
    const { rerender } = renderMeetingPage('#agenda');

    act(() => {
      fireEvent.keyDown(document, { key: 'n' });
    });
    expect(emittedEvents(harness)).toContain('queue:add');
    expect(screen.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');

    /** The meeting once `entries` have been queued, in order. */
    const arrive = (...entries: QueueEntry[]) => {
      mockMeetingState.meeting = {
        ...mockMeetingState.meeting!,
        queue: {
          closed: false,
          orderedIds: entries.map((entry) => entry.id),
          entries: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
        },
      };
      act(() => harness.deliver('queue:added', { version: 1, entry: entries.at(-1) }));
      rerender(meetingPageTree('#agenda'));
    };

    // Somebody else's entry reaches the queue first.
    const theirs: QueueEntry = { id: 'q1', type: 'topic', topic: 'Their point', userId: 'github:bob' };
    arrive(theirs);
    expect(screen.getByText('Their point')).toBeVisible();
    expect(screen.queryByLabelText('Topic description')).not.toBeInTheDocument();

    // As does one that the user is writing in another of their windows.
    const elsewhere: QueueEntry = {
      id: 'q2',
      type: 'topic',
      topic: 'New Topic',
      userId: 'github:alice',
      pending: true,
    };
    arrive(theirs, elsewhere);
    expect(screen.getByRole('status', { name: 'Composing topic' })).toBeVisible();
    expect(screen.queryByLabelText('Topic description')).not.toBeInTheDocument();

    // The server accepts the new entry just before it sends it to everyone.
    answer(harness, 'queue:add', { ok: true, entryId: 'q3' });
    arrive(theirs, elsewhere, { ...elsewhere, id: 'q3' });
    expect(screen.getByLabelText('Topic description')).toHaveValue('New Topic');
    expect(screen.getAllByRole('status', { name: 'Composing topic' })).toHaveLength(1);
  });

  it('says why the server refused a new entry', () => {
    const harness = createMockSocket();
    mockSocket = harness.socket;
    renderMeetingPage('#agenda');
    act(() => {
      fireEvent.keyDown(document, { key: 'n' });
    });
    answer(harness, 'queue:add', { ok: false, error: 'The queue is full' });
    expect(screen.getByRole('alert')).toHaveTextContent('The queue is full');
    expect(mockMeetingState.addedHere).toEqual(new Set());
  });

  it.each(Object.entries(QUEUE_ENTRY_SHORTCUT_KEYS) as [QueueEntryType, string][])(
    'adds a %s by its key, replying to the current topic only as a reply',
    (type, key) => {
      mockMeetingState.meeting = {
        ...mockMeetingState.meeting!,
        current: {
          ...RUNNING_CURRENT,
          topic: { speakerId: 'turn-1', userId: 'github:bob', topic: 'Their topic', startTime: '2026-01-01T10:00:00Z' },
        },
      };
      const harness = createMockSocket();
      mockSocket = harness.socket;
      renderMeetingPage('#agenda');

      act(() => {
        fireEvent.keyDown(document, { key });
      });
      expect(harness.emitted.filter((e) => e.event === 'queue:add').map((e) => e.args[0])).toEqual([
        { type, pending: true, currentTopicSpeakerId: type === 'reply' ? 'turn-1' : undefined },
      ]);
    },
  );

  it('adds a saved topic, which needs no editing, without leaving the Agenda tab', () => {
    localStorage.setItem(
      'tcq:saved-topics:github:alice',
      JSON.stringify([{ id: 'agree', text: 'I agree', type: 'topic' }]),
    );
    const harness = createMockSocket();
    mockSocket = harness.socket;
    renderMeetingPage('#agenda');

    fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /I agree/ }));
    expect(harness.emitted).toContainEqual(
      expect.objectContaining({
        event: 'queue:add',
        args: expect.arrayContaining([expect.objectContaining({ topic: 'I agree' })]),
      }),
    );
    expect(screen.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');

    answer(harness, 'queue:add', { ok: false, error: 'The queue is closed.' });
    expect(screen.getByRole('alert')).toHaveTextContent('The queue is closed.');
  });

  // As when the connection has gone without the browser having noticed yet.
  it.each([
    ['a new entry', 'queue:add', () => fireEvent.keyDown(document, { key: 'n' })],
    [
      'a saved topic',
      'queue:add',
      () => {
        fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));
        fireEvent.click(screen.getByRole('menuitem', { name: /I agree/ }));
      },
    ],
    ['Next speaker', 'queue:next', () => fireEvent.keyDown(document, { key: 's' })],
    ['undoing it', 'queue:undoNext', () => fireEvent.keyDown(document, { key: 'u' })],
  ])('says so if the server never answers %s', (_name, event, send) => {
    localStorage.setItem(
      'tcq:saved-topics:github:alice',
      JSON.stringify([{ id: 'agree', text: 'I agree', type: 'topic' }]),
    );
    mockMeetingState.meeting = makeMeeting({ current: RUNNING_CURRENT, queue: ONE_QUEUED });
    const harness = createMockSocket();
    mockSocket = harness.socket;
    renderMeetingPage('#agenda');
    send();
    expect(emittedEvents(harness)).toContain(event);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    act(() => harness.simulateDisconnect());
    expect(screen.getByRole('alert')).toHaveTextContent(/didn’t answer/);
  });

  describe('raising a point of order', () => {
    const raised = (harness: MockSocketHarness) =>
      harness.emitted.filter((e) => e.event === 'pointOfOrder:raise').map((e) => e.args[0]);
    const pressP = () => act(() => void fireEvent.keyDown(document, { key: 'p' }));
    const field = () => screen.queryByRole('textbox', { name: 'Reason for your Point of Order' });

    it('pressing "p" on the Agenda tab raises it, and opens its field, without leaving the tab', () => {
      const harness = createMockSocket();
      mockSocket = harness.socket;
      const { rerender } = renderMeetingPage('#agenda');
      /** The meeting once the server has sent the user's point of order to everyone. */
      const arrive = (id: string) => {
        const point: PointOfOrder = {
          id,
          userId: 'github:alice',
          reason: 'Point of Order',
          raisedAt: '2026-01-01T00:00:00.000Z',
          pending: true,
        };
        mockMeetingState.meeting = { ...mockMeetingState.meeting!, pointsOfOrder: [point] };
        act(() => harness.deliver('pointOfOrder:raised', { version: 1, pointOfOrder: point }));
        rerender(meetingPageTree('#agenda'));
      };

      pressP();
      expect(raised(harness)).toEqual([{ reason: undefined }]);
      // Nor does one raised in another of their windows open it.
      arrive('p0');
      expect(field()).not.toBeInTheDocument();

      mockMeetingState.meeting = { ...mockMeetingState.meeting!, pointsOfOrder: undefined };
      answer(harness, 'pointOfOrder:raise', { ok: true, pointOfOrderId: 'p1' });
      arrive('p1');
      expect(field()).toHaveValue('Point of Order');
      expect(screen.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
    });

    // Someone with a problem may well press it again before it shows.
    it('raises 1, however often it is pressed before the server answers', () => {
      const harness = createMockSocket();
      mockSocket = harness.socket;
      renderMeetingPage('#queue');
      pressP();
      pressP();
      fireEvent.click(screen.getByRole('button', { name: 'Point of Order' }));
      expect(raised(harness)).toHaveLength(1);

      answer(harness, 'pointOfOrder:raise', { ok: false, error: 'Refused for a reason' });
      expect(screen.getByRole('alert')).toHaveTextContent('Refused for a reason');
      pressP();
      expect(raised(harness)).toHaveLength(2);
    });

    it('raises a saved topic already written', () => {
      localStorage.setItem(
        'tcq:saved-topics:github:alice',
        JSON.stringify([{ id: 'sound', text: 'I can’t hear', type: 'point-of-order' }]),
      );
      const harness = createMockSocket();
      mockSocket = harness.socket;
      renderMeetingPage('#agenda');
      fireEvent.click(screen.getByRole('button', { name: 'Saved topics' }));
      fireEvent.click(screen.getByRole('menuitem', { name: /I can’t hear/ }));
      expect(raised(harness)).toEqual([{ reason: 'I can’t hear' }]);
      expect(emittedEvents(harness)).not.toContain('queue:add');
      expect(screen.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
    });
  });
});

describe('MeetingPage loading → loaded transition', () => {
  // The NavBar is already interactive while the meeting is loading, so the
  // meeting's arrival must not remount it and discard what the user opened.
  it('keeps the hamburger menu open when the meeting finishes loading', () => {
    mockMeetingState.meeting = null;
    const { rerender } = renderMeetingPage();
    expect(screen.getByText('Loading meeting…')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    mockMeetingState.meeting = makeMeeting();
    rerender(meetingPageTree(''));
    expect(screen.getByRole('tabpanel', { name: 'Queue' })).toBeInTheDocument();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });
});

describe('MeetingPage when the meeting fails to load', () => {
  beforeEach(() => {
    mockMeetingState.meeting = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: true, json: () => Promise.resolve([]) })),
    );
  });
  afterEach(() => {
    mockMeetingState.error = null;
    vi.unstubAllGlobals();
  });

  it('offers a way on from a link to no meeting, without the tabs or status of one', () => {
    mockMeetingState.error = MEETING_NOT_FOUND_ERROR;
    renderMeetingPage();
    expect(screen.getByRole('heading', { name: 'There’s no meeting called “test”' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Meeting link or ID' })).toHaveValue('test');
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByText('Live')).not.toBeInTheDocument();
  });

  it('has no bottom tab bar on a phone either, so the top bar keeps the menu', () => {
    const restorePhone = matchPhone(true);
    try {
      mockMeetingState.error = MEETING_NOT_FOUND_ERROR;
      renderMeetingPage();
      expect(screen.queryByRole('navigation', { name: 'Meeting sections' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Open menu' })).toBeInTheDocument();
    } finally {
      restorePhone();
    }
  });

  it("leaves a meeting's shortcuts unbound where there is no meeting", () => {
    mockMeetingState.error = MEETING_NOT_FOUND_ERROR;
    renderMeetingPage();
    act(() => {
      fireEvent.keyDown(document, { key: '1' });
    });
    expect(window.location.hash).toBe('');
    act(() => {
      fireEvent.keyDown(document, { key: '?' });
    });
    const dialog = screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
    expect(dialog).toHaveAttribute('open');
    expect(within(dialog).queryByText('Agenda tab')).not.toBeInTheDocument();
  });

  it('shows any other reason as it is, without claiming that the meeting doesn’t exist', () => {
    mockMeetingState.error = 'You have too many TCQ tabs or windows open (at most 20).';
    renderMeetingPage();
    expect(
      screen.getByRole('heading', { name: 'You have too many TCQ tabs or windows open (at most 20).' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to home' })).toHaveAttribute('href', '/');
    expect(screen.queryByText(/doesn[’']t exist/)).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Meeting link or ID' })).not.toBeInTheDocument();
  });
});

describe('MeetingPage moving between meetings', () => {
  // Both meetings match the same route, so React Router keeps the page
  // mounted between them. Nothing of the first may carry over to the second:
  // joining from the not-found page relies on its error being gone.
  it('starts afresh when the meeting ID changes', () => {
    render(
      <PreferencesProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/meeting/first']}>
            <Link to="/meeting/second">Go to the second meeting</Link>
            <Routes>
              <Route path="/meeting/:id" element={<MeetingPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </PreferencesProvider>,
    );
    // Presentation mode, which hides the top bar, stands for the page's state.
    act(() => {
      fireEvent.keyDown(document, { key: 'f' });
    });
    expect(screen.queryByRole('navigation', { name: 'Main navigation' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'Go to the second meeting' }));
    expect(screen.getByRole('navigation', { name: 'Main navigation' })).toBeInTheDocument();
  });
});

describe('MeetingPage at an ID in another letter case', () => {
  /** Shows the router's address, with a button that goes back. */
  function AddressBar() {
    const { pathname, search, hash } = useLocation();
    const navigate = useNavigate();
    return (
      <>
        <output aria-label="Address">{pathname + search + hash}</output>
        <button onClick={() => navigate(-1)}>Back</button>
      </>
    );
  }

  it('moves to the address in lower case, which Back leaves for the page before', () => {
    render(
      <PreferencesProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/', '/meeting/Brave-OTTERS?ref=chat#agenda']} initialIndex={1}>
            <AddressBar />
            <Routes>
              <Route path="/" element={<p>Home</p>} />
              <Route path="/meeting/:id" element={<MeetingPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </PreferencesProvider>,
    );
    expect(screen.getByLabelText('Address')).toHaveTextContent('/meeting/brave-otters?ref=chat#agenda');
    expect(screen.getByRole('tab', { name: 'Queue' })).toBeInTheDocument();

    fireEvent.click(screen.getByText('Back'));
    expect(screen.getByText('Home')).toBeInTheDocument();
  });
});

describe('MeetingPage sharing', () => {
  it('opens the Invite participants dialog from Share in the menu', () => {
    mockMeetingState.meeting = makeMeeting({ title: 'TC39 plenary' });
    renderMeetingPage();
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share' }));

    expect(screen.getByRole('dialog', { name: 'Invite participants' })).toHaveAttribute('open');
    expect(screen.getByLabelText('Meeting link')).toHaveValue(`${window.location.origin}/meeting/test-meeting`);
  });

  it('offers no Share while the meeting is still loading', () => {
    mockMeetingState.meeting = null;
    renderMeetingPage();
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(screen.queryByRole('menuitem', { name: 'Share' })).not.toBeInTheDocument();
  });
});

describe('MeetingPage on a wider screen', () => {
  it('keeps the meeting views in the top bar, with no bar along the bottom', () => {
    renderMeetingPage();
    const topBar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(topBar).getByRole('tab', { name: 'Help' })).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Meeting sections' })).not.toBeInTheDocument();
  });
});

describe('MeetingPage on a phone', () => {
  let restorePhone: () => void;
  beforeEach(() => {
    restorePhone = matchPhone(true);
  });
  afterEach(() => {
    restorePhone();
  });

  it('moves the meeting views from the top bar to a tab bar along the bottom', () => {
    renderMeetingPage();
    const topBar = screen.getByRole('navigation', { name: 'Main navigation' });
    expect(within(topBar).queryByRole('tablist')).not.toBeInTheDocument();
    const bottomBar = screen.getByRole('navigation', { name: 'Meeting sections' });
    expect(within(bottomBar).getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'true');
    // After the page's content, so it sits along the bottom.
    expect(screen.getByRole('main').compareDocumentPosition(bottomBar)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('switches tab from the bottom bar, updating the hash', () => {
    renderMeetingPage();
    fireEvent.click(screen.getByRole('tab', { name: 'Agenda' }));
    expect(window.location.hash).toBe('#agenda');
    expect(screen.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-selected', 'true');
  });

  it('opens the Invite participants dialog from Share under More', () => {
    renderMeetingPage();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share' }));
    expect(screen.getByRole('dialog', { name: 'Invite participants' })).toHaveAttribute('open');
  });

  it('opens Help from More, and marks More while it is open', () => {
    renderMeetingPage();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Help' }));
    expect(window.location.hash).toBe('#help');
    expect(screen.getByRole('tabpanel', { name: 'Help' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'More' })).toHaveAttribute('data-active');
  });

  it('marks More when the 4 key opens Help', () => {
    renderMeetingPage();
    act(() => {
      fireEvent.keyDown(document, { key: '4' });
    });
    expect(screen.getByRole('button', { name: 'More' })).toHaveAttribute('data-active');
  });

  it('presents from More, without the bottom bar', () => {
    renderMeetingPage();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Present' }));
    expect(screen.queryByRole('navigation', { name: 'Meeting sections' })).not.toBeInTheDocument();
  });

  it('keeps More open when the meeting finishes loading', () => {
    mockMeetingState.meeting = null;
    const { rerender } = renderMeetingPage();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();

    mockMeetingState.meeting = makeMeeting();
    rerender(meetingPageTree(''));
    expect(screen.getByRole('tabpanel', { name: 'Queue' })).toBeInTheDocument();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });
});
