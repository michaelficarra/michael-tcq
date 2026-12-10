import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

import type { ActivePoll, CurrentSpeaker, MeetingState, QueueEntry, User } from '@tcq/shared';
import { MS_PER_MINUTE } from '@tcq/shared';
import { AgendaProgress, NowCard } from './NowCard.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { makeMeeting, RUNNING_CURRENT } from '../test/makeMeeting.js';

const alice: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};

const bob: User = {
  provider: 'github',
  accountId: 'bob',
  handle: 'bob',
  name: 'Bob',
  organisation: '',
  avatarUrl: 'https://github.com/bob.png?size=80',
};

const carol: User = {
  provider: 'github',
  accountId: 'carol',
  handle: 'carol',
  name: 'Carol',
  organisation: '',
  avatarUrl: 'https://github.com/carol.png?size=80',
};

const USERS = { 'github:alice': alice, 'github:bob': bob, 'github:carol': carol };

const TEST_TIME = '2026-01-01T00:00:00.000Z';

/** A queue-sourced speaker turn for `entry`. */
const speakerOf = (entry: QueueEntry): CurrentSpeaker => ({
  id: entry.id,
  type: entry.type,
  topic: entry.topic,
  userId: entry.userId,
  source: 'queue',
  startTime: TEST_TIME,
});

/** A running meeting with one current agenda item, presented by Alice. */
function runningMeeting(overrides: Partial<MeetingState> = {}): MeetingState {
  return makeMeeting({
    users: USERS,
    chairIds: ['github:alice'],
    agenda: [{ kind: 'item', id: 'item-1', name: 'Iterator helpers', presenterIds: ['github:alice'] }],
    current: RUNNING_CURRENT,
    ...overrides,
  });
}

function renderCard(meeting: MeetingState, user: User | null = null, onShowPoll: () => void = () => {}) {
  return render(
    <TestMeetingProvider meeting={meeting} user={user}>
      <NowCard onRequestPoll={() => {}} onShowPoll={onShowPoll} />
    </TestMeetingProvider>,
  );
}

/** A running poll with 2 voters, one of whom chose both options. */
const POLL: ActivePoll = {
  options: [
    { id: 'yes', emoji: '👍', label: 'Yes' },
    { id: 'no', emoji: '👎', label: 'No' },
  ],
  reactions: [
    { optionId: 'yes', userId: 'github:bob' },
    { optionId: 'no', userId: 'github:bob' },
    { optionId: 'yes', userId: 'github:carol' },
  ],
  startTime: TEST_TIME,
  startChairId: 'github:alice',
  multiSelect: true,
};

const region = (name: string) => screen.getByRole('region', { name });

afterEach(() => {
  vi.useRealTimers();
});

// -- The agenda strip's progress row --
// "Now" is pinned with vi.setSystemTime so that the relationship between
// `since`, the estimate, and the local calendar day is deterministic. Date
// constructors with multiple arguments use local time, so day-difference
// assertions hold whatever the runner's time zone.

describe('AgendaProgress', () => {
  beforeEach(() => {
    // The shared clock reports whole seconds, so pin "now" to one.
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.setSystemTime(new Date(2026, 4, 1, 9, 0, 0));
  });

  /** The start time `ms` before the pinned "now". */
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

  /** The bar's fill: the only element whose width is set inline. */
  const fill = (container: HTMLElement) => container.querySelector<HTMLElement>('[style*="width"]');

  it('shows the elapsed time against the estimate', () => {
    render(<AgendaProgress since={ago(12 * MS_PER_MINUTE + 41_000)} estimateMs={30 * MS_PER_MINUTE} />);
    expect(screen.getByText('12:41')).toBeInTheDocument();
    expect(screen.getByText('of 30m')).toBeInTheDocument();
  });

  it('fills the bar in proportion to the time used', () => {
    const { container } = render(<AgendaProgress since={ago(15 * MS_PER_MINUTE)} estimateMs={30 * MS_PER_MINUTE} />);
    expect(fill(container)?.style.width).toBe('50%');
    expect(fill(container)?.className).not.toContain('bg-red');
  });

  it('keeps the timer in its default style under the estimate', () => {
    render(<AgendaProgress since={ago(MS_PER_MINUTE)} estimateMs={5 * MS_PER_MINUTE} />);
    const timer = screen.getByText('1:00');
    expect(timer.className).not.toContain('font-bold');
    expect(timer.className).not.toContain('text-red');
  });

  it('fills the bar and turns it and the timer red once over the estimate', () => {
    const { container } = render(<AgendaProgress since={ago(35 * MS_PER_MINUTE)} estimateMs={30 * MS_PER_MINUTE} />);
    expect(fill(container)?.style.width).toBe('100%');
    expect(fill(container)?.className).toContain('bg-red');
    const timer = screen.getByText('35:00');
    expect(timer.className).toContain('font-bold');
    expect(timer.className).toContain('text-red-700');
  });

  it('shows only the elapsed time when there is no estimate', () => {
    const { container } = render(<AgendaProgress since={ago(60 * MS_PER_MINUTE)} />);
    const timer = screen.getByText('1:00:00');
    expect(timer.className).not.toContain('font-bold');
    expect(fill(container)).toBeNull();
    expect(screen.queryByText(/^of /)).toBeNull();
    expect(screen.queryByText(/expected to end by/)).toBeNull();
  });

  it('treats an estimate of zero as no estimate', () => {
    const { container } = render(<AgendaProgress since={ago(30 * MS_PER_MINUTE)} estimateMs={0} />);
    expect(fill(container)).toBeNull();
    expect(screen.queryByText(/expected to end by/)).toBeNull();
  });

  it('shows "expected to end by HH:MM" when under the estimate, same day', () => {
    // 10 min elapsed of a 60-min estimate: the deadline, 09:50, is today.
    render(<AgendaProgress since={new Date(2026, 4, 1, 8, 50, 0).toISOString()} estimateMs={60 * MS_PER_MINUTE} />);
    expect(screen.getByText(/expected to end by \d{1,2}:\d{2}/)).toBeInTheDocument();
    expect(screen.queryByText(/tomorrow|\bon\b/)).toBeNull();
  });

  it('shows "expected to end by HH:MM tomorrow" when the deadline crosses midnight', () => {
    vi.setSystemTime(new Date(2026, 4, 1, 23, 30, 0));
    // Started just now; the deadline is 00:30 the next day.
    render(<AgendaProgress since={new Date(2026, 4, 1, 23, 30, 0).toISOString()} estimateMs={60 * MS_PER_MINUTE} />);
    expect(screen.getByText(/expected to end by \d{1,2}:\d{2}.*tomorrow/)).toBeInTheDocument();
  });

  it('shows "expected to end by HH:MM on <date>" when the deadline is several days out', () => {
    vi.setSystemTime(new Date(2026, 4, 1, 12, 0, 0));
    render(
      <AgendaProgress since={new Date(2026, 4, 1, 12, 0, 0).toISOString()} estimateMs={3 * 24 * 60 * MS_PER_MINUTE} />,
    );
    expect(screen.getByText(/expected to end by \d{1,2}:\d{2}.* on .+/)).toBeInTheDocument();
    expect(screen.queryByText(/tomorrow/)).toBeNull();
  });

  it('drops the annotation once over the estimate, leaving the elapsed time to say so', () => {
    const { container } = render(<AgendaProgress since={ago(35 * MS_PER_MINUTE)} estimateMs={30 * MS_PER_MINUTE} />);
    expect(container.textContent).toBe('35:00 of 30m');
  });
});

describe('NowCard', () => {
  // -- Agenda strip --

  it('numbers the current item as the Agenda tab does, counting items but not sessions', () => {
    renderCard(
      runningMeeting({
        agenda: [
          { kind: 'session', id: 's-1', name: 'Morning', capacity: 120 },
          { kind: 'item', id: 'item-0', name: 'Opening', presenterIds: [] },
          { kind: 'session', id: 's-2', name: 'Afternoon', capacity: 120 },
          { kind: 'item', id: 'item-1', name: 'Iterator helpers', presenterIds: ['github:alice'] },
        ],
      }),
    );
    expect(within(region('Agenda Item')).getByText('2')).toBeInTheDocument();
  });

  // -- Speaker hero --

  it("shows the speaker's entry type", () => {
    const reply: QueueEntry = { id: 'r-1', type: 'reply', topic: 'I disagree', userId: 'github:bob' };
    renderCard(runningMeeting({ current: { ...RUNNING_CURRENT, speaker: speakerOf(reply) } }));
    const speaking = region('Speaking');
    expect(within(speaking).getByText('Reply')).toBeInTheDocument();
    expect(within(speaking).getByText('I disagree')).toBeInTheDocument();
    // Bob isn't presenting the item.
    expect(within(speaking).queryByText('Presenter')).toBeNull();
  });

  it("labels a presenter's queued turns as theirs too, alongside the entry type", () => {
    const reply: QueueEntry = { id: 'r-1', type: 'reply', topic: 'To clarify', userId: 'github:alice' };
    const { unmount } = renderCard(runningMeeting({ current: { ...RUNNING_CURRENT, speaker: speakerOf(reply) } }));
    expect(within(region('Speaking')).getByText('Presenter')).toBeInTheDocument();
    expect(within(region('Speaking')).getByText('Reply')).toBeInTheDocument();
    unmount();

    const newTopic: QueueEntry = { id: 't-1', type: 'topic', topic: 'One more thing', userId: 'github:alice' };
    renderCard(runningMeeting({ current: { ...RUNNING_CURRENT, speaker: speakerOf(newTopic) } }));
    expect(within(region('Speaking')).getByText('Presenter')).toBeInTheDocument();
    expect(within(region('Speaking')).queryByText('New Topic')).toBeNull();
  });

  it('gives a new topic no label', () => {
    const newTopic: QueueEntry = { id: 't-1', type: 'topic', topic: 'Memory overhead', userId: 'github:bob' };
    renderCard(runningMeeting({ current: { ...RUNNING_CURRENT, speaker: speakerOf(newTopic) } }));
    const speaking = region('Speaking');
    expect(within(speaking).getByText('Memory overhead')).toBeInTheDocument();
    expect(within(speaking).queryByText('New Topic')).toBeNull();
  });

  it("labels a presenter's turn as theirs rather than as a New Topic", () => {
    const speaker: CurrentSpeaker = {
      id: 'agenda-turn',
      type: 'topic',
      topic: 'Introducing: Iterator helpers',
      userId: 'github:alice',
      source: 'agenda',
      startTime: TEST_TIME,
    };
    renderCard(runningMeeting({ current: { ...RUNNING_CURRENT, speaker } }));
    const speaking = region('Speaking');
    expect(within(speaking).getByText('Presenter')).toBeInTheDocument();
    expect(within(speaking).queryByText('New Topic')).toBeNull();
  });

  // -- Topic line --

  it('hides the topic while its introducer is speaking, and shows it once someone replies', () => {
    const topicEntry: QueueEntry = { id: 't-1', type: 'topic', topic: 'Memory overhead', userId: 'github:bob' };
    const topic = { speakerId: 't-1', userId: 'github:bob' as const, topic: 'Memory overhead', startTime: TEST_TIME };
    const { unmount } = renderCard(
      runningMeeting({ current: { ...RUNNING_CURRENT, speaker: speakerOf(topicEntry), topic } }),
    );
    expect(screen.queryByRole('region', { name: 'Topic' })).toBeNull();
    unmount();

    const reply: QueueEntry = { id: 'r-1', type: 'reply', topic: 'We measured it', userId: 'github:carol' };
    renderCard(runningMeeting({ current: { ...RUNNING_CURRENT, speaker: speakerOf(reply), topic } }));
    expect(within(region('Topic')).getByText('Memory overhead')).toBeInTheDocument();
    expect(within(region('Topic')).getByText('Bob')).toBeInTheDocument();
  });

  // -- Up next --

  it('names the head of the queue, with its type', () => {
    const question: QueueEntry = { id: 'q-1', type: 'question', topic: 'How?', userId: 'github:carol' };
    const newTopic: QueueEntry = { id: 't-1', type: 'topic', topic: 'Another thing', userId: 'github:bob' };
    renderCard(
      runningMeeting({
        queue: { entries: { 'q-1': question, 't-1': newTopic }, orderedIds: ['q-1', 't-1'], closed: false },
      }),
    );
    const upNext = region('Up Next');
    expect(within(upNext).getByText('Clarifying Question')).toBeInTheDocument();
    expect(within(upNext).getByText('Carol')).toBeInTheDocument();
    expect(within(upNext).queryByText('Bob')).toBeNull();
  });

  it('says when the queue is empty', () => {
    renderCard(runningMeeting());
    expect(within(region('Up Next')).getByText('Nobody in the queue')).toBeInTheDocument();
  });

  it('shows Up Next to chairs as well as participants', () => {
    const question: QueueEntry = { id: 'q-1', type: 'question', topic: 'How?', userId: 'github:carol' };
    renderCard(runningMeeting({ queue: { entries: { 'q-1': question }, orderedIds: ['q-1'], closed: false } }), alice);
    expect(within(region('Up Next')).getByText('Carol')).toBeInTheDocument();
  });

  // -- The running poll's pill --

  it('offers a running poll as a pill in the agenda strip, which reopens it', () => {
    const onShowPoll = vi.fn();
    renderCard(runningMeeting({ poll: POLL }), bob, onShowPoll);
    const strip = region('Agenda Item');
    const vote = within(strip).getByRole('button', { name: 'Vote' });
    expect(vote).toHaveAccessibleDescription('Poll · 2 voted');
    fireEvent.click(vote);
    expect(onShowPoll).toHaveBeenCalledTimes(1);
  });

  it('shows no pill while no poll is running', () => {
    renderCard(runningMeeting(), bob);
    expect(within(region('Agenda Item')).queryByRole('button', { name: 'Vote' })).toBeNull();
  });

  it('shows the pill when a poll outlasts the agenda', () => {
    renderCard(runningMeeting({ current: { topicSpeakers: [], startedAt: TEST_TIME }, poll: POLL }), alice);
    const strip = region('Agenda Item');
    expect(within(strip).getByText(/meeting concluded/i)).toBeInTheDocument();
    expect(within(strip).getByRole('button', { name: 'Vote' })).toBeInTheDocument();
  });

  // -- Before there is an agenda to start --

  describe('before the meeting has an agenda item', () => {
    /** A meeting not yet started, with nothing to start it on. */
    const newMeeting = (overrides: Partial<MeetingState> = {}) =>
      makeMeeting({ users: USERS, chairIds: ['github:alice'], ...overrides });

    it('says there is no agenda yet, and nothing about speaking or entering the queue', () => {
      renderCard(newMeeting(), bob);
      expect(within(region('Agenda Item')).getByText('No agenda yet')).toBeInTheDocument();
      expect(screen.queryByText(/waiting for the meeting to start/i)).toBeNull();
      expect(screen.queryByText(/nobody speaking yet/i)).toBeNull();
      expect(screen.queryByRole('region', { name: 'Speaking' })).toBeNull();
    });

    it('tells a chair what to do, with a link to the Agenda tab', () => {
      renderCard(newMeeting(), alice);
      expect(screen.getByText('Add agenda items, then start the meeting.')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Go to Agenda' })).toHaveAttribute('href', '#agenda');
      expect(screen.queryByText(/preparing the agenda/i)).toBeNull();
    });

    it('tells a participant the chairs are preparing it, with no link', () => {
      renderCard(newMeeting(), bob);
      expect(screen.getByText('The chairs are preparing the agenda.')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Go to Agenda' })).toBeNull();
    });

    it('counts an agenda of only sessions as none, as there is still no item to start on', () => {
      renderCard(newMeeting({ agenda: [{ kind: 'session', id: 's-1', name: 'Morning', capacity: 120 }] }), alice);
      expect(within(region('Agenda Item')).getByText('No agenda yet')).toBeInTheDocument();
    });

    it('leaves out Up Next while nobody is queued, but names a queued Point of Order', () => {
      const { unmount } = renderCard(newMeeting(), bob);
      expect(screen.queryByRole('region', { name: 'Up Next' })).toBeNull();
      unmount();

      const poo: QueueEntry = { id: 'p-1', type: 'point-of-order', topic: 'Quorum?', userId: 'github:carol' };
      renderCard(newMeeting({ queue: { entries: { 'p-1': poo }, orderedIds: ['p-1'], closed: false } }), bob);
      expect(within(region('Up Next')).getByText('Carol')).toBeInTheDocument();
    });

    it('still shows whoever holds the floor', () => {
      const poo: QueueEntry = { id: 'p-1', type: 'point-of-order', topic: 'Quorum?', userId: 'github:carol' };
      renderCard(newMeeting({ current: { topicSpeakers: [], speaker: speakerOf(poo) } }), bob);
      expect(within(region('Speaking')).getByText('Quorum?')).toBeInTheDocument();
      expect(screen.getByText('The chairs are preparing the agenda.')).toBeInTheDocument();
    });

    it('waits for the start once there is an item, and says so once concluded', () => {
      const agenda: MeetingState['agenda'] = [{ kind: 'item', id: 'item-1', name: 'Opening', presenterIds: [] }];
      const { unmount } = renderCard(newMeeting({ agenda }), alice);
      expect(within(region('Agenda Item')).getByText(/waiting for the meeting to start/i)).toBeInTheDocument();
      expect(screen.queryByText('No agenda yet')).toBeNull();
      expect(screen.queryByRole('link', { name: 'Go to Agenda' })).toBeNull();
      unmount();

      // A concluded meeting whose items were all deleted afterwards has
      // been started, so it isn't waiting for an agenda.
      renderCard(newMeeting({ current: { topicSpeakers: [], startedAt: TEST_TIME } }), alice);
      expect(within(region('Agenda Item')).getByText(/meeting concluded/i)).toBeInTheDocument();
      expect(screen.queryByText('No agenda yet')).toBeNull();
    });
  });
});
