import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import type {
  ActivePoll,
  AgendaItem,
  CurrentContext,
  MeetingState,
  PollRequest,
  QueueEntryType,
  Session,
  User,
} from '@tcq/shared';
import { asUserKey, continuationNameError, MAX_AGENDA_ENTRIES, MAX_AGENDA_ITEM_NAME_LENGTH } from '@tcq/shared';
import { MeetingBody } from './MeetingBody.js';
import type { AgendaBesideState } from '../hooks/useAgendaBeside.js';
import { DEBOUNCE_MS } from '../hooks/useActionPause.js';
import { UNDO_TOAST_MS, useNextSpeaker } from '../hooks/useNextSpeaker.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { TABS, TAB_LABELS, type Tab } from '../lib/meetingTabs.js';
import { AGENDA_FULL } from '../lib/unavailable.js';
import { makeMeeting as buildMeeting, makePoll, pausedAfter, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { matchPhone } from '../test/matchPhone.js';
import { answeringSocket, createMockSocket } from '../test/mockSocket.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { expectAvailable, expectExplained, expectUnavailable } from '../test/availability.js';

const chairUser: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};

const otherUser: User = {
  provider: 'github',
  accountId: 'bob',
  handle: 'bob',
  name: 'Bob',
  organisation: 'Corp',
  avatarUrl: 'https://github.com/bob.png?size=80',
};

/** A meeting under way on the first of 2 agenda items, with an entry of Bob's queued. */
function makeMeeting(overrides?: Partial<MeetingState>): MeetingState {
  return buildMeeting(
    {
      agenda: [
        { kind: 'item', id: 'item-1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: 'item-2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: RUNNING_CURRENT,
      queue: {
        entries: { q1: { id: 'q1', type: 'topic', topic: 'Bob’s point', userId: 'github:bob' } },
        orderedIds: ['q1'],
        closed: false,
      },
      ...overrides,
    },
    { users: { 'github:alice': chairUser, 'github:bob': otherUser }, chairIds: ['github:alice'] },
  );
}

/** A running poll with 2 options. */
const poll = makePoll({
  options: [
    { id: 'yes', emoji: '👍', label: 'Yes' },
    { id: 'no', emoji: '👎', label: 'No' },
  ],
  startChairId: asUserKey('github:alice'),
});

/** A pending poll request of Carol's, which arriving changes the Queue tab's layout. */
const carolsRequest: PollRequest = {
  id: 'r1',
  requesterId: asUserKey('github:carol'),
  topic: 'Temp check',
  multiSelect: true,
  options: [
    { id: 'a', emoji: '👍', label: 'Yes' },
    { id: 'b', emoji: '👎', label: 'No' },
  ],
  requestedAt: '2026-01-01T00:00:00.000Z',
};

interface BodyProps {
  /** The tab open at first, which the body may switch as the page would. */
  tab: Tab;
  presenting?: boolean;
  agendaBeside?: AgendaBesideState;
  onAddEntry?: (type: QueueEntryType) => void;
}

/** The meeting's tabs and footer, holding the open tab as the meeting page does. */
function Body({ tab, presenting = false, agendaBeside, onAddEntry = () => {} }: BodyProps) {
  const [activeTab, setActiveTab] = useState(tab);
  return (
    <MeetingBody
      activeTab={activeTab}
      onTabChange={setActiveTab}
      presenting={presenting}
      agendaBeside={agendaBeside}
      nextSpeaker={useNextSpeaker()}
      onAddEntry={onAddEntry}
      onRaisePointOfOrder={() => {}}
      onSavedTopic={() => {}}
    />
  );
}

/** `meeting` as `user` sees it, as an element that `rerender` can update. */
function scene(
  meeting: MeetingState,
  {
    user = chairUser,
    socket = null,
    closedPoll,
    connected,
    ...body
  }: BodyProps & { user?: User; socket?: TypedSocket | null; closedPoll?: ActivePoll; connected?: boolean },
) {
  return (
    <TestMeetingProvider meeting={meeting} user={user} closedPoll={closedPoll} connected={connected}>
      <PreferencesProvider>
        <SocketContext value={socket}>
          <Body {...body} />
        </SocketContext>
      </PreferencesProvider>
    </TestMeetingProvider>
  );
}

/** The tab on show: role queries leave out the hidden ones. */
const openTab = () => screen.getByRole('tabpanel');
const entryButtons = () => screen.getByRole('group', { name: 'Queue entry types' });
const chairDock = () => screen.getByRole('region', { name: 'Chair controls' });
const follows = (earlier: Element, later: Element) =>
  Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);

afterEach(() => {
  vi.useRealTimers();
});

describe('MeetingBody footer', () => {
  it.each(TABS)('gives a chair the entry buttons, then the chair dock, below the %s tab', (tab) => {
    render(scene(makeMeeting(), { tab }));
    expect(openTab()).toHaveAccessibleName(TAB_LABELS[tab]);
    expect(follows(openTab(), entryButtons())).toBe(true);
    expect(follows(entryButtons(), chairDock())).toBe(true);
  });

  it.each(TABS)('gives a participant the entry buttons, without the chair dock, below the %s tab', (tab) => {
    render(scene(makeMeeting(), { tab, user: otherUser }));
    expect(follows(openTab(), entryButtons())).toBe(true);
    expect(screen.queryByRole('region', { name: 'Chair controls' })).not.toBeInTheDocument();
  });

  it.each(TABS)('leaves the entry buttons and the chair dock out of presentation mode on the %s tab', (tab) => {
    render(scene(makeMeeting(), { tab, presenting: true }));
    expect(screen.queryByRole('group', { name: 'Queue entry types' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Chair controls' })).not.toBeInTheDocument();
  });

  it('adds an entry from another tab, leaving it to the page to show the Queue tab', () => {
    const onAddEntry = vi.fn();
    render(scene(makeMeeting(), { tab: 'log', user: otherUser, onAddEntry }));
    fireEvent.click(within(entryButtons()).getByRole('button', { name: 'New Topic' }));
    expect(onAddEntry).toHaveBeenCalledWith('topic');
  });

  it('calls the next speaker from the Agenda tab without leaving it', () => {
    const harness = createMockSocket();
    render(scene(makeMeeting(), { tab: 'agenda', socket: harness.socket }));

    fireEvent.click(within(chairDock()).getByRole('button', { name: 'Next speaker' }));
    expect(harness.emitted.map((e) => e.event)).toContain('queue:next');
    expect(openTab()).toHaveAccessibleName('Agenda');
  });

  it('confirms the next agenda item over the Log tab, without leaving it', () => {
    const { container } = render(scene(makeMeeting(), { tab: 'log' }));

    fireEvent.click(within(chairDock()).getByRole('button', { name: 'Next agenda item' }));
    expect(container.querySelector('dialog[aria-label="Confirm agenda advancement"]')).toHaveAttribute('open');
    expect(openTab()).toHaveAccessibleName('Log');
  });

  it('holds Next agenda item for a moment when a different entry comes to the front, but not its dialog', () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const socket = answeringSocket(emit);
    const { container, rerender } = render(scene(makeMeeting(), { tab: 'log', socket }));
    const step = within(chairDock()).getByRole('button', { name: 'Next agenda item' });

    // Bob's Clarifying Question goes ahead of their topic.
    const question = { id: 'q2', type: 'question' as const, topic: 'Which one?', userId: asUserKey('github:bob') };
    const { queue } = makeMeeting();
    const asked = { ...queue, entries: { ...queue.entries, q2: question }, orderedIds: ['q2', 'q1'] };
    rerender(scene(makeMeeting({ queue: asked }), { tab: 'log', socket }));
    act(() => vi.advanceTimersByTime(0));
    expectUnavailable(step, 'The queue just changed. Try again in a moment.');
    act(() => vi.advanceTimersByTime(2000));
    expectAvailable(step);

    // The dialog shows the queue as it stands, so a change behind it, here
    // Bob withdrawing the question, doesn't hold its confirmation.
    fireEvent.click(step);
    const dialog = container.querySelector<HTMLDialogElement>('dialog[aria-label="Confirm agenda advancement"]')!;
    rerender(scene(makeMeeting(), { tab: 'log', socket }));
    act(() => vi.advanceTimersByTime(0));
    expectUnavailable(step);
    expect(within(dialog).getByRole('button', { name: 'Advance' })).toBeEnabled();
    fireEvent.keyDown(within(dialog).getByLabelText('Conclusion (optional)'), { key: 'Enter', ctrlKey: true });
    expect(emit.mock.calls.filter(([event]) => event === 'meeting:nextAgendaItem')).toHaveLength(1);
  });

  describe('the conclusion in the next agenda item’s dialog', () => {
    const dialog = () => screen.getByRole('dialog', { name: 'Confirm agenda advancement' });
    const field = () => within(dialog()).getByLabelText('Conclusion (optional)');
    const open = (name = 'Next agenda item') => fireEvent.click(within(chairDock()).getByRole('button', { name }));
    const cancel = () => fireEvent.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    /** The meeting, with the current item's conclusion from the last time it was current. */
    const concluded = (conclusion?: string) => {
      const meeting = makeMeeting();
      const { agendaItemId } = meeting.current;
      return {
        ...meeting,
        agenda: meeting.agenda.map((entry) => (entry.id === agendaItemId ? { ...entry, conclusion } : entry)),
      };
    };

    it('can be changed later, as the dialog says, even on the last item', () => {
      const meeting = makeMeeting();
      const last = meeting.agenda.filter((entry) => entry.id === meeting.current.agendaItemId);
      render(scene({ ...meeting, agenda: last }, { tab: 'queue' }));
      open('Conclude meeting');
      expect(field()).toHaveAccessibleDescription('You can add or change this later, in the Log.');
    });

    // An item can become current again, and its conclusion be corrected in the
    // Log meanwhile. Advancing would otherwise put the mistake back.
    it('follows a correction, whether the dialog is closed or open, until the chair has changed it', () => {
      const { rerender } = render(scene(concluded('June'), { tab: 'queue' }));
      open();
      expect(field()).toHaveValue('June');
      cancel();
      rerender(scene(concluded('July'), { tab: 'queue' }));
      open();
      expect(field()).toHaveValue('July');
      rerender(scene(concluded('August'), { tab: 'queue' }));
      expect(field()).toHaveValue('August');

      fireEvent.change(field(), { target: { value: 'No freeze' } });
      rerender(scene(concluded('September'), { tab: 'queue' }));
      expect(field()).toHaveValue('No freeze');
    });
  });

  it('keeps keyboard focus in the lead of the chair dock as the meeting starts, where a second press does nothing', () => {
    const emit = vi.fn();
    const socket = answeringSocket(emit);
    const empty = { entries: {}, orderedIds: [], closed: false };
    const { rerender } = render(
      scene(makeMeeting({ current: { topicSpeakers: [] }, queue: empty }), { tab: 'queue', socket }),
    );
    const start = within(chairDock()).getByRole('button', { name: 'Start meeting' });
    start.focus();
    fireEvent.click(start);
    const dialog = screen.getByRole('dialog', { name: 'Start meeting' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Start meeting' }));
    expect(emit.mock.calls.map(([event]) => event)).toContain('meeting:nextAgendaItem');
    // As the dialog closes, the browser gives the focus back to what had it, which jsdom doesn't.
    expect(dialog).not.toHaveAttribute('open');
    start.focus();

    // The server starts the meeting with an empty queue.
    rerender(scene(makeMeeting({ queue: empty }), { tab: 'queue', socket }));
    const nextSpeaker = within(chairDock()).getByRole('button', { name: 'Next speaker' });
    expect(nextSpeaker).toHaveFocus();
    fireEvent.click(nextSpeaker);
    expect(emit.mock.calls.map(([event]) => event)).not.toContain('queue:next');
  });

  it('opens Create poll over the Agenda tab, without leaving it', async () => {
    render(scene(makeMeeting(), { tab: 'agenda' }));

    fireEvent.click(within(chairDock()).getByRole('button', { name: 'Create poll' }));
    expect(await screen.findByRole('heading', { name: 'Create poll' })).toHaveFocus();
    expect(openTab()).toHaveAccessibleName('Agenda');
  });

  it('opens Request poll over the Log tab for a participant, without leaving it', async () => {
    render(scene(makeMeeting(), { tab: 'log', user: otherUser }));

    fireEvent.click(within(entryButtons()).getByRole('button', { name: 'Request poll' }));
    expect(await screen.findByRole('heading', { name: 'Request poll' })).toHaveFocus();
    expect(openTab()).toHaveAccessibleName('Log');
  });

  it('opens the Queue tab for Restore queue, with its paste box focused', () => {
    render(scene(makeMeeting(), { tab: 'agenda' }));

    fireEvent.click(within(chairDock()).getByRole('button', { name: 'Queue: open' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore queue' }));
    expect(openTab()).toHaveAccessibleName('Queue');
    expect(screen.getByLabelText(/Queue entries/)).toHaveFocus();
  });
});

describe('MeetingBody speaker strip', () => {
  /** `current` while Bob has the floor, 95 seconds into a turn. */
  const bobSpeaking = (current: CurrentContext = RUNNING_CURRENT, type: QueueEntryType = 'topic'): CurrentContext => {
    const turn = {
      type,
      topic: 'Bob’s [point](https://example.com)',
      userId: asUserKey('github:bob'),
      startTime: new Date(Date.now() - 95_000).toISOString(),
    };
    return { ...current, speaker: { ...turn, id: 'q1', source: 'queue' }, topicSpeakers: [turn] };
  };
  const noQueue = { entries: {}, orderedIds: [], closed: false };
  const strip = () => screen.queryByRole('region', { name: 'Speaking' });
  /** Matches what marks a strip as about the viewer's own turn, whose colours e2e/contrast.spec.ts checks. */
  const OWN_TURN = '[data-own-turn]';

  let savedHash: string;
  beforeEach(() => {
    savedHash = window.location.hash;
  });
  afterEach(() => {
    window.location.hash = savedHash;
  });

  describe.each(['agenda', 'log', 'help'] as const)('on the %s tab', (tab) => {
    it('says who is speaking, on what, and for how long, above the tab', () => {
      render(scene(makeMeeting({ current: bobSpeaking() }), { tab }));
      // The page's clock ticks once a second, so it may be a second behind.
      expect(strip()).toHaveTextContent(/^Bob \(Corp\)\s*Bob’s point\s*1:3\d\s*Queue →$/);
      expect(follows(strip()!, openTab())).toBe(true);
      // Outside the page's scroller, so that it stays as the tab scrolls.
      expect(screen.getByRole('main')).not.toContainElement(strip());
    });

    it('opens the Queue tab, wherever it is pressed, through the one link in it', async () => {
      render(scene(makeMeeting({ current: bobSpeaking() }), { tab }));
      const link = within(strip()!).getByRole('link', { name: 'Queue' });
      expect(link).toHaveAttribute('href', '#queue');
      expect(strip()!.querySelectorAll('a, button, [tabindex]')).toHaveLength(1);

      for (const pressed of [within(strip()!).getByText('Bob'), within(strip()!).getByText('Bob’s point'), link]) {
        window.location.hash = `#${tab}`;
        fireEvent.click(pressed);
        await waitFor(() => expect(window.location.hash).toBe('#queue'));
      }
    });

    it('shows that the speaker’s topic is still being typed, in place of its default text', () => {
      const current = bobSpeaking();
      render(scene(makeMeeting({ current: { ...current, speaker: { ...current.speaker!, pending: true } } }), { tab }));
      expect(within(strip()!).getByRole('status', { name: 'Composing topic' })).toBeInTheDocument();
      expect(strip()).not.toHaveTextContent('Bob’s point');
    });

    it('tells the speaker that it is their turn, and only them', () => {
      const { unmount } = render(scene(makeMeeting({ current: bobSpeaking() }), { tab, user: otherUser }));
      const ownStrip = screen.getByRole('region', { name: 'You’re speaking' });
      expect(ownStrip).toHaveTextContent(/^Bob \(Corp\)\s*Bob’s point/);
      expect(ownStrip.querySelector(OWN_TURN)).toBeInTheDocument();
      expect(strip()).toBeNull();
      unmount();

      render(scene(makeMeeting({ current: bobSpeaking() }), { tab }));
      expect(strip()!.querySelector(OWN_TURN)).toBeNull();
    });

    it('shows a called EOM entry as a message, with its label in place of a clock', () => {
      const current = bobSpeaking();
      const eomTurn = {
        ...current,
        speaker: { ...current.speaker!, eom: true },
        topicSpeakers: current.topicSpeakers.map((turn) => ({ ...turn, eom: true })),
      };
      const { unmount } = render(scene(makeMeeting({ current: eomTurn }), { tab }));
      expect(screen.getByRole('region', { name: 'Message from' })).toHaveTextContent(
        /^Bob \(Corp\)\s*EOM\s*Bob’s point\s*Queue →$/,
      );
      expect(strip()).toBeNull();
      unmount();

      render(scene(makeMeeting({ current: eomTurn }), { tab, user: otherUser }));
      const ownStrip = screen.getByRole('region', { name: 'Your message' });
      expect(ownStrip.querySelector(OWN_TURN)).toBeInTheDocument();
    });

    it('is there only while somebody has the floor', () => {
      const { rerender } = render(scene(makeMeeting(), { tab }));
      expect(strip()).toBeNull();

      rerender(scene(makeMeeting({ current: bobSpeaking() }), { tab }));
      expect(strip()).toBeInTheDocument();

      rerender(scene(makeMeeting(), { tab }));
      expect(strip()).toBeNull();
    });

    it('isn’t there before the meeting starts or after it concludes', () => {
      const notStarted = { topicSpeakers: [] };
      const { rerender } = render(scene(makeMeeting({ current: notStarted, queue: noQueue }), { tab }));
      expect(strip()).toBeNull();

      const concluded = { topicSpeakers: [], startedAt: '2026-01-01T00:00:00.000Z' };
      rerender(scene(makeMeeting({ current: concluded, queue: noQueue }), { tab }));
      expect(strip()).toBeNull();
    });

    it('is there on a phone too', () => {
      const restorePhone = matchPhone(true);
      try {
        render(scene(makeMeeting({ current: bobSpeaking() }), { tab }));
        expect(strip()).toHaveTextContent('Bob’s point');
      } finally {
        restorePhone();
      }
    });

    it('is left out of presentation mode', () => {
      render(scene(makeMeeting({ current: bobSpeaking() }), { tab, presenting: true }));
      expect(strip()).toBeNull();
    });
  });

  it('is left to the now card on the Queue tab', () => {
    render(scene(makeMeeting({ current: bobSpeaking() }), { tab: 'queue' }));
    expect(openTab()).toContainElement(strip());
  });
});

describe('MeetingBody leaving a tab with something typed in it', () => {
  /** The Agenda tab, with a button for each tab, as the page's bars have. */
  function Tabs() {
    const [activeTab, setActiveTab] = useState<Tab>('agenda');
    return (
      <>
        {TABS.map((tab) => (
          <button key={tab} onClick={() => setActiveTab(tab)}>{`Switch to ${tab}`}</button>
        ))}
        <MeetingBody
          activeTab={activeTab}
          onTabChange={setActiveTab}
          presenting={false}
          nextSpeaker={useNextSpeaker()}
          onAddEntry={() => {}}
          onRaisePointOfOrder={() => {}}
          onSavedTopic={() => {}}
        />
      </>
    );
  }
  const switchTo = (tab: Tab) => fireEvent.click(screen.getByRole('button', { name: `Switch to ${tab}` }));
  const renderTabs = (meeting: MeetingState) =>
    render(
      <TestMeetingProvider meeting={meeting} user={chairUser}>
        <PreferencesProvider>
          <Tabs />
        </PreferencesProvider>
      </TestMeetingProvider>,
    );

  it('keeps a new agenda item as it was typed', () => {
    renderTabs(makeMeeting());
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    fireEvent.change(screen.getByLabelText('Agenda item name'), { target: { value: 'Half a na' } });
    fireEvent.change(screen.getByLabelText('Estimate'), { target: { value: '25' } });

    switchTo('queue');
    expect(openTab()).toHaveAccessibleName('Queue');
    switchTo('agenda');
    expect(screen.getByLabelText('Agenda item name')).toHaveValue('Half a na');
    expect(screen.getByLabelText('Estimate')).toHaveValue(25);
  });

  it('keeps the address of an agenda to import', () => {
    renderTabs(makeMeeting());
    fireEvent.click(screen.getByRole('button', { name: 'More ways to add' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Import from URL…' }));
    fireEvent.change(screen.getByRole('textbox', { name: /url/i }), { target: { value: 'https://example.com/a.md' } });
    switchTo('log');
    switchTo('agenda');
    expect(screen.getByRole('textbox', { name: /url/i })).toHaveValue('https://example.com/a.md');
  });

  it('keeps the topic of a new queue entry', () => {
    const meeting = makeMeeting();
    meeting.queue.entries.q2 = { id: 'q2', type: 'topic', topic: 'New topic', userId: 'github:alice', pending: true };
    meeting.queue.orderedIds.push('q2');
    renderTabs(meeting);
    switchTo('queue');
    fireEvent.change(screen.getByLabelText('Topic description'), { target: { value: 'Half a tho' } });
    switchTo('help');
    switchTo('queue');
    expect(screen.getByLabelText('Topic description')).toHaveValue('Half a tho');
  });

  // A modal that nobody could see would still hold the rest of the page.
  it('keeps a saved queue as it was edited, with its dialog closed until the tab is back', async () => {
    renderTabs(makeMeeting());
    fireEvent.click(screen.getByRole('button', { name: 'Actions for Second' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Add saved queue…' }));
    const field = () => screen.getByRole('textbox', { name: 'Queue entries, 1 per line' });
    fireEvent.change(field(), { target: { value: 'Reply: Half a tho' } });

    // As by going back, since the tabs themselves are out of reach.
    switchTo('log');
    expect(document.querySelector('dialog[open]')).toBeNull();
    // The browser reports having closed it a moment later.
    await act(async () => {});
    switchTo('agenda');
    expect(field()).toHaveValue('Reply: Half a tho');
  });

  it('keeps what was ticked of an agenda to import, with its dialog closed until the tab is back', async () => {
    const entries = [
      { type: 'topic', name: 'Wanted' },
      { type: 'topic', name: 'Unwanted' },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (endpoint: string) => Response.json(endpoint.includes('/log') ? [] : { entries })),
    );
    try {
      renderTabs(makeMeeting());
      const file = new File([JSON.stringify(entries)], 'agenda.json', { type: 'application/json' });
      fireEvent.change(screen.getByLabelText('Agenda file'), { target: { files: [file] } });
      fireEvent.click(await screen.findByRole('checkbox', { name: 'Unwanted' }));

      switchTo('log');
      expect(document.querySelector('dialog[open]')).toBeNull();
      await act(async () => {});
      switchTo('agenda');
      expect(screen.getByRole('checkbox', { name: 'Wanted' })).toBeChecked();
      expect(screen.getByRole('checkbox', { name: 'Unwanted' })).not.toBeChecked();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('renders nothing for a tab left with no form open', () => {
    renderTabs(makeMeeting());
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    switchTo('log');
    expect(document.getElementById('panel-agenda')).toBeEmptyDOMElement();
  });
});

describe('MeetingBody tab that fails to render', () => {
  it('shows why in its place, keeps the rest of the meeting, and recovers once the cause is gone', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // No date is this far from now, so working out when the item ends throws.
    const endless = makeMeeting({ current: { ...RUNNING_CURRENT, agendaItemStartTime: '2026-01-01T00:00:00.000Z' } });
    (endless.agenda[0] as AgendaItem).durationMs = 1e20;
    const { rerender } = render(scene(endless, { tab: 'queue' }));

    expect(openTab()).toHaveAccessibleName('Queue');
    expect(within(openTab()).getByRole('alert')).toHaveTextContent('This tab can’t be shown');
    expect(entryButtons()).toBeVisible();
    expect(chairDock()).toBeVisible();

    rerender(scene(makeMeeting(), { tab: 'queue' }));
    expect(within(openTab()).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(openTab()).getByText('Bob’s point')).toBeVisible();
    vi.restoreAllMocks();
  });
});

describe('MeetingBody running poll', () => {
  let restorePhone: (() => void) | undefined;
  afterEach(() => {
    restorePhone?.();
    restorePhone = undefined;
  });

  const card = () => screen.queryByRole('region', { name: 'Active poll' });
  const bar = () => screen.queryByRole('region', { name: 'Poll' });
  const pollDialog = () => screen.queryByRole<HTMLDialogElement>('dialog', { name: 'Active poll' });

  it.each(TABS)('opens as a card over the %s tab as it starts, leaving the page in use', (tab) => {
    const body = { tab, user: otherUser };
    const { container, rerender } = render(scene(makeMeeting(), body));
    expect(card()).not.toBeInTheDocument();
    const topicButton = within(entryButtons()).getByRole('button', { name: 'New Topic' });
    topicButton.focus();

    rerender(scene(makeMeeting({ poll }), body));
    expect(within(card()!).getByRole('button', { name: 'Yes: 0' })).toBeVisible();
    // An open dialog would block the page, and the keyboard shortcuts with it.
    expect(container.querySelector('dialog[open]')).toBeNull();
    expect(topicButton).toHaveFocus();
    expect(openTab()).toHaveAccessibleName(TAB_LABELS[tab]);
    expect(follows(openTab(), card()!)).toBe(true);
    expect(follows(card()!, entryButtons())).toBe(true);
  });

  it('is announced as it starts, by its question if it has one', () => {
    // After the points of order's, which is above the tabs.
    const announcement = () => screen.getAllByRole('status')[1];
    const { rerender } = render(scene(makeMeeting(), { tab: 'log' }));
    expect(announcement()).toBeEmptyDOMElement();
    rerender(scene(makeMeeting({ poll: { ...poll, topic: 'Advance to **Stage 4**?' } }), { tab: 'log' }));
    expect(announcement()).toHaveTextContent('Poll started: Advance to Stage 4?');
    rerender(scene(makeMeeting({ poll }), { tab: 'log' }));
    expect(announcement()).toHaveTextContent(/^Poll started$/);
  });

  it('isn’t announced again as it is brought back', () => {
    render(scene(makeMeeting({ poll }), { tab: 'log', user: otherUser }));
    // A live region announces whatever changes in it.
    const changes = new MutationObserver(() => {});
    changes.observe(screen.getByText('Poll started'), { childList: true, characterData: true, subtree: true });
    fireEvent.click(within(card()!).getByRole('button', { name: 'Hide' }));
    fireEvent.click(within(bar()!).getByRole('button', { name: 'Vote' }));
    expect(card()).toBeInTheDocument();
    expect(changes.takeRecords()).toEqual([]);
    changes.disconnect();
  });

  it('gives way to its bar once hidden, and Vote brings it back in the bar’s place', () => {
    render(scene(makeMeeting({ poll }), { tab: 'log', user: otherUser }));
    expect(bar()).not.toBeInTheDocument();

    // From the keyboard, each button that goes hands its focus to what replaces it.
    const hide = within(card()!).getByRole('button', { name: 'Hide' });
    hide.focus();
    fireEvent.click(hide);
    expect(card()).not.toBeInTheDocument();
    expect(follows(openTab(), bar()!)).toBe(true);
    const vote = within(bar()!).getByRole('button', { name: 'Vote' });
    expect(vote).toHaveFocus();

    fireEvent.click(vote);
    expect(bar()).not.toBeInTheDocument();
    expect(within(card()!).getByRole('heading', { name: 'Poll' })).toHaveFocus();
    expect(openTab()).toHaveAccessibleName('Log');
  });

  it.each([
    ['on a phone', true, false],
    ['in presentation mode', false, true],
  ])('%s, is a dialog over its bar, which brings it back once hidden', (_layout, phone, presenting) => {
    restorePhone = matchPhone(phone);
    render(scene(makeMeeting({ poll }), { tab: 'log', user: otherUser, presenting }));
    expect(card()).not.toBeInTheDocument();
    const dialog = pollDialog()!;
    expect(dialog.open).toBe(true);
    expect(within(dialog).getByRole('heading', { name: 'Poll' })).toHaveFocus();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Hide' }));
    expect(dialog.open).toBe(false);
    expect(follows(openTab(), bar()!)).toBe(true);

    fireEvent.click(within(bar()!).getByRole('button', { name: 'Vote' }));
    expect(dialog.open).toBe(true);
    expect(openTab()).toHaveAccessibleName('Log');
  });

  it('turns from a card into a dialog, and back, as presentation mode starts and ends', () => {
    const { rerender } = render(scene(makeMeeting({ poll }), { tab: 'queue' }));
    rerender(scene(makeMeeting({ poll }), { tab: 'queue', presenting: true }));
    expect(pollDialog()!.open).toBe(true);
    expect(card()).not.toBeInTheDocument();
    rerender(scene(makeMeeting({ poll }), { tab: 'queue' }));
    expect(card()).toBeInTheDocument();
    expect(pollDialog()).not.toBeInTheDocument();
  });
});

describe('MeetingBody poll as it opens', () => {
  const JUST_OPENED = 'The poll just opened. You can vote in a moment.';
  const option = () => screen.getByRole('button', { name: 'Yes: 0' });
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const votes = (emit: ReturnType<typeof vi.fn>) => emit.mock.calls.filter(([event]) => event === 'poll:react');

  let emit: ReturnType<typeof vi.fn>;
  let body: { tab: Tab; user: User; socket: TypedSocket };
  beforeEach(() => {
    vi.useFakeTimers();
    emit = vi.fn();
    body = { tab: 'queue', user: otherUser, socket: { emit, on: vi.fn(), off: vi.fn() } as unknown as TypedSocket };
  });

  it('ignores votes for a moment, saying why, as they may have been meant for what it covers', () => {
    const { rerender } = render(scene(makeMeeting(), body));
    rerender(scene(makeMeeting({ poll }), body));
    expectUnavailable(option(), JUST_OPENED);
    expect(screen.getByText(/You can vote in a moment$/)).toBeVisible();
    // The card's one line has no room for both.
    expect(screen.queryByText('choose any that apply')).not.toBeInTheDocument();
    fireEvent.click(option());
    expectExplained(JUST_OPENED);
    expect(votes(emit)).toEqual([]);

    wait(1999);
    expectUnavailable(option());
    wait(1);
    expectAvailable(option());
    expect(screen.queryByText(/You can vote in a moment$/)).not.toBeInTheDocument();
    expect(screen.getByText('choose any that apply')).toBeVisible();
    fireEvent.click(option());
    expect(votes(emit)).toEqual([['poll:react', { optionId: 'yes', reacted: true }]]);
  });

  it('does so as the page loads during a poll, and for each new poll, but not as votes arrive', () => {
    const { rerender } = render(scene(makeMeeting({ poll }), body));
    expectUnavailable(option());
    wait(2000);
    expectAvailable(option());

    const reactions = [{ optionId: 'no', userId: asUserKey('github:alice') }];
    rerender(scene(makeMeeting({ poll: { ...poll, reactions } }), body));
    expectAvailable(option());

    rerender(scene(makeMeeting({ poll: { ...poll, startTime: '2026-01-01T00:05:00.000Z' } }), body));
    expectUnavailable(option());
  });

  it('can be hidden at once, and takes votes at once when its own viewer brings it back', () => {
    render(scene(makeMeeting({ poll }), body));
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByRole('region', { name: 'Active poll' })).not.toBeInTheDocument();
    wait(2000);
    fireEvent.click(screen.getByRole('button', { name: 'Vote' }));
    expectAvailable(option());
  });
});

describe('MeetingBody poll once it has closed', () => {
  let restorePhone: (() => void) | undefined;
  afterEach(() => {
    restorePhone?.();
    restorePhone = undefined;
  });

  const result = () => screen.queryByRole('region', { name: 'Closed poll' });
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  const body = { tab: 'queue' as Tab, user: otherUser };
  const closed = { ...body, closedPoll: poll };

  /** A meeting whose poll Bob had open when it closed. */
  function closeOpenPoll(options = body) {
    vi.useFakeTimers();
    const view = render(scene(makeMeeting({ poll }), options));
    wait(3000);
    view.rerender(scene(makeMeeting(), { ...options, closedPoll: poll }));
    return view;
  }

  it('stays, with its results, for as long as the chair’s undo toast would, then goes by itself', () => {
    closeOpenPoll();
    expect(screen.queryByRole('region', { name: 'Active poll' })).not.toBeInTheDocument();
    expect(result()).toBeVisible();
    expect(screen.getByText('Poll closed')).toBeInTheDocument();
    expect(result()!.querySelector('.tcq-countdown')).toBeInTheDocument();
    wait(UNDO_TOAST_MS - 1);
    expect(result()).toBeInTheDocument();
    wait(1);
    expect(result()).not.toBeInTheDocument();
  });

  describe('under the pointer', () => {
    const contents = () => screen.getByRole('heading', { name: 'Poll' }).closest('section')!.firstElementChild!;

    it('waits while the pointer moves over it and stays there, then runs out the time it had left', () => {
      closeOpenPoll();
      wait(3000);
      fireEvent.pointerMove(contents());
      expect(result()!.querySelector('.tcq-countdown')).toHaveAttribute('data-paused');
      wait(60_000);
      expect(result()).toBeInTheDocument();

      fireEvent.pointerLeave(contents());
      wait(UNDO_TOAST_MS - 3001);
      expect(result()).toBeInTheDocument();
      wait(1);
      expect(result()).not.toBeInTheDocument();
    });

    // Nearly everyone who votes with a mouse leaves it where they clicked.
    it('doesn’t wait for a pointer that has rested where it was since before the poll closed', () => {
      vi.useFakeTimers();
      const { rerender } = render(scene(makeMeeting({ poll }), body));
      fireEvent.pointerEnter(contents());
      fireEvent.pointerMove(contents());
      rerender(scene(makeMeeting(), closed));
      wait(UNDO_TOAST_MS);
      expect(result()).not.toBeInTheDocument();
    });
  });

  it('counts down undisturbed as the meeting is presented, and as the window narrows to a phone’s width', () => {
    // It opened as its poll did, on 1 January, so this says when it closed.
    const openFor = () => screen.getByText(/^open for/).textContent;
    const dialog = () => screen.queryByRole('dialog', { name: 'Closed poll' });
    const { rerender } = closeOpenPoll();
    const before = openFor();
    wait(2000);
    // Presented while the pointer holds it.
    fireEvent.pointerMove(screen.getByRole('heading', { name: 'Poll' }));
    wait(5000);
    rerender(scene(makeMeeting(), { ...closed, presenting: true }));
    expect(dialog()).toBeVisible();
    expect(openFor()).toBe(before);
    expect(dialog()!.querySelector('.tcq-countdown')).toHaveStyle({ '--countdown-elapsed': '2000ms' });
    wait(3000);
    restorePhone = matchPhone(true);
    rerender(scene(makeMeeting(), closed));
    expect(openFor()).toBe(before);
    wait(UNDO_TOAST_MS - 5001);
    expect(dialog()).toBeVisible();
    wait(1);
    expect(dialog()).not.toBeInTheDocument();
  });

  it('goes by itself even if the focus was on the link of the one before as it was replaced', () => {
    const { rerender } = closeOpenPoll();
    act(() => within(result()!).getByRole('link', { name: 'Log' }).focus());
    expect(result()!.querySelector('.tcq-countdown')).toHaveAttribute('data-paused');
    const next = { ...poll, startTime: '2026-01-01T00:05:00.000Z' };
    rerender(scene(makeMeeting({ poll: next }), body));
    rerender(scene(makeMeeting(), { ...body, closedPoll: next }));
    expect(result()).toBeVisible();
    wait(UNDO_TOAST_MS);
    expect(result()).not.toBeInTheDocument();
  });

  it('counts down undisturbed as the agenda moves on', () => {
    const { rerender } = closeOpenPoll();
    wait(5000);
    const current = { ...RUNNING_CURRENT, agendaItemId: 'item-2' };
    rerender(scene(makeMeeting({ current, queue: { entries: {}, orderedIds: [], closed: false } }), closed));
    expect(result()).toBeVisible();
    wait(UNDO_TOAST_MS - 5001);
    expect(result()).toBeInTheDocument();
    wait(1);
    expect(result()).not.toBeInTheDocument();
  });

  it('can be closed sooner, and gives way to the next poll', () => {
    const { rerender } = closeOpenPoll();
    fireEvent.click(within(result()!).getByRole('button', { name: 'Close' }));
    expect(result()).not.toBeInTheDocument();

    rerender(scene(makeMeeting({ poll: { ...poll, startTime: '2026-01-01T00:05:00.000Z' } }), body));
    expect(screen.getByRole('region', { name: 'Active poll' })).toBeVisible();
  });

  it('isn’t shown to somebody who had hidden the poll', () => {
    const { rerender } = render(scene(makeMeeting({ poll }), body));
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    rerender(scene(makeMeeting(), closed));
    expect(result()).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Poll' })).not.toBeInTheDocument();
  });

  it('keeps focus in the poll when the button that had it goes, and gives it back as the poll does', () => {
    const chair = { tab: 'queue' as Tab, user: chairUser };
    vi.useFakeTimers();
    const { rerender } = render(scene(makeMeeting({ poll }), chair));
    const topicButton = within(entryButtons()).getByRole('button', { name: 'New Topic' });
    topicButton.focus();
    screen.getByRole('button', { name: 'Close poll' }).focus();

    rerender(scene(makeMeeting(), { ...chair, closedPoll: poll }));
    expect(within(result()!).getByRole('heading', { name: 'Poll' })).toHaveFocus();
    // Focus that the page put there doesn't hold the poll open.
    wait(UNDO_TOAST_MS);
    expect(result()).not.toBeInTheDocument();
    expect(topicButton).toHaveFocus();
  });

  it('doesn’t give the focus back once the viewer has taken it out of the poll', () => {
    const chair = { tab: 'queue' as Tab, user: chairUser };
    vi.useFakeTimers();
    const { rerender } = render(scene(makeMeeting({ poll }), chair));
    within(entryButtons()).getByRole('button', { name: 'New Topic' }).focus();
    const close = screen.getByRole('button', { name: 'Close poll' });
    close.focus();
    // As by clicking on an empty part of the page.
    close.blur();
    rerender(scene(makeMeeting(), { ...chair, closedPoll: poll }));
    wait(UNDO_TOAST_MS);
    expect(result()).not.toBeInTheDocument();
    expect(document.body).toHaveFocus();
  });

  it('leaves the focus alone when it was elsewhere', () => {
    vi.useFakeTimers();
    const { rerender } = render(scene(makeMeeting({ poll }), body));
    const topicButton = within(entryButtons()).getByRole('button', { name: 'New Topic' });
    topicButton.focus();
    rerender(scene(makeMeeting(), closed));
    expect(topicButton).toHaveFocus();
    wait(UNDO_TOAST_MS);
    expect(topicButton).toHaveFocus();
  });

  it('opens the Log from its link, closing as it does', () => {
    closeOpenPoll();
    wait(2000);
    fireEvent.click(within(result()!).getByRole('link', { name: /Log/ }));
    expect(openTab()).toHaveAccessibleName('Log');
    expect(openTab()).toHaveFocus();
    expect(result()).not.toBeInTheDocument();
  });

  // The link comes up in the place of Close poll, and, for a participant, of the
  // last option, as the others move up to make room for it.
  it('doesn’t take a press meant for what was there before for one on the Log’s link', () => {
    closeOpenPoll();
    const press = (detail: number) => fireEvent.click(within(result()!).getByRole('link', { name: /Log/ }), { detail });
    press(2);
    expect(document.querySelector('.tcq-reason-hint')).not.toBeInTheDocument();
    press(1);
    expectExplained('The poll just closed. Try again in a moment.');
    expect(openTab()).toHaveAccessibleName('Queue');
    expect(result()).toBeInTheDocument();
  });

  it.each([
    ['on a phone', true, false],
    ['in presentation mode', false, true],
  ])('%s, is the same dialog, which goes by itself too', (_layout, phone, presenting) => {
    restorePhone = matchPhone(phone);
    closeOpenPoll({ ...body, presenting } as typeof body);
    const dialog = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Closed poll' });
    expect(dialog.open).toBe(true);
    expect(within(dialog).getByRole('status')).toHaveTextContent('Poll closed');
    wait(UNDO_TOAST_MS);
    expect(dialog.open).toBe(false);
  });
});

describe('MeetingBody next agenda item during a poll', () => {
  const votes = [
    { optionId: 'no', userId: asUserKey('github:bob') },
    { optionId: 'yes', userId: asUserKey('github:alice') },
    { optionId: 'yes', userId: asUserKey('github:carol') },
  ];
  /** Open the dialog, and return it. */
  function openDialog(meeting: MeetingState) {
    const view = render(scene(meeting, { tab: 'queue' }));
    fireEvent.click(within(chairDock()).getByRole('button', { name: 'Next agenda item' }));
    return { ...view, dialog: within(screen.getByRole('dialog', { name: 'Confirm agenda advancement' })) };
  }

  it('says that the poll will close, and how it stands, as votes arrive', () => {
    const topical = { ...poll, topic: 'Stage **3**?' };
    const { dialog, rerender } = openDialog(makeMeeting({ poll: { ...topical, reactions: votes.slice(0, 1) } }));
    const advance = dialog.getByRole('button', { name: 'Advance' });
    expect(advance).toHaveAccessibleDescription(
      'The poll “Stage 3?” will close, and be kept with First. Votes so far: No 1. 1 entry will be cleared from the queue',
    );
    expect(dialog.getByRole('button', { name: 'Copy results' })).toBeEnabled();

    // The most popular first.
    rerender(scene(makeMeeting({ poll: { ...topical, reactions: votes } }), { tab: 'queue' }));
    expect(advance).toHaveAccessibleDescription(/Votes so far: Yes 2, No 1\./);

    // Another chair stops it.
    rerender(scene(makeMeeting(), { tab: 'queue', closedPoll: topical }));
    expect(advance).toHaveAccessibleDescription('1 entry will be cleared from the queue');
  });

  it('says so of a poll with no question and no votes', () => {
    const { dialog } = openDialog(makeMeeting({ poll, queue: { entries: {}, orderedIds: [], closed: false } }));
    expect(dialog.getByRole('button', { name: 'Advance' })).toHaveAccessibleDescription(
      'The running poll will close, and be kept with First. Nobody has voted.',
    );
  });
});

// -- The dialog that ends an agenda item --

const item = (id: string, name: string, estimate?: number): AgendaItem => ({
  kind: 'item',
  id,
  name,
  presenterIds: [],
  ...(estimate ? { durationMs: estimate * 60_000 } : {}),
});

const dialog = () => within(screen.getByRole('dialog', { name: 'Confirm agenda advancement' }));
const open = (name = 'Next agenda item') =>
  fireEvent.click(within(chairDock()).getByRole('button', { name, hidden: true }));
const press = (name: string) => fireEvent.click(dialog().getByRole('button', { name }));

/** Render `meeting` and open the dialog, taking note of what is sent, with a way to change the meeting. */
function openDialog(meeting: MeetingState, step?: string) {
  const emit = vi.fn();
  const body = { tab: 'queue' as const, socket: answeringSocket(emit) };
  const { rerender } = render(scene(meeting, body));
  open(step);
  return {
    emit,
    update: (next: MeetingState, connected = true) => rerender(scene(next, { ...body, connected })),
  };
}

describe('MeetingBody coming back to an item later', () => {
  const START = Date.parse('2026-01-01T10:00:00.000Z');
  const noQueue = { entries: {}, orderedIds: [], closed: false };
  const morning: Session = { kind: 'session', id: 's1', name: '**Day** 1', capacity: 60 };
  const afternoon: Session = { kind: 'session', id: 's2', name: 'Day 2', capacity: 60 };

  /** A meeting 5 minutes into a 30-minute item, the first of 2 in its session, with a day to follow. */
  const meetingOn = (overrides?: Partial<MeetingState>) =>
    makeMeeting({
      agenda: [morning, item('item-1', 'First', 30), item('item-2', 'Second'), afternoon, item('item-3', 'Third')],
      current: { ...RUNNING_CURRENT, agendaItemStartTime: new Date(START).toISOString() },
      ...overrides,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START + 5 * 60_000);
  });

  const add = () => dialog().queryByRole('button', { name: 'Add continuation…' });

  /** The sessions to choose from, each as everything its label says. */
  const sessions = () => dialog().getAllByRole<HTMLInputElement>('radio');
  const session = (name: RegExp) => dialog().getByRole('radio', { name });
  const estimate = () => dialog().getByRole('spinbutton', { name: 'Estimate in minutes' });
  it('is offered while something is queued, below the warning that the queue will go', () => {
    const { emit } = openDialog(meetingOn());
    expect(dialog().getByText('1 entry will be cleared from the queue')).toBeVisible();
    press('Add continuation…');

    expect(dialog().getByRole('heading', { name: 'Add continuation' })).toHaveFocus();
    expect(dialog().queryByText(/will be cleared/)).not.toBeInTheDocument();
    expect(dialog().getByRole('button', { name: 'Advance' })).toHaveAccessibleDescription(
      'First will end now, and continue in the session you choose. Its 1 queue entry will be saved and restored later.',
    );
    press('Advance');
    expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:nextAgendaItem', {
      currentAgendaItemId: 'item-1',
      conclusion: '',
      continuation: { afterId: 'item-3', duration: 25 },
    });
  });

  it('lists each session with what it goes after there, and the time the session has free once the item ends', () => {
    openDialog(
      meetingOn({
        agenda: [
          morning,
          item('item-1', 'First', 30),
          item('item-2', '`Second`', 20),
          afternoon,
          item('item-3', 'Third', 75),
          { kind: 'session', id: 's3', name: 'Day 3', capacity: 90 },
        ],
      }),
    );
    press('Add continuation…');
    expect(sessions().map((radio) => radio.labels![0].textContent)).toEqual([
      'Day 135m free of 1hAfter Second',
      'Day 215m over 1hAfter Third',
      'Day 31h 30m free of 1h 30mNo items yet',
    ]);
    expect(session(/^Day 2/)).toBeChecked();
  });

  it('goes where, and for as long as, the chair says', () => {
    const { emit } = openDialog(meetingOn());
    press('Add continuation…');
    fireEvent.click(session(/^Day 1/));
    fireEvent.change(estimate(), { target: { value: '' } });
    press('Advance');
    expect(emit.mock.calls[0][1].continuation).toEqual({ afterId: 'item-2' });
  });

  it('is sent nothing about when it isn’t asked for, or the chair goes back, with the conclusion as it was', () => {
    const { emit } = openDialog(meetingOn());
    const conclusion = () => dialog().getByRole('textbox', { name: /^Conclusion/ });
    fireEvent.change(conclusion(), { target: { value: 'Agreed' } });
    press('Add continuation…');
    press('Back');
    expect(conclusion()).toHaveFocus();
    press('Advance');
    expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:nextAgendaItem', {
      currentAgendaItemId: 'item-1',
      conclusion: 'Agreed',
    });
  });

  it('is offered with nothing queued once 1 minute of the estimate is left, while the dialog is open too', () => {
    openDialog(meetingOn({ queue: noQueue }));
    expect(add()).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(24 * 60_000 + 15_000));
    press('Add continuation…');
    expect(dialog().queryByText(/saved and restored/)).not.toBeInTheDocument();
    expect(estimate()).toHaveValue(15);
  });

  it('stays while the dialog is open, though the queue empties, but not for the next time it opens', () => {
    const { update } = openDialog(meetingOn());
    update(meetingOn({ queue: noQueue }));
    expect(add()).toBeInTheDocument();

    press('Cancel');
    act(() => vi.advanceTimersByTime(1000));
    open();
    expect(add()).not.toBeInTheDocument();
  });

  // Its contents stay mounted while it closes, for its exit animation.
  it('opens afresh even when the dialog was closed only a moment before', () => {
    const { update } = openDialog(meetingOn());
    update(meetingOn({ queue: noQueue }));
    press('Cancel');
    open();
    expect(add()).not.toBeInTheDocument();

    update(meetingOn());
    press('Add continuation…');
    // As a click outside it does.
    act(() => screen.getByRole<HTMLDialogElement>('dialog', { name: 'Confirm agenda advancement' }).close());
    open();
    expect(dialog().getByRole('heading')).toHaveTextContent('Next agenda item');
    expect(dialog().getByRole('textbox', { name: /^Conclusion/ })).toHaveFocus();
  });

  it('keeps what the chair chose when the dialog is closed and opened again, for the same item', () => {
    const { update } = openDialog(meetingOn());
    press('Add continuation…');
    fireEvent.click(session(/^Day 1/));
    fireEvent.change(estimate(), { target: { value: '40' } });
    press('Back');
    press('Cancel');
    act(() => vi.advanceTimersByTime(1000));

    // Though nothing would have it offered now.
    update(meetingOn({ queue: noQueue }));
    open();
    press('Add continuation…');
    expect(session(/^Day 1/)).toBeChecked();
    expect(estimate()).toHaveValue(40);
    press('Back');
    press('Cancel');
    act(() => vi.advanceTimersByTime(1000));

    const { current } = meetingOn();
    update(meetingOn({ current: { ...current, agendaItemId: 'item-2' } }));
    open('Conclude session');
    press('Add continuation…');
    expect(estimate()).toHaveValue(15);
  });

  it('stays on the first step once nowhere was left to add it, even when there is somewhere again', () => {
    const { update } = openDialog(meetingOn());
    press('Add continuation…');
    const lastItem = [morning, item('item-1', 'First', 30)];
    update(meetingOn({ agenda: lastItem }));
    const conclusion = dialog().getByRole('textbox', { name: /conclusion/i });

    update(meetingOn());
    expect(conclusion).toBeVisible();
    expect(dialog().queryByRole('heading', { name: 'Add continuation' })).not.toBeInTheDocument();
    press('Add continuation…');
    expect(dialog().getByRole('heading', { name: 'Add continuation' })).toBeVisible();
  });

  it('follows the agenda, going back to the default if the session chosen is deleted', () => {
    const { emit, update } = openDialog(meetingOn());
    press('Add continuation…');
    fireEvent.click(session(/^Day 1/));
    const { agenda } = meetingOn();
    const last = item('item-4', 'Fourth');
    update(meetingOn({ agenda: [...agenda.slice(0, 3), last, ...agenda.slice(3)] }));
    expect(session(/^Day 1.*After Fourth/)).toBeChecked();
    update(meetingOn({ agenda: [...agenda.slice(1), last] }));
    expect(session(/^Day 2/)).toBeChecked();
    press('Advance');
    expect(emit.mock.calls[0][1].continuation.afterId).toBe('item-4');
  });

  it('is at the end of the agenda when it has no sessions', () => {
    const { emit } = openDialog(makeMeeting());
    press('Add continuation…');
    expect(dialog().queryByRole('radio')).not.toBeInTheDocument();
    expect(dialog().getByText(/continue at the end of the agenda/)).toBeVisible();
    press('Advance');
    expect(emit.mock.calls[0][1].continuation).toEqual({ afterId: 'item-2', duration: 15 });
  });

  it('is offered at the end of a session, but not on the last item, with nowhere to come back to it', () => {
    const { current } = meetingOn();
    const { update } = openDialog(meetingOn({ current: { ...current, agendaItemId: 'item-2' } }), 'Conclude session');
    press('Add continuation…');
    expect(sessions()).toHaveLength(1);
    expect(dialog().getByRole('button', { name: 'Conclude session' })).toHaveAccessibleDescription(
      /The meeting will pause until you resume it\.$/,
    );
    press('Back');
    press('Cancel');
    act(() => vi.advanceTimersByTime(1000));
    update(meetingOn({ current: { ...current, agendaItemId: 'item-3' } }));
    open('Conclude meeting');
    expect(add()).not.toBeInTheDocument();
    expect(dialog().getByText('1 entry will be cleared from the queue')).toBeVisible();
  });

  it('concludes the session rather than the meeting, when there is an empty one to come back in', () => {
    const { emit } = openDialog(
      meetingOn({ agenda: [morning, item('item-1', 'First'), afternoon] }),
      'Conclude meeting',
    );
    expect(dialog().getByRole('heading')).toHaveTextContent('Conclude meeting');
    press('Add continuation…');
    expect(dialog().getByText(/The meeting will pause/)).toBeVisible();
    press('Conclude session');
    expect(emit.mock.calls[0][1].continuation).toEqual({ afterId: 's2', duration: 15 });
  });

  it.each([
    [
      'the agenda is full',
      meetingOn({
        agenda: [
          ...meetingOn().agenda,
          ...Array.from({ length: MAX_AGENDA_ENTRIES - 5 }, (_, i) => item(`more-${i}`, 'More')),
        ],
      }),
      AGENDA_FULL,
    ],
    [
      'the item’s name leaves no room for the prefix',
      meetingOn({ agenda: [item('item-1', 'a'.repeat(MAX_AGENDA_ITEM_NAME_LENGTH)), item('item-2', 'Second')] }),
      continuationNameError('a'.repeat(MAX_AGENDA_ITEM_NAME_LENGTH))!,
    ],
  ])('can’t be added when %s, and says why', (_, meeting, reason) => {
    const { emit } = openDialog(meeting);
    expectUnavailable(add()!, reason);
    press('Add continuation…');
    press('Advance');
    expect(emit.mock.calls[0][1]).not.toHaveProperty('continuation');
  });

  it('can’t be confirmed once the agenda is full, or without a connection, and says why', () => {
    const { emit, update } = openDialog(meetingOn());
    press('Add continuation…');
    const { agenda } = meetingOn();
    const more = Array.from({ length: MAX_AGENDA_ENTRIES - agenda.length }, (_, i) => item(`more-${i}`, 'More'));
    const advance = () => dialog().getByRole('button', { name: 'Advance' });

    update(meetingOn({ agenda: [...agenda, ...more] }));
    expectUnavailable(advance(), AGENDA_FULL);
    update(meetingOn(), false);
    expectUnavailable(advance(), 'You’re disconnected. You can do this once the connection is back.');
    press('Advance');
    expect(emit).not.toHaveBeenCalled();

    update(meetingOn());
    expectAvailable(advance());
  });

  it('leaves the dialog as it was while it closes, though the next item has started', () => {
    const { update } = openDialog(meetingOn());
    press('Add continuation…');
    press('Advance');
    const { current } = meetingOn();
    update(meetingOn({ current: { ...current, agendaItemId: 'item-2' }, queue: noQueue }));
    const closing = document.querySelector<HTMLElement>('dialog[aria-label="Confirm agenda advancement"]')!;
    expect(closing).not.toHaveAttribute('open');
    expect(closing).toHaveTextContent('First will end now');
    expect(closing).toHaveTextContent('Its 1 queue entry will be saved and restored later.');
  });
});

describe('MeetingBody ending an agenda item on a phone', () => {
  let restorePhone: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    restorePhone = matchPhone(true);
  });
  afterEach(() => {
    restorePhone();
  });

  const LATER = 'or later, in the Log';
  const dialog = () => screen.getByRole<HTMLDialogElement>('dialog', { name: 'Confirm agenda advancement' });
  const sheet = () => screen.queryByRole<HTMLDialogElement>('dialog', { name: 'Conclusion' });
  const button = (name: string) => within(dialog()).getByRole('button', { name });
  const press = (name: string) => fireEvent.click(button(name));
  const field = () => within(sheet()!).getByRole<HTMLTextAreaElement>('textbox', { name: 'Conclusion' });
  const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
  const pressInSheet = (name: string) => fireEvent.click(within(sheet()!).getByRole('button', { name }));
  const openDialog = (step = 'Next agenda item') => {
    fireEvent.click(within(chairDock()).getByRole('button', { name: /^Chair actions/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: step }));
  };
  /** Write `text` in the sheet, and save it to the dialog. */
  const write = (text: string, opener = 'Add a conclusion') => {
    press(opener);
    type(text);
    pressInSheet('Save');
  };

  /** Render `meeting` and open the dialog, taking note of what is sent, with a way to change the meeting. */
  function start(meeting = makeMeeting(), step?: string) {
    const emit = vi.fn();
    const body = { tab: 'queue' as const, socket: answeringSocket(emit) };
    const { rerender } = render(scene(meeting, body));
    openDialog(step);
    return {
      emit,
      update: (next: MeetingState, connected = true) => rerender(scene(next, { ...body, connected })),
    };
  }

  /** The meeting, with the current item's conclusion from the last time it was current. */
  const concluded = (conclusion: string) => {
    const [first, second] = makeMeeting().agenda;
    return makeMeeting({ agenda: [{ ...first, conclusion } as AgendaItem, second] });
  };

  it('shows what the step does with no field in the way, as a field would bring up the keyboard', () => {
    const { emit } = start();
    expect(within(dialog()).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(dialog()).getByRole('heading', { name: 'Next agenda item' })).toHaveFocus();
    expect(button('Add a conclusion')).toHaveAccessibleDescription(LATER);

    press('Advance');
    expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:nextAgendaItem', {
      currentAgendaItemId: 'item-1',
      conclusion: '',
    });
  });

  it('has the conclusion written in the sheet, over the dialog, which shows it once it is saved', () => {
    const { emit } = start();
    const opener = button('Add a conclusion');
    press('Add a conclusion');
    expect(dialog()).toHaveAttribute('open');
    expect(sheet()).toHaveAccessibleDescription('1 · First');
    expect(field()).toHaveValue('');
    expect(field()).toHaveFocus();

    type('  Stage 3 \n');
    expect(dialog()).not.toHaveTextContent('Stage 3');
    pressInSheet('Save');
    expect(sheet()).not.toBeInTheDocument();
    expect(dialog()).toHaveTextContent('Stage 3');
    // The browser gives the focus back to what opened the sheet, if that is still there.
    expect(button('Edit conclusion')).toBe(opener);
    expect(emit).not.toHaveBeenCalled();

    press('Edit conclusion');
    expect(field()).toHaveValue('Stage 3');
    type('Stage 2.7');
    pressInSheet('Save');
    press('Advance');
    expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:nextAgendaItem', {
      currentAgendaItemId: 'item-1',
      conclusion: 'Stage 2.7',
    });
  });

  it('saves to the dialog with Ctrl+Enter, rather than taking the step', () => {
    const { emit } = start();
    press('Add a conclusion');
    type('Stage 3');
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true });
    expect(sheet()).not.toBeInTheDocument();
    expect(dialog()).toHaveTextContent('Stage 3');
    expect(emit).not.toHaveBeenCalled();
  });

  it('keeps a changed conclusion from being dismissed, except with Cancel, which leaves it as it was', () => {
    start();
    write('Stage 3');
    press('Edit conclusion');
    type('Stage 4');
    expect(sheet()).toHaveAttribute('closedby', 'none');
    pressInSheet('Cancel');
    expect(sheet()).not.toBeInTheDocument();
    expect(dialog()).toHaveTextContent('Stage 3');
  });

  // With the keyboard up, the sheet's Save can be right over the dialog's button.
  it('doesn’t take the second tap of a double tap on the sheet’s Save', () => {
    const { emit } = start();
    write('Stage 3');
    const tap = (name: string) => fireEvent.click(button(name), { detail: 2 });
    expect(dialog()).toHaveAttribute('closedby', 'closerequest');
    tap('Advance');
    tap('Cancel');
    expect(dialog()).toHaveAttribute('open');
    expect(emit).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(DEBOUNCE_MS));
    expect(dialog()).toHaveAttribute('closedby', 'any');
    tap('Advance');
    expect(emit).toHaveBeenCalledOnce();
  });

  it('goes back to having none when it is emptied', () => {
    start();
    write('Stage 3');
    write(' ', 'Edit conclusion');
    expect(dialog()).not.toHaveTextContent('Stage 3');
    expect(button('Add a conclusion')).toBeInTheDocument();
  });

  it('shows a draft kept from earlier, and when from, still with no field', () => {
    start();
    write('Stage 3');
    press('Cancel');
    act(() => vi.advanceTimersByTime(1000));
    openDialog();
    expect(within(dialog()).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(dialog()).getByRole('heading', { name: 'Next agenda item' })).toHaveFocus();
    expect(dialog()).toHaveTextContent('Stage 3');
    expect(button('Edit conclusion')).toHaveAccessibleDescription(
      expect.stringMatching(new RegExp(`^Draft kept from .+ ${LATER}$`)),
    );
  });

  it('shows the conclusion that the item already has, following a correction until the chair has changed it', () => {
    const { update } = start(concluded('June'));
    expect(dialog()).toHaveTextContent('June');
    expect(dialog()).not.toHaveTextContent('Draft kept');
    update(concluded('July'));
    expect(dialog()).toHaveTextContent('July');

    // Saving it as it was changes nothing.
    press('Edit conclusion');
    pressInSheet('Save');
    update(concluded('August'));
    expect(dialog()).toHaveTextContent('August');
    write('No freeze', 'Edit conclusion');
    update(concluded('September'));
    expect(dialog()).toHaveTextContent('No freeze');
  });

  it('can be saved to the dialog without a connection, though the step can’t be taken', () => {
    const { update } = start();
    press('Add a conclusion');
    type('Stage 3');
    update(makeMeeting(), false);
    expect(within(sheet()!).getByRole('button', { name: 'Save' })).toBeEnabled();
    pressInSheet('Save');
    expect(dialog()).toHaveTextContent('Stage 3');
    expectUnavailable(button('Advance'), 'You’re disconnected. You can do this once the connection is back.');
  });

  it('puts the sheet away with the dialog when another chair ends the item first', () => {
    const { update } = start();
    press('Add a conclusion');
    type('Stage 3');
    update(makeMeeting({ current: { ...RUNNING_CURRENT, agendaItemId: 'item-2' } }));
    // Not only once the dialog has finished closing.
    expect(document.querySelector('dialog[open]')).toBeNull();
    act(() => vi.advanceTimersByTime(1000));
    openDialog('Conclude meeting');
    expect(sheet()).not.toBeInTheDocument();
    expect(button('Add a conclusion')).toBeInTheDocument();
  });

  it('carries on in the dialog’s own field when the phone is turned on its side, and back', () => {
    const { update } = start();
    press('Add a conclusion');
    type('Stage 3');
    const turn = (phone: boolean) => {
      restorePhone();
      restorePhone = matchPhone(phone);
      update(makeMeeting());
    };
    turn(false);
    expect(sheet()).not.toBeInTheDocument();
    const inDialog = within(dialog()).getByRole('textbox', { name: 'Conclusion (optional)' });
    expect(inDialog).toHaveValue('Stage 3');
    expect(inDialog).toHaveFocus();
    fireEvent.change(inDialog, { target: { value: 'Stage 3, with reviewers' } });

    turn(true);
    expect(sheet()).not.toBeInTheDocument();
    expect(within(dialog()).queryByRole('textbox')).not.toBeInTheDocument();
    expect(dialog()).toHaveTextContent('Stage 3, with reviewers');
  });

  it('keeps the conclusion, with the focus on the title, when going back from adding a continuation', () => {
    const agenda = [...makeMeeting().agenda, { kind: 'session', id: 's1', name: 'Day 2', capacity: 60 } as Session];
    const { emit } = start(makeMeeting({ agenda }));
    write('Stage 3');
    press('Add continuation…');
    press('Back');
    expect(within(dialog()).getByRole('heading', { name: 'Next agenda item' })).toHaveFocus();
    expect(dialog()).toHaveTextContent('Stage 3');
    press('Advance');
    expect(emit.mock.calls[0][1]).toEqual({ currentAgendaItemId: 'item-1', conclusion: 'Stage 3' });
  });
});

describe('MeetingBody choosing what comes next', () => {
  const morning: Session = { kind: 'session', id: 's1', name: 'Morning', capacity: 60 };
  const afternoon: Session = { kind: 'session', id: 's2', name: '`After`noon', capacity: 60 };
  const items = {
    first: item('item-1', 'First'),
    second: item('item-2', 'Second', 30),
    third: item('item-3', '**Third**', 90),
    fourth: { ...item('item-4', 'Fourth'), presenterIds: [asUserKey('github:bob')] },
  };
  const { first, second, third, fourth } = items;

  /** A meeting on `current`, with 2 items in its morning and 2 in its afternoon. */
  const meetingOn = (current: AgendaItem, agenda: MeetingState['agenda'] = AGENDA) =>
    makeMeeting({ agenda, current: { ...RUNNING_CURRENT, agendaItemId: current.id } });
  const AGENDA = [morning, first, second, afternoon, third, fourth];

  const list = () => dialog().getByRole<HTMLSelectElement>('combobox', { name: 'Change what comes next' });
  const pick = (value: string) => fireEvent.change(list(), { target: { value } });
  /** The headings of the list, each with the items under it, and any item above them. */
  const listed = () =>
    Array.from(list().children, (child) => {
      if (child instanceof HTMLOptGroupElement)
        return [child.label, ...Array.from(child.children, (o) => o.textContent)];
      return child instanceof HTMLOptionElement ? child.textContent : [];
    }).filter((entry) => entry.length > 0);
  const heading = () => dialog().getByRole('heading').textContent;
  const terms = () =>
    dialog()
      .getAllByRole('term')
      .map((term) => term.textContent);
  /** What the dialog says of what comes next, under "Starting", or "Next" where the session ends. */
  const next = () => dialog().getByRole('group', { name: /^(Starting|Next)$/ });
  /** Expect the dialog to say that `name` comes next. The list offers each item too, which doesn't count. */
  const expectNext = (name: string) => expect(within(next()).getByText(name, { ignore: 'select *' })).toBeVisible();

  it('lists every item to come under its session, starting on the one that is next', () => {
    const { emit } = openDialog(meetingOn(first));
    expect(listed()).toEqual([
      ['Morning', '2. Second · 30m'],
      ['Afternoon', '3. Third · 1h 30m', '4. Fourth'],
    ]);
    expect(list()).toHaveValue(second.id);
    expectNext('Second');

    // Leaving it, or going back to it, asks for nothing.
    pick(third.id);
    pick(second.id);
    press('Advance');
    expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:nextAgendaItem', {
      currentAgendaItemId: first.id,
      conclusion: '',
    });
  });

  it('starts the item chosen instead, naming it and its presenters', () => {
    const { emit } = openDialog(meetingOn(first));
    expect(dialog().queryByText('Bob')).not.toBeInTheDocument();
    pick(fourth.id);
    expect(list()).toHaveValue(fourth.id);
    expectNext('Fourth');
    expect(within(next()).queryByText('Second', { ignore: 'select *' })).not.toBeInTheDocument();
    expect(within(next()).getByText('Bob')).toBeVisible();
    press('Advance');
    expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:nextAgendaItem', {
      currentAgendaItemId: first.id,
      conclusion: '',
      nextItemId: fourth.id,
    });
  });

  it('names what comes next in full, as the agenda does, however long its name is', () => {
    const name = `${'A name that the list cuts short, '.repeat(5)}with \`code\``;
    openDialog(meetingOn(first, [first, { ...second, name }, third]));
    expect(next()).toHaveTextContent(name.replaceAll('`', ''), { normalizeWhitespace: false });
    expect(within(next()).getByText('code').tagName).toBe('CODE');
  });

  it('says that the session will end, and prolongs it with an item chosen instead', () => {
    const { emit } = openDialog(meetingOn(second), 'Conclude session');
    const pauseNote = 'The meeting will pause until you resume it.';
    expect(terms()).toEqual(['Ending', 'Next']);
    expectNext('End of session');
    expect(list()).toHaveDisplayValue('End of session');
    expect(listed()).toEqual(['End of session', ['Afternoon', '3. Third · 1h 30m', '4. Fourth']]);
    expect(dialog().getByText(pauseNote)).toBeVisible();
    expect(dialog().getByRole('button', { name: 'Conclude session' })).toHaveAccessibleDescription(
      `${pauseNote} 1 entry will be cleared from the queue`,
    );

    // The next session's first item is as much of a choice as the rest.
    pick(third.id);
    expect(heading()).toBe('Next agenda item');
    expect(terms()).toEqual(['Ending', 'Starting']);
    expectNext('Third');
    expect(dialog().queryByText(pauseNote)).not.toBeInTheDocument();
    expect(dialog().getByRole('button', { name: 'Advance' })).toBeInTheDocument();

    pick('');
    expect(heading()).toBe('Conclude session');
    expectNext('End of session');
    pick(third.id);
    press('Advance');
    expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:nextAgendaItem', {
      currentAgendaItemId: second.id,
      conclusion: '',
      nextItemId: third.id,
    });
  });

  it('only names the next item when there is no other, or nothing on the last item', () => {
    const { update } = openDialog(meetingOn(third));
    expect(dialog().queryByRole('combobox')).not.toBeInTheDocument();
    expect(terms()).toEqual(['Ending', 'Starting']);
    expect(dialog().getByText('Fourth')).toBeVisible();

    update(meetingOn(third, AGENDA.slice(0, -1)));
    expect(terms()).toEqual(['Ending']);
    expect(dialog().queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('keeps the choice when the dialog is closed and opened again, for the same item', () => {
    vi.useFakeTimers();
    const { update } = openDialog(meetingOn(first));
    const reopen = () => {
      press('Cancel');
      act(() => vi.advanceTimersByTime(1000));
      open();
    };
    pick(third.id);
    reopen();
    expect(list()).toHaveValue(third.id);

    press('Cancel');
    act(() => vi.advanceTimersByTime(1000));
    update(meetingOn(third, [...AGENDA, item('item-5', 'Fifth')]));
    open();
    expect(list()).toHaveValue(fourth.id);
  });

  it('goes back to the agenda’s order once the item chosen is deleted, or no longer to come', () => {
    const { emit, update } = openDialog(meetingOn(first));
    pick(third.id);
    update(meetingOn(first, [morning, third, first, second, afternoon, fourth]));
    expect(list()).toHaveValue(second.id);

    pick(fourth.id);
    update(meetingOn(first, [morning, first, second, afternoon, third]));
    expect(list()).toHaveValue(second.id);
    press('Advance');
    expect(emit.mock.calls[0][1]).not.toHaveProperty('nextItemId');
  });

  it('follows the agenda’s order until something is chosen', () => {
    const { update } = openDialog(meetingOn(first));
    update(meetingOn(first, [morning, first, third, second, afternoon, fourth]));
    expect(list()).toHaveValue(third.id);
  });

  it('counts with the item chosen where a continuation can go, and sends both', () => {
    const { emit } = openDialog(meetingOn(second), 'Conclude session');
    pick(fourth.id);
    press('Add continuation…');
    // It could not go on in its own session as that session's last item.
    const radios = dialog().getAllByRole('radio');
    expect(radios.map((radio) => (radio as HTMLInputElement).labels![0].textContent)).toEqual([
      expect.stringMatching(/^Morning.*After Fourth$/),
      expect.stringMatching(/^Afternoon.*After Third$/),
    ]);
    fireEvent.click(radios[0]);
    press('Advance');
    expect(emit.mock.calls[0][1]).toMatchObject({
      nextItemId: fourth.id,
      continuation: { afterId: fourth.id },
    });
  });
});

describe('MeetingBody poll setup', () => {
  // Another chair can start one while this chair fills in the form.
  it('keeps a chair’s filled-in form, but not its Create poll, while another poll runs', async () => {
    const body = { tab: 'queue' as const, socket: createMockSocket().socket };
    const { rerender } = render(scene(makeMeeting(), body));
    fireEvent.click(within(chairDock()).getByRole('button', { name: 'Create poll' }));
    const setup = within(await screen.findByRole('dialog', { name: 'Create poll' }));
    const topic = await setup.findByRole('textbox', { name: /topic/i });
    fireEvent.change(topic, { target: { value: 'Ship it?' } });
    expectAvailable(setup.getByRole('button', { name: 'Create poll' }));

    rerender(scene(makeMeeting({ poll }), body));
    expectUnavailable(setup.getByRole('button', { name: 'Create poll' }));
    expect(setup.getByText('Close the running poll first')).toBeVisible();

    rerender(scene(makeMeeting(), body));
    expectAvailable(setup.getByRole('button', { name: 'Create poll' }));
    expect(topic).toHaveValue('Ship it?');
  });

  it.each([
    ['is paused', pausedAfter(null)],
    ['has concluded', { topicSpeakers: [], startedAt: RUNNING_CURRENT.startedAt }],
  ])('keeps a chair’s filled-in form, but not its Create poll, while the meeting %s', async (how, current) => {
    const body = { tab: 'queue' as const, socket: createMockSocket().socket };
    const { rerender } = render(scene(makeMeeting(), body));
    fireEvent.click(within(chairDock()).getByRole('button', { name: 'Create poll' }));
    const setup = within(await screen.findByRole('dialog', { name: 'Create poll' }));
    fireEvent.change(await setup.findByRole('textbox', { name: /topic/i }), { target: { value: 'Ship it?' } });

    rerender(scene(makeMeeting({ current }), body));
    expectUnavailable(setup.getByRole('button', { name: 'Create poll' }));
    expect(setup.getByText(`The meeting ${how}`)).toBeVisible();

    rerender(scene(makeMeeting(), body));
    expectAvailable(setup.getByRole('button', { name: 'Create poll' }));
    expect(setup.getByRole('textbox', { name: /topic/i })).toHaveValue('Ship it?');
  });

  it('turns a filled-in form into a request once its chair is no longer one', async () => {
    const emit = vi.fn();
    const body = { tab: 'queue' as const, socket: answeringSocket(emit) };
    const { rerender } = render(scene(makeMeeting(), body));
    fireEvent.click(within(chairDock()).getByRole('button', { name: 'Create poll' }));
    const topic = await screen.findByRole('textbox', { name: /topic/i });
    fireEvent.change(topic, { target: { value: 'Ship it?' } });

    rerender(scene(makeMeeting({ chairIds: [] }), body));
    const setup = within(screen.getByRole('dialog', { name: 'Request poll' }));
    expect(setup.getByRole('heading', { name: 'Request poll' })).toBeVisible();
    fireEvent.click(setup.getByRole('button', { name: 'Request poll' }));
    expect(emit).toHaveBeenCalledWith('poll:request', expect.objectContaining({ topic: 'Ship it?' }));
  });
});

describe('MeetingBody interaction lock', () => {
  it('holds the footer while poll requests shift the open Queue tab', () => {
    vi.useFakeTimers();
    const onAddEntry = vi.fn();
    const { rerender } = render(scene(makeMeeting(), { tab: 'queue', onAddEntry }));
    rerender(scene(makeMeeting({ pollRequests: [carolsRequest] }), { tab: 'queue', onAddEntry }));

    const topic = within(entryButtons()).getByRole('button', { name: 'New Topic' });
    expect(topic.closest('[data-interaction-locked]')).not.toBeNull();
    expect(chairDock().closest('[data-interaction-locked]')).not.toBeNull();
    fireEvent.click(topic);
    expect(onAddEntry).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(topic.closest('[data-interaction-locked]')).toBeNull();
    fireEvent.click(topic);
    expect(onAddEntry).toHaveBeenCalledWith('topic');
  });

  it('leaves the footer alone on another tab, where nothing shifts', () => {
    vi.useFakeTimers();
    const onAddEntry = vi.fn();
    const { rerender } = render(scene(makeMeeting(), { tab: 'agenda', onAddEntry }));
    rerender(scene(makeMeeting({ pollRequests: [carolsRequest] }), { tab: 'agenda', onAddEntry }));

    const topic = within(entryButtons()).getByRole('button', { name: 'New Topic' });
    expect(topic.closest('[data-interaction-locked]')).toBeNull();
    fireEvent.click(topic);
    expect(onAddEntry).toHaveBeenCalledWith('topic');
  });
});

describe('MeetingBody agenda beside the queue', () => {
  const beside = (open: boolean) => ({ entries: makeMeeting().agenda, open, toggle: () => {} });

  it('opens it on the Queue tab, in place of the now card’s agenda strip', () => {
    const meeting = makeMeeting();
    const { rerender } = render(scene(meeting, { tab: 'queue', agendaBeside: beside(true) }));
    const panel = within(openTab()).getByRole('complementary', { name: 'Agenda' });
    expect(within(panel).getByRole('region', { name: 'Agenda item' })).toBeInTheDocument();
    expect(screen.getAllByRole('region', { name: 'Agenda item' })).toHaveLength(1);

    rerender(scene(meeting, { tab: 'queue', agendaBeside: beside(false) }));
    expect(screen.queryByRole('complementary', { name: 'Agenda' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('region', { name: 'Agenda item' })).toHaveLength(1);
  });
});
