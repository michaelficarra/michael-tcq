import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

import type { CurrentContext, CurrentSpeaker, LogEntry, MeetingState, QueueEntry, User } from '@tcq/shared';
import { NowCard } from './NowCard.js';
import { NowStrip } from './NowStrip.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import type { AgendaBesideState } from '../hooks/useAgendaBeside.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { makeMeeting, pausedAfter, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { formatClockTime } from '../lib/timeFormat.js';

// Capture the Markdown export instead of downloading it.
vi.mock('../lib/download.js', () => ({ downloadFile: vi.fn() }));
import { downloadFile } from '../lib/download.js';
import { expectUnavailable } from '../test/availability.js';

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

function renderCard(
  meeting: MeetingState,
  user: User | null = null,
  agendaBeside: AgendaBesideState | null = null,
  log: LogEntry[] = [],
  presenting = false,
) {
  return render(
    <TestMeetingProvider meeting={meeting} user={user}>
      <PreferencesProvider>
        <NowCard agendaBeside={agendaBeside} log={log} presenting={presenting} />
      </PreferencesProvider>
    </TestMeetingProvider>,
  );
}

const region = (name: string) => screen.getByRole('region', { name });

afterEach(() => {
  vi.useRealTimers();
});

// -- The agenda strip's progress row --
// "Now" is pinned with vi.setSystemTime so that the relationship between
// `since`, the estimate, and the local calendar day is deterministic. Date
// constructors with multiple arguments use local time, so day-difference
// assertions hold whatever the runner's time zone.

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
    expect(within(region('Agenda item')).getByText('2')).toBeInTheDocument();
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

  // -- The viewer's own turn --

  it('tells the speaker that it is their turn, and only them', () => {
    const newTopic: QueueEntry = { id: 't-1', type: 'topic', topic: 'Memory overhead', userId: 'github:bob' };
    const meeting = runningMeeting({ current: { ...RUNNING_CURRENT, speaker: speakerOf(newTopic) } });
    const { unmount } = renderCard(meeting, bob);
    const speaking = region('You’re speaking');
    expect(within(speaking).getByText('Bob')).toBeInTheDocument();
    expect(within(speaking).getByText('Memory overhead')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Speaking' })).toBeNull();
    unmount();

    for (const viewer of [carol, null]) {
      const { unmount } = renderCard(meeting, viewer);
      expect(within(region('Speaking')).getByText('Bob')).toBeInTheDocument();
      expect(screen.queryByText('You’re speaking')).toBeNull();
      unmount();
    }
  });

  it('tells a presenter given the floor as their item starts that it is their turn', () => {
    const speaker: CurrentSpeaker = {
      id: 'agenda-turn',
      type: 'topic',
      topic: 'Introducing: Iterator helpers',
      userId: 'github:alice',
      source: 'agenda',
      startTime: TEST_TIME,
    };
    renderCard(runningMeeting({ current: { ...RUNNING_CURRENT, speaker } }), alice);
    expect(within(region('You’re speaking')).getByText('Presenter')).toBeInTheDocument();
  });

  // -- A called EOM entry, whose author has asked not to speak --

  describe('while an EOM entry has the floor', () => {
    /** A meeting 95 seconds into Bob's turn, which is an EOM entry's unless `overrides` says otherwise. */
    const bobsTurn = (overrides: Partial<CurrentSpeaker> = {}, current: Partial<CurrentContext> = {}) => {
      const startTime = new Date(Date.now() - 95_000).toISOString();
      const entry: QueueEntry = { id: 'e-1', type: 'topic', topic: 'I support this.', userId: 'github:bob' };
      const speaker: CurrentSpeaker = { ...speakerOf(entry), eom: true, startTime, ...overrides };
      const { type, topic, userId, eom } = speaker;
      const topicSpeakers = [{ type, topic, userId, eom, startTime }];
      return runningMeeting({ current: { ...RUNNING_CURRENT, speaker, topicSpeakers, ...current } });
    };

    it('is headed as a message from its author, with no clock', () => {
      renderCard(bobsTurn(), carol);
      const message = region('Message from');
      expect(message).toHaveTextContent(/^Message fromBobEOMI support this\.$/);
      expect(screen.queryByRole('region', { name: 'Speaking' })).toBeNull();
    });

    it('is headed as the viewer’s own message for its author', () => {
      renderCard(bobsTurn(), bob);
      expect(region('Your message')).toHaveTextContent(/^Your messageBobEOMI support this\.$/);
      expect(screen.queryByText('You’re speaking')).toBeNull();
    });

    it('keeps the clock of the topic it replies to', () => {
      const startTime = new Date(Date.now() - 200_000).toISOString();
      const raised = { userId: 'github:carol' as const, topic: 'Memory overhead', startTime };
      const meeting = bobsTurn({ type: 'reply' }, { topic: { speakerId: 't-1', ...raised } });
      meeting.current.topicSpeakers.unshift({ type: 'topic', ...raised, duration: 105_000 });
      renderCard(meeting, alice);
      expect(region('Message from')).not.toHaveTextContent(/\d:\d\d/);
      // The page's clock ticks once a second, so it may be a second behind.
      expect(region('Topic')).toHaveTextContent(/3:(19|20)$/);
    });

    it('is an ordinary turn, with its clock, once the marker is edited away', () => {
      renderCard(bobsTurn({ eom: undefined }), alice);
      expect(region('Speaking')).toHaveTextContent(/1:3\d/);
    });

    it('lists its +1s when they are pressed, but not while the meeting is presented', () => {
      const meeting = bobsTurn({ supporters: ['github:carol'] });
      const { unmount } = renderCard(meeting, alice);
      const stack = () => within(region('Message from')).getByRole('group', { name: '+1s' });
      fireEvent.click(within(stack()).getByRole('button', { name: 'Carol' }));
      expect(within(stack()).getByRole('list', { name: '+1s' })).toBeInTheDocument();
      unmount();

      renderCard(meeting, alice, null, [], true);
      expect(within(stack()).queryByRole('button')).toBeNull();
    });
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

  it('marks a topic’s author who is premium, without their organisation', () => {
    const reply: QueueEntry = { id: 'r-1', type: 'reply', topic: 'We measured it', userId: 'github:bob' };
    const topic = { speakerId: 't-1', userId: 'github:alice' as const, topic: 'Memory overhead', startTime: TEST_TIME };
    const current = { ...RUNNING_CURRENT, speaker: speakerOf(reply), topic };
    const { unmount } = renderCard(
      runningMeeting({ current, users: { ...USERS, 'github:alice': { ...alice, isPremium: true } } }),
    );
    expect(within(region('Topic')).getByText('Alice')).toBeInTheDocument();
    expect(within(region('Topic')).getByRole('img', { name: 'Premium' })).toBeInTheDocument();
    expect(region('Topic')).not.toHaveTextContent('ACME');
    unmount();

    renderCard(runningMeeting({ current }));
    expect(within(region('Topic')).queryByRole('img', { name: 'Premium' })).toBeNull();
  });

  // The speaker who was cut short has the floor again in a turn of their own,
  // which is all there is of the new topic group (see `undoNextSpeaker`).
  it('times the speaker and the topic from when they began, though Next speaker was undone since', () => {
    const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
    const reply: QueueEntry = { id: 'r-1', type: 'reply', topic: 'We measured it', userId: 'github:carol' };
    const { type, topic, userId } = reply;
    renderCard(
      runningMeeting({
        current: {
          ...RUNNING_CURRENT,
          speaker: { ...speakerOf(reply), startTime: ago(95) },
          topic: { speakerId: 't-1', userId: 'github:bob', topic: 'Memory overhead', startTime: ago(200) },
          topicSpeakers: [{ type, topic, userId, startTime: ago(5) }],
        },
      }),
    );
    // The page's clock ticks once a second, so it may be a second behind.
    expect(region('Speaking')).toHaveTextContent(/1:3[45]/);
    expect(region('Topic')).toHaveTextContent(/3:(19|20)$/);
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
    const upNext = region('Up next');
    expect(within(upNext).getByText('Clarifying Question')).toBeInTheDocument();
    expect(within(upNext).getByText('Carol')).toBeInTheDocument();
    expect(within(upNext).queryByText('Bob')).toBeNull();
  });

  it('says when the queue is empty', () => {
    renderCard(runningMeeting());
    expect(within(region('Up next')).getByText('Nobody is in the queue.')).toBeInTheDocument();
  });

  it('shows Up next to chairs as well as participants', () => {
    const question: QueueEntry = { id: 'q-1', type: 'question', topic: 'How?', userId: 'github:carol' };
    renderCard(runningMeeting({ queue: { entries: { 'q-1': question }, orderedIds: ['q-1'], closed: false } }), alice);
    expect(within(region('Up next')).getByText('Carol')).toBeInTheDocument();
  });

  it('leaves out Up next while presenting, as the queue below the card starts with it', () => {
    const question: QueueEntry = { id: 'q-1', type: 'question', topic: 'How?', userId: 'github:carol' };
    const queue = { entries: { 'q-1': question }, orderedIds: ['q-1'], closed: false };
    for (const meeting of [runningMeeting({ queue }), runningMeeting()]) {
      const { unmount } = renderCard(meeting, null, null, [], true);
      expect(region('Agenda item')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Up next' })).toBeNull();
      unmount();
    }
  });

  // -- The agenda strip and the agenda beside the queue --

  const beside = (open: boolean, toggle = vi.fn()): AgendaBesideState => ({ entries: [], open, toggle });

  it('has no switch in its agenda strip while the agenda can’t be opened beside the queue', () => {
    renderCard(runningMeeting(), bob);
    expect(within(region('Agenda item')).getByText('Iterator helpers')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /the agenda$/ })).not.toBeInTheDocument();
  });

  it('opens the agenda beside the queue from its agenda strip', () => {
    const toggle = vi.fn();
    renderCard(runningMeeting(), bob, beside(false, toggle));
    const strip = region('Agenda item');
    expect(within(strip).getByText('Iterator helpers')).toBeInTheDocument();
    const show = within(strip).getByRole('button', { name: 'Show the agenda' });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    expect(show).toHaveAttribute('aria-keyshortcuts', 'a');
    fireEvent.click(show);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it('leaves the agenda strip out while the agenda is open, which has what it says', () => {
    renderCard(runningMeeting(), bob, beside(true));
    expect(screen.queryByRole('region', { name: 'Agenda item' })).not.toBeInTheDocument();
    expect(screen.queryByText('Iterator helpers')).not.toBeInTheDocument();
    expect(region('Speaking')).toBeInTheDocument();
  });

  it('invites people into the queue while nobody holds the floor', () => {
    renderCard(runningMeeting(), bob);
    expect(within(region('Speaking')).getByText(/nobody is speaking/i)).toBeInTheDocument();
  });

  // -- While no agenda item is current --

  /** Expect the card to say nothing of a queue that nobody is in. */
  function expectNothingOfTheQueue() {
    expect(screen.queryByRole('region', { name: 'Speaking' })).toBeNull();
    expect(screen.queryByText(/nobody is speaking/i)).toBeNull();
    expect(screen.queryByRole('region', { name: 'Up next' })).toBeNull();
  }

  describe('before the meeting has an agenda item', () => {
    /** A meeting not yet started, with nothing to start it on. */
    const newMeeting = (overrides: Partial<MeetingState> = {}) =>
      makeMeeting({ users: USERS, chairIds: ['github:alice'], ...overrides });

    it('says there is no agenda yet, and nothing about speaking or entering the queue', () => {
      renderCard(newMeeting(), bob);
      expect(region('No agenda yet')).toBeInTheDocument();
      expect(screen.queryByText('First up')).toBeNull();
      expectNothingOfTheQueue();
    });

    it('tells a chair what to do, with a link to the Agenda tab', () => {
      renderCard(newMeeting(), alice);
      expect(screen.getByText('Add agenda items, then start the meeting.')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Go to the Agenda' })).toHaveAttribute('href', '#agenda');
      expect(screen.queryByText(/preparing the agenda/i)).toBeNull();
    });

    it('tells a participant the chairs are preparing it, with no link', () => {
      renderCard(newMeeting(), bob);
      expect(screen.getByText('The chairs are preparing the agenda.')).toBeInTheDocument();
      expect(screen.queryByRole('link', { name: 'Go to the Agenda' })).toBeNull();
    });

    it('counts an agenda of only sessions as none, as there is still no item to start on', () => {
      renderCard(newMeeting({ agenda: [{ kind: 'session', id: 's-1', name: 'Morning', capacity: 120 }] }), alice);
      expect(region('No agenda yet')).toBeInTheDocument();
    });
  });

  describe('before the meeting starts, once it has an agenda item', () => {
    const readyMeeting = (overrides: Partial<MeetingState> = {}) =>
      makeMeeting({
        users: USERS,
        chairIds: ['github:alice'],
        agenda: [
          { kind: 'session', id: 's-1', name: 'Morning', capacity: 120 },
          { kind: 'item', id: 'item-1', name: 'Opening', presenterIds: ['github:carol'], durationMs: 5 * 60_000 },
          { kind: 'item', id: 'item-2', name: 'Iterator helpers', presenterIds: ['github:bob'] },
        ],
        ...overrides,
      });

    it('says so, and who will start it, in place of an empty queue', () => {
      renderCard(readyMeeting(), bob);
      expect(within(region('This meeting hasn’t started')).getByText('A chair will start it.')).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Agenda item' })).toBeNull();
      expectNothingOfTheQueue();
    });

    it('tells a chair that starting it is up to them', () => {
      renderCard(readyMeeting(), alice);
      const status = region('This meeting hasn’t started');
      expect(within(status).getByText('Start it when you’re ready.')).toBeInTheDocument();
      expect(within(status).queryByText('A chair will start it.')).toBeNull();
    });

    it('speaks to the whole room while a chair presents it', () => {
      renderCard(readyMeeting(), alice, null, [], true);
      expect(region('This meeting hasn’t started')).toHaveTextContent('A chair will start it.');
    });

    it('names the first item, with its presenters and estimate, passing over sessions', () => {
      renderCard(readyMeeting(), bob);
      const status = within(region('This meeting hasn’t started'));
      expect(status.getByRole('heading', { name: 'First up' })).toBeInTheDocument();
      expect(status.getByText('Opening')).toBeInTheDocument();
      expect(status.getByText('1')).toBeInTheDocument();
      expect(status.getByText('Carol')).toBeInTheDocument();
      expect(status.getByLabelText('Estimate: 5m')).toBeInTheDocument();
      expect(status.queryByText('Morning')).toBeNull();
      expect(status.queryByText('Iterator helpers')).toBeNull();
    });

    it('leaves out the estimate of a first item without one', () => {
      renderCard(readyMeeting({ agenda: [{ kind: 'item', id: 'i', name: 'Opening', presenterIds: [] }] }), bob);
      expect(screen.getByText('Opening')).toBeInTheDocument();
      expect(screen.queryByLabelText(/^Estimate/)).toBeNull();
    });

    it('opens the agenda beside the queue, while it is closed', () => {
      const toggle = vi.fn();
      const { unmount } = renderCard(readyMeeting(), bob, beside(false, toggle));
      fireEvent.click(within(region('This meeting hasn’t started')).getByRole('button', { name: 'Show the agenda' }));
      expect(toggle).toHaveBeenCalledTimes(1);
      unmount();

      // Open, the agenda has a switch of its own, but the card still says where things stand.
      renderCard(readyMeeting(), bob, beside(true));
      expect(region('This meeting hasn’t started')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Show the agenda' })).toBeNull();
    });
  });

  describe('while the meeting is paused between sessions', () => {
    const LUNCH = new Date(2026, 0, 1, 12, 0).toISOString();
    const pausedMeeting = (overrides: Partial<MeetingState> = {}) =>
      makeMeeting({
        users: USERS,
        chairIds: ['github:alice'],
        agenda: [
          { kind: 'session', id: 's-1', name: '*Morning*', capacity: 120 },
          { kind: 'item', id: 'item-1', name: 'Opening', presenterIds: [] },
          { kind: 'session', id: 's-2', name: '*Afternoon*', capacity: 120 },
          {
            kind: 'item',
            id: 'item-2',
            name: 'Iterator helpers',
            presenterIds: ['github:carol'],
            durationMs: 45 * 60_000,
          },
        ],
        current: pausedAfter('item-1', LUNCH),
        ...overrides,
      });
    const status = () => region('This meeting is paused');

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 0, 1, 12, 30));
    });

    it('says which session ended and when, and that a chair will resume it, in place of an empty queue', () => {
      renderCard(pausedMeeting(), bob);
      expect(status()).toHaveTextContent(
        `“Morning” ended at ${formatClockTime(LUNCH)}. A chair will resume the meeting.`,
      );
      expect(screen.queryByRole('region', { name: 'Agenda item' })).toBeNull();
      expectNothingOfTheQueue();
    });

    it('tells a chair that resuming it is up to them, but not while presenting to the room', () => {
      const { unmount } = renderCard(pausedMeeting(), alice);
      expect(status()).toHaveTextContent('Resume when you’re ready.');
      unmount();

      renderCard(pausedMeeting(), alice, null, [], true);
      expect(status()).toHaveTextContent('A chair will resume the meeting.');
    });

    it('names the item it will resume with, and its session', () => {
      renderCard(pausedMeeting(), bob);
      expect(within(status()).getByRole('heading', { name: 'Next up · Afternoon' })).toBeInTheDocument();
      expect(status()).toHaveTextContent('Item 2Iterator helpers');
      expect(within(status()).getByText('Carol')).toBeInTheDocument();
      expect(within(status()).getByLabelText('Estimate: 45m')).toBeInTheDocument();
    });

    it('says so if it paused on an earlier day', () => {
      vi.setSystemTime(new Date(2026, 0, 2, 9, 0));
      renderCard(pausedMeeting(), bob);
      expect(status()).toHaveTextContent(`“Morning” ended at ${formatClockTime(LUNCH)} yesterday.`);
    });

    it('says only when it paused once the session that ended is no longer on the agenda', () => {
      renderCard(pausedMeeting({ agenda: pausedMeeting().agenda.slice(2), current: pausedAfter(null, LUNCH) }), bob);
      expect(status()).toHaveTextContent(`It paused at ${formatClockTime(LUNCH)}.`);
      expect(status()).toHaveTextContent('Item 1Iterator helpers');
    });

    it('tells chairs what they can do once there is nothing left to resume with', () => {
      const agenda = pausedMeeting().agenda.slice(0, 2);
      const { unmount } = renderCard(pausedMeeting({ agenda }), alice);
      expect(status()).toHaveTextContent('There’s nothing left on the agenda. Add an item, or conclude the meeting.');
      expect(within(status()).queryByText(/^Next up/)).toBeNull();
      unmount();

      renderCard(pausedMeeting({ agenda }), bob);
      expect(status()).toHaveTextContent(/ended at [^.]+\.$/);
    });
  });

  describe('once the meeting has concluded', () => {
    const concludedMeeting = (overrides: Partial<MeetingState> = {}) =>
      makeMeeting({
        id: 'sparkly-baboons',
        users: USERS,
        chairIds: ['github:alice'],
        agenda: [{ kind: 'item', id: 'item-1', name: 'Opening', presenterIds: [] }],
        current: { topicSpeakers: [], startedAt: TEST_TIME },
        ...overrides,
      });

    const LOG: LogEntry[] = [
      { id: 'e-1', type: 'meeting-started', timestamp: TEST_TIME, chairId: 'github:alice' },
      {
        id: 'e-2',
        type: 'agenda-item-started',
        timestamp: TEST_TIME,
        chairId: 'github:alice',
        itemName: 'Opening',
        itemPresenterIds: [],
      },
    ];

    it('says so, in place of an empty queue, with a link to the Log tab', () => {
      renderCard(concludedMeeting(), bob, null, LOG);
      const status = within(region('This meeting has concluded'));
      expect(status.getByRole('link', { name: 'Read the Log' })).toHaveAttribute('href', '#log');
      expect(screen.queryByText('First up')).toBeNull();
      expectNothingOfTheQueue();
    });

    it('tells only chairs how to continue, as only they can add an item', () => {
      const { unmount } = renderCard(concludedMeeting(), bob, null, LOG);
      expect(screen.queryByText(/to continue/)).toBeNull();
      expect(screen.queryByRole('link', { name: 'Add an item' })).toBeNull();
      unmount();

      renderCard(concludedMeeting(), alice, null, LOG);
      const add = screen.getByRole('link', { name: 'Add an item' });
      expect(add).toHaveAttribute('href', '#agenda');
      expect(add.parentElement).toHaveTextContent('Add an item to continue.');
    });

    it('exports the log', () => {
      renderCard(concludedMeeting(), bob, null, LOG);
      fireEvent.click(screen.getByRole('button', { name: 'Export' }));
      expect(downloadFile).toHaveBeenCalledWith(
        expect.stringContaining('## Opening'),
        expect.stringMatching(/^sparkly-baboons-\d+\.md$/),
        'text/markdown',
      );
    });

    it('can’t export the log until it has loaded', () => {
      renderCard(concludedMeeting(), bob);
      expectUnavailable(screen.getByRole('button', { name: 'Export' }), 'The Log hasn’t loaded yet.');
    });

    it('has concluded even if its items have all been deleted since', () => {
      renderCard(concludedMeeting({ agenda: [] }), alice);
      expect(region('This meeting has concluded')).toBeInTheDocument();
      expect(screen.queryByText('No agenda yet')).toBeNull();
    });
  });
});

// -- The strip that stands in for the card on a phone --

describe('NowStrip', () => {
  /**
   * Render the strip as `viewer` sees it while Bob has the floor, for a
   * question saved, still being written (`pending`), the same while Bob is
   * `disconnected`, or marked EOM.
   */
  function renderStrip(state: 'saved' | 'pending' | 'disconnected' | 'eom', viewer: User = alice) {
    const question: QueueEntry = {
      id: 'turn',
      type: 'question',
      topic: 'Clarifying Question',
      userId: 'github:bob',
      ...(state === 'saved' ? {} : { [state]: true }),
      ...(state === 'disconnected' ? { pending: true } : {}),
    };
    const { pending, disconnected, eom } = question;
    const { container } = render(
      <TestMeetingProvider
        meeting={runningMeeting({
          current: {
            ...RUNNING_CURRENT,
            speaker: { ...speakerOf(question), pending, disconnected, eom },
            topicSpeakers: [{ ...question, startTime: TEST_TIME }],
          },
        })}
        user={viewer}
      >
        <NowStrip />
      </TestMeetingProvider>,
    );
    return container;
  }

  it('gives the speaker’s topic, and how long they have been speaking', () => {
    const strip = renderStrip('saved');
    expect(strip).toHaveTextContent(/Clarifying Question\s*\d+:\d\d/);
    expect(within(strip).queryByText('EOM')).toBeNull();
    expect(strip.querySelector('.tcq-typing-dots')).not.toBeInTheDocument();
  });

  it('has typing dots in its place until they have saved one', () => {
    const strip = renderStrip('pending');
    expect(strip).not.toHaveTextContent('Clarifying Question');
    expect(strip.querySelector('.tcq-typing-dots')).toBeInTheDocument();
    expect(strip).not.toHaveTextContent('Disconnected');
  });

  it('says after them when the speaker is disconnected', () => {
    expect(renderStrip('disconnected')).toHaveTextContent(/^Bob.*Disconnected/);
  });

  it('marks the viewer’s own turn, as the card does, and nobody else’s', () => {
    expect(renderStrip('saved', bob).querySelector('[data-own-turn]')).toBeInTheDocument();
    expect(renderStrip('saved', carol).querySelector('[data-own-turn]')).toBeNull();
  });

  it('labels an EOM entry, and has no clock for it', () => {
    const strip = renderStrip('eom');
    expect(strip).toHaveTextContent(/EOM\s*Clarifying Question/);
    expect(strip).not.toHaveTextContent(/\d:\d\d/);
  });
});
