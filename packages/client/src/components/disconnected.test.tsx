/**
 * Without a connection, every control that changes the meeting says why it
 * can't be used, and sends nothing, then or later. The controls are listed
 * here together, as it is the same rule for them all; what else each does is
 * tested with its own component. Forms that are open as the connection drops
 * are in `submittedForms.test.tsx`.
 */

import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { MeetingState, User } from '@tcq/shared';
import { asUserKey } from '@tcq/shared';
import { MeetingBody } from './MeetingBody.js';
import { MeetingTitle } from './MeetingTitle.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { SocketContext } from '../contexts/SocketContext.js';
import { useNextSpeaker } from '../hooks/useNextSpeaker.js';
import type { Tab } from '../lib/meetingTabs.js';
import { expectAvailable, expectExplained, expectUnavailable } from '../test/availability.js';
import { makeMeeting as buildMeeting, makePoll, pausedAfter, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { answeringSocket } from '../test/mockSocket.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';

vi.mock('../contexts/AuthContext.js', () => ({
  useAuth: () => ({ user: chair, isAdmin: false, loading: false, mockAuth: true }),
}));

const person = (handle: string, name: string): User => ({
  provider: 'github',
  accountId: handle,
  handle,
  name,
  organisation: '',
  avatarUrl: '',
});
const chair = person('alice', 'Alice');
const participant = person('bob', 'Bob');

/**
 * A meeting on the first of its agenda items, with an epilogue but no
 * prologue. A topic of each person's is queued, Bob's as an EOM, with nothing
 * to reply to, and Bob has requested a poll.
 */
const meeting = buildMeeting(
  {
    agenda: [
      { kind: 'item', id: 'item-1', name: 'First', presenterIds: [] },
      { kind: 'session', id: 'session-1', name: 'Afternoon', capacity: 60 },
      { kind: 'item', id: 'item-2', name: 'Second', presenterIds: [] },
      { kind: 'item', id: 'item-3', name: 'Third', presenterIds: [] },
    ],
    epilogue: 'See you next time',
    current: RUNNING_CURRENT,
    queue: {
      entries: {
        q1: { id: 'q1', type: 'topic', topic: 'A point', userId: asUserKey('github:alice') },
        q2: { id: 'q2', type: 'topic', topic: 'I agree', userId: asUserKey('github:bob'), eom: true },
      },
      orderedIds: ['q1', 'q2'],
      closed: false,
    },
    pollRequests: [
      {
        id: 'request',
        requesterId: asUserKey('github:bob'),
        topic: 'Temp check',
        multiSelect: true,
        options: [
          { id: 'yes', emoji: '👍', label: 'Yes' },
          { id: 'no', emoji: '👎', label: 'No' },
        ],
        requestedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  },
  {
    users: { 'github:alice': chair, 'github:bob': participant },
    chairIds: [asUserKey('github:alice'), asUserKey('github:bob')],
  },
);
/** The same with Alice as its only chair. */
const oneChair: MeetingState = { ...meeting, chairIds: [asUserKey('github:alice')] };
const notStarted: MeetingState = {
  ...meeting,
  current: { topicSpeakers: [] },
  queue: { entries: {}, orderedIds: [], closed: false },
};
const paused: MeetingState = {
  ...notStarted,
  agenda: [{ kind: 'item', id: 'ended', name: 'Ended', presenterIds: [] }, ...meeting.agenda],
  current: pausedAfter('ended'),
};
const emptyAgenda: MeetingState = { ...notStarted, agenda: [] };
const emptyQueue: MeetingState = { ...meeting, queue: { entries: {}, orderedIds: [], closed: false } };
/** A point of order of each person's is up. */
const outOfOrder: MeetingState = {
  ...oneChair,
  pointsOfOrder: [
    { id: 'p1', userId: asUserKey('github:alice'), reason: 'No notes', raisedAt: '2026-01-01T00:00:00.000Z' },
    { id: 'p2', userId: asUserKey('github:bob'), reason: 'No sound', raisedAt: '2026-01-01T00:01:00.000Z' },
  ],
};
const polling: MeetingState = {
  ...meeting,
  poll: makePoll({
    options: [
      { id: 'yes', emoji: '👍', label: 'Yes' },
      { id: 'no', emoji: '👎', label: 'No' },
    ],
  }),
};

const ADD = 'You’re disconnected. You can add this once the connection is back.';
const VOTE = 'You’re disconnected. You can vote once the connection is back.';
const DO = 'You’re disconnected. You can do this once the connection is back.';

interface Scene {
  tab?: Tab;
  user?: User;
  meeting?: MeetingState;
}

/** The page below its top bar, with the meeting's title, as `scene` has it. */
function Page({ tab = 'queue' }: { tab?: Tab }) {
  return (
    <>
      <MeetingTitle />
      <MeetingBody
        activeTab={tab}
        onTabChange={() => {}}
        presenting={false}
        nextSpeaker={useNextSpeaker()}
        onAddEntry={() => {}}
        onRaisePointOfOrder={() => {}}
        onSavedTopic={() => {}}
      />
    </>
  );
}

/** Render `scene`. `emit` takes note of what is sent, and `setConnected` drops or restores the connection. */
function renderScene(scene: Scene, connected = true) {
  const emit = vi.fn();
  const socket = answeringSocket(emit);
  const tree = (connected: boolean) => (
    <TestMeetingProvider meeting={scene.meeting ?? meeting} user={scene.user ?? chair} connected={connected}>
      <PreferencesProvider>
        <SocketContext value={socket}>
          <Page tab={scene.tab} />
        </SocketContext>
      </PreferencesProvider>
    </TestMeetingProvider>
  );
  const { rerender } = render(tree(connected));
  return { emit, setConnected: (connected: boolean) => rerender(tree(connected)) };
}

const button = (name: string) => screen.getByRole('button', { name });
/** Opens a menu, which shows nothing but what could be done, and finds an item of it. */
const menuItem = (menu: string, name: string, role = 'menuitem') => {
  fireEvent.click(button(menu));
  return within(screen.getByRole('menu')).getByRole(role, { name });
};

type Control = [name: string, find: () => HTMLElement, reason?: string];

/** Each control, by the scene that it is in. */
const controls: [scene: string, Scene, Control[]][] = [
  [
    'the Queue tab, to a chair',
    { meeting: oneChair },
    [
      ['New Topic', () => button('New Topic'), ADD],
      // There is nothing to reply to either, but what the page says to add instead can't be added.
      ['Reply', () => button('Reply'), ADD],
      ['Clarifying Question', () => button('Clarifying Question'), ADD],
      ['Point of Order', () => button('Point of Order'), ADD],
      ['Saved', () => button('Saved topics'), ADD],
      ['Next speaker', () => button('Next speaker')],
      ['Next agenda item', () => button('Next agenda item')],
      ['Create poll', () => button('Create poll')],
      ['Close queue', () => menuItem('Queue: open', 'Close queue')],
      ['Restore queue', () => menuItem('Queue: open', 'Restore queue')],
      ['an entry’s Edit', () => menuItem('Actions for: A point', 'Edit')],
      ['an entry’s Move to…', () => menuItem('Actions for: A point', 'Move to…')],
      // The entry is there already.
      ['a move to the top', () => menuItem('Actions for: A point', 'To the top of New Topics')],
      ['a move to the bottom', () => menuItem('Actions for: A point', 'To the bottom of New Topics')],
      ['a change of type', () => menuItem('Actions for: A point', 'Reply', 'menuitemradio')],
      ['an entry’s Delete…', () => menuItem('Actions for: A point', 'Delete…')],
      ['an entry’s drag handle', () => button('Drag to reorder: A point')],
      ['+1', () => button('+1 entry: I agree')],
      ['a poll request’s Review', () => button('Review')],
      ['a poll request’s Dismiss', () => button('Dismiss')],
      ['the meeting’s title', () => button('test-meeting, rename meeting')],
    ],
  ],
  [
    'the Queue tab, to a participant',
    { meeting: oneChair, user: participant },
    [
      ['Request poll', () => button('Request poll')],
      ['their poll request’s Edit', () => button('Edit')],
      ['their poll request’s Withdraw', () => button('Withdraw')],
    ],
  ],
  ['an empty queue', { meeting: emptyQueue }, [['Next speaker', () => button('Next speaker')]]],
  ['a meeting that hasn’t started', { meeting: notStarted }, [['Start meeting', () => button('Start meeting')]]],
  ['a paused meeting', { meeting: paused }, [['Resume meeting', () => button('Resume meeting')]]],
  [
    'a poll',
    { meeting: polling },
    [
      ['an option', () => button('Yes: 0'), VOTE],
      ['Stop poll', () => button('Stop poll')],
    ],
  ],
  [
    'points of order, to a chair',
    { meeting: outOfOrder },
    [
      ['Edit on their own', () => button('Edit your point of order')],
      ['Done on their own', () => button('Done with your point of order')],
      ['Done on another', () => button('Done with Bob’s point of order')],
      ['+1 on another', () => button('+1 point of order: No sound')],
    ],
  ],
  [
    'points of order above another tab, to a participant',
    { tab: 'log', meeting: outOfOrder, user: participant },
    [
      ['Edit on their own', () => button('Edit your point of order')],
      ['Withdraw on their own', () => button('Withdraw your point of order')],
      ['+1 on another', () => button('+1 point of order: No notes')],
    ],
  ],
  [
    'the Agenda tab',
    { tab: 'agenda' },
    [
      ['Add item', () => button('Add item')],
      ['Add session', () => menuItem('More ways to add', 'Add session')],
      ['Import from URL…', () => menuItem('More ways to add', 'Import from URL…')],
      ['Import from file…', () => menuItem('More ways to add', 'Import from file…')],
      ['an item’s Edit', () => menuItem('Actions for Second', 'Edit')],
      ['an item’s Add saved queue…', () => menuItem('Actions for Second', 'Add saved queue…')],
      ['an item’s Add item below', () => menuItem('Actions for Second', 'Add item below')],
      ['an item’s Move to…', () => menuItem('Actions for Second', 'Move to…')],
      ['an item’s Delete…', () => menuItem('Actions for Second', 'Delete…')],
      ['an item’s drag handle', () => button('Drag to reorder item 2')],
      ['a session’s Edit', () => menuItem('Actions for session Afternoon', 'Edit')],
      ['a session’s drag handle', () => button('Drag to reorder session Afternoon')],
      ['Add an agenda prologue', () => button('Add an agenda prologue')],
      ['the epilogue’s Edit', () => menuItem('Epilogue actions', 'Edit')],
      ['the epilogue’s Delete…', () => menuItem('Epilogue actions', 'Delete…')],
    ],
  ],
  [
    'an empty agenda',
    { tab: 'agenda', meeting: emptyAgenda },
    [
      ['Add item', () => button('Add item')],
      ['Import from URL', () => button('Import from URL')],
      ['Choose file', () => button('Choose file')],
      ['Add session', () => button('Add session')],
    ],
  ],
];

/** The log of 2 items that have finished, the first without a conclusion. */
const LOG = [undefined, 'A mistake'].map((conclusion, i) => ({
  type: 'agenda-item-finished',
  id: `finished-${i}`,
  timestamp: '2026-01-01T00:00:00.000Z',
  chairId: 'github:alice',
  itemName: `Finished ${i}`,
  duration: 60_000,
  participantIds: [],
  conclusion,
  ...(conclusion ? { remainingQueue: 'New Topic: Left over (bob)' } : {}),
}));

describe('without a connection', () => {
  it.each(['Add conclusion', 'Edit conclusion', 'Restore queue'])(
    'the Log’s %s says why, and opens nothing',
    async (name) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json(LOG)),
      );
      try {
        renderScene({ tab: 'log' }, false);
        const control = await screen.findByRole('button', { name });
        expectUnavailable(control, DO);
        fireEvent.click(control);
        expectExplained(DO);
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  describe.each(controls)('in %s', (_scene, scene, inScene) => {
    it.each(inScene)('%s says why, and sends nothing', (_name, find, reason = DO) => {
      const { emit } = renderScene(scene, false);
      const control = find();
      expectUnavailable(control, reason);
      fireEvent.click(control);
      expectExplained(reason);
      expect(emit).not.toHaveBeenCalled();
      expect(document.querySelector('dialog[open]')).toBeNull();
    });
  });

  it('leaves what changes nothing in use', () => {
    renderScene({ meeting: polling }, false);
    fireEvent.click(button('Queue: open'));
    expectAvailable(screen.getByRole('menuitem', { name: 'Copy queue' }));
    for (const name of ['Hide', 'Copy results']) expect(button(name)).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('lets everything be used again once the connection is back', () => {
    const { setConnected } = renderScene({}, false);
    fireEvent.click(button('New Topic'));
    expectUnavailable(button('New Topic'), ADD);
    setConnected(true);
    for (const name of ['New Topic', 'Next speaker', 'Create poll', '+1 entry: I agree']) expectAvailable(button(name));
  });

  it.each(['Enter', ' '])('a drag handle says why when %j is pressed on it', (key) => {
    const { emit } = renderScene({}, false);
    const handle = button('Drag to reorder: A point');
    fireEvent.keyDown(handle, { key });
    expectExplained(DO);
    expect(emit).not.toHaveBeenCalled();
  });

  describe('lost while a dialog asks first', () => {
    /** Opens a dialog, drops the connection, and presses the dialog's `confirm`. */
    function confirmDisconnected(scene: Scene, open: () => HTMLElement, confirm: string) {
      const { emit, setConnected } = renderScene(scene);
      fireEvent.click(open());
      setConnected(false);
      const dialog = document.querySelector<HTMLElement>('dialog[open]')!;
      const confirmButton = within(dialog).getByRole('button', { name: confirm });
      expectUnavailable(confirmButton, DO);
      fireEvent.click(confirmButton);
      expectExplained(DO);
      expect(emit).not.toHaveBeenCalled();
      // Still open, to confirm once the connection is back.
      expect(dialog).toHaveAttribute('open');
      setConnected(true);
      fireEvent.click(confirmButton);
      return emit;
    }

    it('keeps the start of the meeting', () => {
      const emit = confirmDisconnected({ meeting: notStarted }, () => button('Start meeting'), 'Start meeting');
      expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:nextAgendaItem', { currentAgendaItemId: null });
    });

    it('keeps a queue entry’s deletion to confirm later', () => {
      const emit = confirmDisconnected({}, () => menuItem('Actions for: A point', 'Delete…'), 'Delete');
      expect(emit).toHaveBeenCalledExactlyOnceWith('queue:remove', { id: 'q1' });
    });

    it('keeps an agenda item’s deletion', () => {
      const emit = confirmDisconnected({ tab: 'agenda' }, () => menuItem('Actions for Second', 'Delete…'), 'Delete');
      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:delete', { id: 'item-2' });
    });

    it('keeps the epilogue’s deletion', () => {
      const emit = confirmDisconnected({ tab: 'agenda' }, () => menuItem('Epilogue actions', 'Delete…'), 'Delete');
      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:setEpilogue', { epilogue: '' });
    });

    it('keeps a queue entry’s move', () => {
      const emit = confirmDisconnected(
        {},
        () => {
          const item = menuItem('Actions for: A point', 'Move to…');
          return item;
        },
        'Move',
      );
      // The place chosen is where the entry is, so moving it there sends nothing.
      expect(emit).not.toHaveBeenCalled();
    });

    it('keeps an agenda item’s move', () => {
      confirmDisconnected({ tab: 'agenda' }, () => menuItem('Actions for Second', 'Move to…'), 'Move');
    });
  });

  it('keeps chairs from being changed, though they can still be looked at', () => {
    const { emit } = renderScene({ tab: 'agenda' }, false);
    fireEvent.click(button('Manage chairs'));
    const dialog = within(screen.getByRole('dialog', { name: 'Chairs' }));
    const remove = dialog.getByRole('button', { name: 'Remove chair bob' });
    expectUnavailable(remove, DO);
    fireEvent.click(remove);
    expectExplained(DO);
    expect(dialog.getByText(DO, { selector: 'p' })).toBeInTheDocument();
    expect(emit).not.toHaveBeenCalled();
  });

  it('keeps a new chair’s name, and the focus in its field, to add later', () => {
    const { emit, setConnected } = renderScene({ tab: 'agenda' });
    fireEvent.click(button('Manage chairs'));
    const field = screen.getByRole('combobox', { name: 'New chair username' });
    act(() => field.focus());
    fireEvent.change(field, { target: { value: 'carol' } });
    setConnected(false);
    expect(field).toHaveFocus();
    expect(field).toHaveAccessibleDescription(DO);
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(field).toHaveValue('carol');
    expect(emit).not.toHaveBeenCalled();

    setConnected(true);
    expect(field).not.toHaveAccessibleDescription();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:addChair', { user: { handle: 'carol' } });
    expect(field).toHaveValue('');
  });

  it('keeps a chair’s removal to confirm later', () => {
    const { emit, setConnected } = renderScene({ tab: 'agenda' });
    fireEvent.click(button('Manage chairs'));
    const dialog = within(screen.getByRole('dialog', { name: 'Chairs' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Remove chair bob' }));
    setConnected(false);
    const confirm = dialog.getByRole('button', { name: 'Remove' });
    expectUnavailable(confirm, DO);
    fireEvent.click(confirm);
    expect(emit).not.toHaveBeenCalled();
    setConnected(true);
    fireEvent.click(confirm);
    expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:removeChair', { provider: 'github', accountId: 'bob' });
  });

  it('keeps an agenda’s import from being sent', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      const { setConnected } = renderScene({ tab: 'agenda' });
      fireEvent.click(menuItem('More ways to add', 'Import from URL…'));
      fireEvent.change(screen.getByLabelText('Agenda markdown URL'), {
        target: { value: 'https://github.com/tc39/agendas/blob/main/2026/03.md' },
      });
      setConnected(false);
      fetch.mockClear();
      fireEvent.click(button('Import'));
      expectExplained(DO);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps what was chosen from an agenda from being added', async () => {
    const entries = [{ type: 'topic', name: 'Imported' }];
    const fetch = vi.fn(async (endpoint: string) => Response.json(endpoint.includes('/log') ? [] : { entries }));
    vi.stubGlobal('fetch', fetch);
    try {
      const { setConnected } = renderScene({ tab: 'agenda' });
      fireEvent.change(screen.getByLabelText('Agenda file'), { target: { files: [new File(['[]'], 'agenda.json')] } });
      const add = await screen.findByRole('button', { name: 'Add 1 item' });
      setConnected(false);
      fetch.mockClear();
      expectUnavailable(add, ADD);
      fireEvent.click(add);
      expect(fetch).not.toHaveBeenCalled();
      setConnected(true);
      expectAvailable(add);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps an agenda file from being sent, when it is chosen after the connection has gone', () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      const { setConnected } = renderScene({ tab: 'agenda' });
      setConnected(false);
      fetch.mockClear();
      fireEvent.change(screen.getByLabelText('Agenda file'), { target: { files: [new File(['[]'], 'agenda.json')] } });
      expect(screen.getByRole('alert')).toHaveTextContent(DO);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
