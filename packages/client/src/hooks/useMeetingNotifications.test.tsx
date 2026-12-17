import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import type {
  CurrentSpeaker,
  MeetingState,
  User,
  AgendaEntry,
  AgendaItem,
  QueueEntry,
  CurrentTopic,
  UserKey,
  PointOfOrder,
  PollRequest,
} from '@tcq/shared';
import { MS_PER_MINUTE, asUserKey } from '@tcq/shared';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { PreferencesProvider, type NotificationPrefs } from '../contexts/PreferencesContext.js';
import { makeMeeting as buildMeeting, pausedAfter } from '../test/makeMeeting.js';
import { useMeetingNotifications } from './useMeetingNotifications.js';
import { formatLocalDateTime } from '../lib/timeFormat.js';

const alice: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: '',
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

function makeMeeting(overrides: Partial<MeetingState> = {}): MeetingState {
  return buildMeeting(overrides, {
    id: 'm',
    users: { 'github:alice': alice, 'github:bob': bob },
    chairIds: ['github:alice'],
  });
}

/** A time that many seconds after the test meeting last changed. */
const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds)).toISOString();

/** Where a click on a notification about the test meeting should lead. */
const MEETING_DATA = { url: '/meeting/m' };

/** `meeting` as it stands after the delta with the given `version`. */
function atVersion(meeting: MeetingState, version: number): MeetingState {
  return { ...meeting, operational: { ...meeting.operational, version } };
}

/** A speaker turn, which the server gives a fresh `id` each time someone takes the floor. */
function speakerTurn(id: string): CurrentSpeaker {
  return {
    id,
    userId: 'github:bob',
    type: 'topic',
    topic: 'bob topic',
    source: 'queue',
    startTime: '2026-01-01T00:00:00.000Z',
  };
}

/** Seed the PreferencesContext's initial state synchronously via localStorage. */
function seedPreferences(opts: { enabled: boolean; prefs?: Partial<NotificationPrefs> } = { enabled: false }) {
  localStorage.setItem('tcq-notifications-enabled', String(opts.enabled));
  if (opts.prefs) {
    const full: NotificationPrefs = {
      onCalledToSpeak: true,
      onMyTurnToSpeak: true,
      onMyAgendaItemNext: true,
      onMeetingStarted: true,
      onAgendaAdvance: true,
      onPollStarted: true,
      onPollRequested: false,
      onClarifyingQuestionOnMyTopic: true,
      onPointOfOrder: false,
      onAgendaItemOverrun: false,
      ...opts.prefs,
    };
    localStorage.setItem('tcq-notification-prefs', JSON.stringify(full));
  }
}

function HookRunner() {
  useMeetingNotifications();
  return null;
}

/** Renders a scene with the hook, using an already-seeded PreferencesProvider. */
function Scene({
  meeting,
  user = alice,
  children,
}: {
  meeting: MeetingState | null;
  user?: User | null;
  children?: ReactNode;
}) {
  return (
    <PreferencesProvider>
      <TestMeetingProvider meeting={meeting} user={user}>
        <HookRunner />
        {children}
      </TestMeetingProvider>
    </PreferencesProvider>
  );
}

let notificationCtor: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  notificationCtor = vi.fn();
  // Stub global Notification: capture constructor calls, permission granted by default.
  vi.stubGlobal(
    'Notification',
    Object.assign(notificationCtor, {
      permission: 'granted' as NotificationPermission,
      requestPermission: vi.fn(async () => 'granted' as NotificationPermission),
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useMeetingNotifications', () => {
  it('does not fire on the first state load', () => {
    seedPreferences({ enabled: true });
    const initial = makeMeeting({ current: { topicSpeakers: [], agendaItemId: 'a' } });
    render(<Scene meeting={initial} />);
    expect(notificationCtor).not.toHaveBeenCalled();
  });

  it('fires "Agenda advanced" when currentAgendaItemId changes after the meeting has started', () => {
    seedPreferences({ enabled: true });
    const agenda: AgendaItem[] = [
      { kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:alice'] },
      { kind: 'item', id: 'b', name: 'Discussion', presenterIds: ['github:bob'] },
    ];
    const prev = makeMeeting({ agenda, current: { topicSpeakers: [], agendaItemId: 'a' } });
    const { rerender } = render(<Scene meeting={prev} />);

    const next = makeMeeting({
      agenda,
      current: { topicSpeakers: [], agendaItemId: 'b', agendaItemStartTime: '2026-01-01T01:00:00.000Z' },
    });
    rerender(<Scene meeting={next} />);

    expect(notificationCtor).toHaveBeenCalledWith('Agenda advanced', {
      body: 'Now discussing: Discussion',
      tag: 'm:agenda-advanced:b:2026-01-01T01:00:00.000Z',
      data: MEETING_DATA,
    });
    // Mutually exclusive with "Meeting started" — that title shouldn't fire.
    const startedCalls = notificationCtor.mock.calls.filter(([title]) => title === 'Meeting started');
    expect(startedCalls).toHaveLength(0);
  });

  it('shows date-times in the body in local time', () => {
    seedPreferences({ enabled: true });
    const agenda: AgendaItem[] = [
      { kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:alice'] },
      { kind: 'item', id: 'b', name: 'Break until 2026-12-08T10:00[America/New_York]', presenterIds: [] },
    ];
    const prev = makeMeeting({ agenda, current: { topicSpeakers: [], agendaItemId: 'a' } });
    const { rerender } = render(<Scene meeting={prev} />);
    rerender(<Scene meeting={makeMeeting({ agenda, current: { topicSpeakers: [], agendaItemId: 'b' } })} />);

    // Plain text collapses whitespace, including the narrow no-break space
    // some locales put before AM or PM.
    const local = formatLocalDateTime(Date.UTC(2026, 11, 8, 15), { hasSeconds: false }).replace(/\s+/g, ' ');
    expect(notificationCtor).toHaveBeenCalledWith(
      'Agenda advanced',
      expect.objectContaining({ body: `Now discussing: Break until ${local}` }),
    );
  });

  it('fires "Meeting started" (not "Agenda advanced") on the first agenda item transition', () => {
    seedPreferences({ enabled: true });
    const agenda: AgendaItem[] = [{ kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:alice'] }];
    const prev = makeMeeting({ agenda });
    const { rerender } = render(<Scene meeting={prev} />);

    const now = '2026-01-01T01:00:00.000Z';
    const next = makeMeeting({
      agenda,
      current: { topicSpeakers: [], startedAt: now, agendaItemId: 'a', agendaItemStartTime: now },
    });
    rerender(<Scene meeting={next} />);

    expect(notificationCtor).toHaveBeenCalledWith('Meeting started', {
      body: 'First item: Opening',
      tag: 'm:meeting-started:a:2026-01-01T01:00:00.000Z',
      data: MEETING_DATA,
    });
    const advancedCalls = notificationCtor.mock.calls.filter(([title]) => title === 'Agenda advanced');
    expect(advancedCalls).toHaveLength(0);
  });

  it('says what is being discussed, not what came first, when the page slept through the start', () => {
    seedPreferences({ enabled: true });
    const agenda: AgendaItem[] = ['Opening', 'Discussion'].map((name) => ({
      kind: 'item',
      id: name,
      name,
      presenterIds: ['github:bob'],
    }));
    const { rerender } = render(<Scene meeting={makeMeeting({ agenda })} />);
    const current = {
      topicSpeakers: [],
      startedAt: '2026-01-01T01:00:00.000Z',
      agendaItemId: 'Discussion',
      agendaItemStartTime: '2026-01-01T01:20:00.000Z',
    };
    rerender(<Scene meeting={makeMeeting({ agenda, current })} />);

    expect(notificationCtor).toHaveBeenCalledExactlyOnceWith(
      'Meeting started',
      expect.objectContaining({ body: 'Now discussing: Discussion' }),
    );
  });

  it('fires "Poll started" when a poll becomes active', () => {
    seedPreferences({ enabled: true });
    // Bob is the chair who started the poll; alice (the current user) is a
    // participant and should be notified.
    const prev = makeMeeting();
    const { rerender } = render(<Scene meeting={prev} user={alice} />);

    const next = makeMeeting({
      poll: {
        options: [],
        reactions: [],
        startTime: '2026-01-01T01:00:00.000Z',
        startChairId: 'github:bob',
        topic: 'Should we break?',
        multiSelect: true,
      },
    });
    rerender(<Scene meeting={next} user={alice} />);

    expect(notificationCtor).toHaveBeenCalledWith('Poll started', {
      body: 'Topic: Should we break?',
      tag: 'm:poll-started:2026-01-01T01:00:00.000Z',
      data: MEETING_DATA,
    });
  });

  it('does NOT fire "Poll started" for the chair who started it', () => {
    seedPreferences({ enabled: true });
    // Alice (the current user) is the chair starting the poll — she shouldn't
    // be notified about her own action.
    const prev = makeMeeting();
    const { rerender } = render(<Scene meeting={prev} user={alice} />);

    const next = makeMeeting({
      poll: {
        options: [],
        reactions: [],
        startTime: new Date().toISOString(),
        startChairId: 'github:alice',
        topic: 'Should we break?',
        multiSelect: true,
      },
    });
    rerender(<Scene meeting={next} user={alice} />);

    const pollCalls = notificationCtor.mock.calls.filter(([title]) => title === 'Poll started');
    expect(pollCalls).toHaveLength(0);
  });

  it('fires "Clarifying question" when someone queues one on your current topic', () => {
    seedPreferences({ enabled: true });
    // Alice is the current-topic author via t1; no prior question entries.
    const aliceTopic: CurrentTopic = {
      speakerId: 't1',
      userId: 'github:alice',
      topic: 'my topic',
      startTime: '2026-01-01T00:00:00.000Z',
    };
    const prev = makeMeeting({
      current: { topicSpeakers: [], topic: aliceTopic },
    });
    const { rerender } = render(<Scene meeting={prev} user={alice} />);

    const next = makeMeeting({
      queue: {
        entries: { q1: { id: 'q1', type: 'question', topic: 'why?', userId: 'github:bob' } },
        orderedIds: ['q1'],
        closed: false,
      },
      current: { topicSpeakers: [], topic: aliceTopic },
    });
    rerender(<Scene meeting={next} user={alice} />);

    expect(notificationCtor).toHaveBeenCalledWith('Clarifying Question', {
      body: 'Bob · why?',
      tag: 'm:clarifying-question:q1',
      data: MEETING_DATA,
    });
  });

  it('does NOT fire "Clarifying question" for one you queued on your own topic', () => {
    seedPreferences({ enabled: true });
    const aliceTopic: CurrentTopic = {
      speakerId: 't1',
      userId: 'github:alice',
      topic: 'my topic',
      startTime: '2026-01-01T00:00:00.000Z',
    };
    const { rerender } = render(<Scene meeting={makeMeeting({ current: { topicSpeakers: [], topic: aliceTopic } })} />);

    const next = makeMeeting({
      queue: {
        entries: { q1: { id: 'q1', type: 'question', topic: 'to be clear', userId: 'github:alice' } },
        orderedIds: ['q1'],
        closed: false,
      },
      current: { topicSpeakers: [], topic: aliceTopic },
    });
    rerender(<Scene meeting={next} />);

    // Being at the head of the queue, it is next, and only that is said.
    expect(notificationCtor.mock.calls.map(([title]) => title)).toEqual(['You’re up next']);
  });

  it('names only the author of a clarifying question that is still being typed', () => {
    seedPreferences({ enabled: true });
    // Alice is the current-topic author via t1; no prior question entries.
    const aliceTopic: CurrentTopic = {
      speakerId: 't1',
      userId: 'github:alice',
      topic: 'my topic',
      startTime: '2026-01-01T00:00:00.000Z',
    };
    const prev = makeMeeting({
      current: { topicSpeakers: [], topic: aliceTopic },
    });
    const { rerender } = render(<Scene meeting={prev} user={alice} />);

    const next = makeMeeting({
      queue: {
        entries: {
          q1: { id: 'q1', type: 'question', topic: 'Clarifying Question', userId: 'github:bob', pending: true },
        },
        orderedIds: ['q1'],
        closed: false,
      },
      current: { topicSpeakers: [], topic: aliceTopic },
    });
    rerender(<Scene meeting={next} user={alice} />);

    expect(notificationCtor).toHaveBeenCalledWith('Clarifying Question', {
      body: 'Bob',
      tag: 'm:clarifying-question:q1',
      data: MEETING_DATA,
    });
  });

  it('does NOT fire "Clarifying question" when the current topic is not yours', () => {
    seedPreferences({ enabled: true });
    // Bob is the current-topic author; a question from another user shouldn't
    // notify Alice because the topic isn't hers.
    const bobTopic: CurrentTopic = {
      speakerId: 't1',
      userId: 'github:bob',
      topic: "bob's",
      startTime: '2026-01-01T00:00:00.000Z',
    };
    const prev = makeMeeting({
      current: { topicSpeakers: [], topic: bobTopic },
    });
    const { rerender } = render(<Scene meeting={prev} user={alice} />);

    const next = makeMeeting({
      queue: {
        entries: { q1: { id: 'q1', type: 'question', topic: 'why?', userId: 'github:carol' } },
        orderedIds: ['q1'],
        closed: false,
      },
      current: { topicSpeakers: [], topic: bobTopic },
    });
    rerender(<Scene meeting={next} user={alice} />);

    const qCalls = notificationCtor.mock.calls.filter(([title]) => title === 'Clarifying Question');
    expect(qCalls).toHaveLength(0);
  });

  it('fires "You\'re up next" when the head of the queue becomes your entry', () => {
    seedPreferences({ enabled: true });
    const current = { topicSpeakers: [], speaker: speakerTurn('s1') };
    const prev = makeMeeting({
      queue: {
        entries: { q1: { id: 'q1', type: 'topic', topic: 'bob topic', userId: 'github:bob' } },
        orderedIds: ['q1'],
        closed: false,
      },
      current,
    });
    const { rerender } = render(<Scene meeting={prev} />);

    const next = makeMeeting({
      queue: {
        entries: {
          q1: { id: 'q1', type: 'topic', topic: 'bob topic', userId: 'github:bob' },
          q2: { id: 'q2', type: 'topic', topic: 'my turn', userId: 'github:alice' },
        },
        orderedIds: ['q2', 'q1'],
        closed: false,
      },
      current,
    });
    rerender(<Scene meeting={next} />);

    expect(notificationCtor).toHaveBeenCalledWith('You’re up next', {
      body: 'my turn',
      tag: 'm:queue-next:q2:s1',
      data: MEETING_DATA,
    });
  });

  describe('called to speak', () => {
    /** A turn of Alice's that began with an entry being called from the queue. */
    const myTurn: CurrentSpeaker = { ...speakerTurn('q2'), userId: asUserKey('github:alice'), topic: 'my turn' };

    /** The meeting while `speaker` has the floor, which `by` gave them. */
    const during = (speaker: CurrentSpeaker | undefined, by = asUserKey('github:bob')) =>
      makeMeeting({
        current: { topicSpeakers: [], agendaItemId: 'a', speaker },
        operational: { ...makeMeeting().operational, lastAdvancementBy: by },
      });

    it('fires "It’s your turn to speak" when your entry is called', () => {
      seedPreferences({ enabled: true });
      const { rerender } = render(<Scene meeting={during(speakerTurn('q1'))} />);
      rerender(<Scene meeting={during(myTurn)} />);

      expect(notificationCtor).toHaveBeenCalledExactlyOnceWith('It’s your turn to speak', {
        body: 'my turn',
        tag: 'm:called:q2:2026-01-01T00:00:00.000Z',
        data: MEETING_DATA,
      });
    });

    it('fires when nobody was speaking before you', () => {
      seedPreferences({ enabled: true });
      const { rerender } = render(<Scene meeting={during(undefined)} />);
      rerender(<Scene meeting={during(myTurn)} />);

      expect(notificationCtor.mock.calls.map(([title]) => title)).toEqual(['It’s your turn to speak']);
    });

    it('says nothing more as your turn goes on, such as when you reword your topic', () => {
      seedPreferences({ enabled: true });
      const { rerender } = render(<Scene meeting={during(myTurn)} />);
      rerender(<Scene meeting={during({ ...myTurn, topic: 'my turn, reworded' })} />);

      expect(notificationCtor).not.toHaveBeenCalled();
    });

    it.each<[string, CurrentSpeaker]>([
      ['somebody else is called', speakerTurn('q2')],
      ['your EOM entry is called, as you aren’t to speak', { ...myTurn, eom: true }],
      ['your agenda item starts, which "Agenda advanced" says', { ...myTurn, source: 'agenda' }],
    ])('does NOT fire when %s', (_when, speaker) => {
      seedPreferences({ enabled: true });
      const { rerender } = render(<Scene meeting={during(speakerTurn('q1'))} />);
      rerender(<Scene meeting={during(speaker)} />);

      expect(notificationCtor).not.toHaveBeenCalled();
    });

    it('does NOT fire for a chair who called themselves', () => {
      seedPreferences({ enabled: true });
      const { rerender } = render(<Scene meeting={during(speakerTurn('q1'))} />);
      rerender(<Scene meeting={during(myTurn, asUserKey('github:alice'))} />);

      expect(notificationCtor).not.toHaveBeenCalled();
    });

    it('does NOT fire when its preference is off', () => {
      seedPreferences({ enabled: true, prefs: { onCalledToSpeak: false } });
      const { rerender } = render(<Scene meeting={during(speakerTurn('q1'))} />);
      rerender(<Scene meeting={during(myTurn)} />);

      expect(notificationCtor).not.toHaveBeenCalled();
    });
  });

  it('fires "Your agenda item is next" when the upcoming agenda item is yours', () => {
    seedPreferences({ enabled: true });
    const current = { topicSpeakers: [], agendaItemId: 'a', agendaItemStartTime: '2026-01-01T01:00:00.000Z' };
    const prev = makeMeeting({
      agenda: [{ kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:bob'] }],
      current,
    });
    const { rerender } = render(<Scene meeting={prev} />);

    const agenda: AgendaItem[] = [
      { kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:bob'] },
      { kind: 'item', id: 'b', name: 'My item', presenterIds: ['github:alice'] },
    ];
    const next = makeMeeting({ agenda, current });
    rerender(<Scene meeting={next} />);

    expect(notificationCtor).toHaveBeenCalledWith('Your agenda item is next', {
      body: 'My item',
      tag: 'm:agenda-next:b:2026-01-01T01:00:00.000Z',
      data: MEETING_DATA,
    });
  });

  it('tells each pause apart when your agenda item becomes the one to resume with', () => {
    seedPreferences({ enabled: true });
    const opening: AgendaItem = { kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:bob'] };
    const mine: AgendaItem = { kind: 'item', id: 'b', name: 'My item', presenterIds: ['github:alice'] };
    const pauses = ['2026-01-01T12:00:00.000Z', '2026-01-02T12:00:00.000Z'];
    for (const since of pauses) {
      const current = pausedAfter('a', since);
      const { rerender, unmount } = render(<Scene meeting={makeMeeting({ agenda: [opening], current })} />);
      rerender(<Scene meeting={makeMeeting({ agenda: [opening, mine], current })} />);
      unmount();
    }
    expect(notificationCtor.mock.calls.map(([, options]) => options.tag)).toEqual(
      pauses.map((since) => `m:agenda-next:b:${since}`),
    );
  });

  it('says nothing when the upcoming agenda item is somebody else’s', () => {
    seedPreferences({ enabled: true });
    const current = { topicSpeakers: [], agendaItemId: 'a', agendaItemStartTime: '2026-01-01T01:00:00.000Z' };
    const opening: AgendaItem = { kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:alice'] };
    const { rerender } = render(<Scene meeting={makeMeeting({ agenda: [opening], current })} />);

    const agenda: AgendaItem[] = [opening, { kind: 'item', id: 'b', name: 'Bob’s item', presenterIds: ['github:bob'] }];
    rerender(<Scene meeting={makeMeeting({ agenda, current })} />);

    expect(notificationCtor).not.toHaveBeenCalled();
  });

  it('fires "Agenda advanced" (not "Meeting started") when a concluded meeting resumes with a new item', () => {
    seedPreferences({ enabled: true });
    const agenda: AgendaItem[] = [{ kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:bob'] }];
    const startedAt = '2026-01-01T01:00:00.000Z';
    const { rerender } = render(<Scene meeting={makeMeeting({ agenda, current: { topicSpeakers: [], startedAt } })} />);
    const added: AgendaItem = { kind: 'item', id: 'b', name: 'Follow-up', presenterIds: ['github:bob'] };
    rerender(
      <Scene
        meeting={makeMeeting({
          agenda: [...agenda, added],
          current: { topicSpeakers: [], startedAt, agendaItemId: 'b' },
        })}
      />,
    );

    expect(notificationCtor.mock.calls.map(([title]) => title)).toEqual(['Agenda advanced']);
  });

  it('says nothing as the meeting pauses, and fires "Agenda advanced" (not "Meeting started") as it resumes', () => {
    seedPreferences({ enabled: true });
    const agenda: AgendaEntry[] = [
      { kind: 'session', id: 's1', name: 'Morning', capacity: 60 },
      { kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:bob'] },
      { kind: 'session', id: 's2', name: 'Afternoon', capacity: 60 },
      { kind: 'item', id: 'b', name: 'My item', presenterIds: ['github:alice'] },
    ];
    const running = { topicSpeakers: [], startedAt: '2026-01-01T01:00:00.000Z' };
    const { rerender } = render(
      <Scene meeting={makeMeeting({ agenda, current: { ...running, agendaItemId: 'a' } })} />,
    );
    rerender(<Scene meeting={makeMeeting({ agenda, current: pausedAfter('a') })} />);
    expect(notificationCtor).not.toHaveBeenCalled();

    rerender(<Scene meeting={makeMeeting({ agenda, current: { ...running, agendaItemId: 'b' } })} />);
    expect(notificationCtor.mock.calls.map(([title]) => title)).toEqual(['Agenda advanced']);
  });

  it('says nothing of the first agenda item being next once the meeting has concluded', () => {
    seedPreferences({ enabled: true });
    const agenda: AgendaItem[] = [{ kind: 'item', id: 'a', name: 'My item', presenterIds: ['github:alice'] }];
    const startedAt = '2026-01-01T01:00:00.000Z';
    const { rerender } = render(
      <Scene meeting={makeMeeting({ agenda, current: { topicSpeakers: [], startedAt, agendaItemId: 'a' } })} />,
    );
    rerender(<Scene meeting={makeMeeting({ agenda, current: { topicSpeakers: [], startedAt } })} />);

    expect(notificationCtor).not.toHaveBeenCalled();
  });

  it('fires "Your agenda item is next" when you are a co-presenter', () => {
    seedPreferences({ enabled: true });
    const prev = makeMeeting({
      agenda: [{ kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:bob'] }],
      current: { topicSpeakers: [], agendaItemId: 'a' },
    });
    const { rerender } = render(<Scene meeting={prev} />);

    // Upcoming item has bob as first presenter and alice as co-presenter.
    const agenda: AgendaItem[] = [
      { kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:bob'] },
      { kind: 'item', id: 'b', name: 'Joint item', presenterIds: ['github:bob', 'github:alice'] },
    ];
    const next = makeMeeting({ agenda, current: { topicSpeakers: [], agendaItemId: 'a' } });
    rerender(<Scene meeting={next} />);

    expect(notificationCtor).toHaveBeenCalledWith(
      'Your agenda item is next',
      expect.objectContaining({ body: 'Joint item' }),
    );
  });

  it('fires "Point of order" when someone else raises one', () => {
    seedPreferences({ enabled: true, prefs: { onPointOfOrder: true } });
    const prev = makeMeeting({});
    const { rerender } = render(<Scene meeting={prev} />);

    const point: PointOfOrder = {
      id: 'p1',
      userId: 'github:bob',
      reason: 'No sound',
      raisedAt: at(1),
    };
    rerender(<Scene meeting={makeMeeting({ pointsOfOrder: [point] })} />);
    expect(notificationCtor).toHaveBeenCalledExactlyOnceWith('Point of Order', {
      body: 'Bob · No sound',
      tag: 'm:point-of-order:p1',
      data: MEETING_DATA,
    });

    // It is the same one once it is reworded, and once another comes down.
    const other = { ...point, id: 'p2', userId: asUserKey('github:alice') };
    rerender(<Scene meeting={makeMeeting({ pointsOfOrder: [{ ...point, reason: 'Still no sound' }, other] })} />);
    rerender(<Scene meeting={makeMeeting({ pointsOfOrder: [point] })} />);
    expect(notificationCtor).toHaveBeenCalledOnce();
  });

  it('isolates the right-to-left names and topics that a body holds', () => {
    seedPreferences({ enabled: true, prefs: { onPointOfOrder: true } });
    const users = { 'github:alice': alice, 'github:bob': { ...bob, name: 'ليلى' } };
    const { rerender } = render(<Scene meeting={makeMeeting({ users })} />);

    const point: PointOfOrder = { id: 'p1', userId: 'github:bob', reason: '3 **مشاكل** في الصوت', raisedAt: at(1) };
    rerender(<Scene meeting={makeMeeting({ users, pointsOfOrder: [point] })} />);
    expect(notificationCtor).toHaveBeenCalledExactlyOnceWith(
      'Point of Order',
      expect.objectContaining({ body: '\u2068ليلى\u2069 · \u20683 مشاكل في الصوت\u2069' }),
    );
  });

  it('names only who raised a point of order while they are still writing the reason', () => {
    seedPreferences({ enabled: true, prefs: { onPointOfOrder: true } });
    const { rerender } = render(<Scene meeting={makeMeeting({})} />);
    const point = {
      id: 'p1',
      userId: asUserKey('github:bob'),
      reason: 'Point of Order',
      raisedAt: at(1),
      pending: true,
    };
    rerender(<Scene meeting={makeMeeting({ pointsOfOrder: [point] })} />);
    expect(notificationCtor).toHaveBeenCalledExactlyOnceWith(
      'Point of Order',
      expect.objectContaining({ body: 'Bob' }),
    );
  });

  it('does NOT fire "Point of order" when you raised it yourself', () => {
    seedPreferences({ enabled: true, prefs: { onPointOfOrder: true } });
    const prev = makeMeeting({});
    const { rerender } = render(<Scene meeting={prev} />);

    const point: PointOfOrder = {
      id: 'p1',
      userId: 'github:alice',
      reason: 'No sound',
      raisedAt: at(1),
    };
    rerender(<Scene meeting={makeMeeting({ pointsOfOrder: [point] })} />);
    expect(notificationCtor).not.toHaveBeenCalled();
  });

  it('doesn’t fire again as a concluded meeting is continued, nor for those raised while only chairs could see them', () => {
    seedPreferences({
      enabled: true,
      prefs: { onPointOfOrder: true, onAgendaAdvance: false, onMeetingStarted: false },
    });
    const raised = (id: string, seconds: number): PointOfOrder => ({
      id,
      userId: 'github:bob',
      reason: `Point ${id}`,
      raisedAt: at(seconds),
    });
    const agenda: AgendaItem[] = [{ kind: 'item', id: 'a', name: 'A', presenterIds: [] }];
    const startedAt = at(0);
    const running = { topicSpeakers: [], startedAt, agendaItemId: 'a' };
    const concluded = { topicSpeakers: [], startedAt };
    /** The meeting as Alice’s page has it, last changed that many seconds in. */
    const changed = (seconds: number, current: MeetingState['current'], pointsOfOrder?: PointOfOrder[]) =>
      buildMeeting(
        { agenda, current, pointsOfOrder, operational: { lastActivityTime: at(seconds) } },
        { id: 'm', users: { 'github:alice': alice, 'github:bob': bob } },
      );
    const bodies = () => notificationCtor.mock.calls.map(([, { body }]) => body);

    const { rerender } = render(<Scene meeting={changed(0, running)} />);
    rerender(<Scene meeting={changed(1, running, [raised('p1', 1)])} />);
    expect(bodies()).toEqual(['Bob · Point p1']);

    rerender(<Scene meeting={changed(2, concluded)} />);
    // Another is raised, of which her page hears only that something changed.
    rerender(<Scene meeting={changed(3, concluded)} />);
    rerender(<Scene meeting={changed(4, pausedAfter('a'), [raised('p1', 1), raised('p2', 3)])} />);
    expect(bodies()).toEqual(['Bob · Point p1']);

    rerender(<Scene meeting={changed(5, pausedAfter('a'), [raised('p1', 1), raised('p2', 3), raised('p3', 5)])} />);
    expect(bodies()).toEqual(['Bob · Point p1', 'Bob · Point p3']);
  });

  // Undoing Next speaker returns the current speaker's entry to the queue.
  it('does not fire for a clarifying question returned to the queue, which everyone has already heard about', () => {
    seedPreferences({ enabled: true });
    const topic = {
      speakerId: 't1',
      userId: asUserKey('github:alice'),
      topic: 'my topic',
      startTime: '2026-01-01T00:00:00.000Z',
    };
    const advanced = makeMeeting({
      current: { topicSpeakers: [], agendaItemId: 'a', topic, speaker: { ...speakerTurn('e1'), type: 'question' } },
    });
    const undone = makeMeeting({
      current: { topicSpeakers: [], agendaItemId: 'a', topic, speaker: speakerTurn('t1') },
      queue: {
        entries: { e1: { id: 'e1', type: 'question', topic: 'bob topic', userId: asUserKey('github:bob') } },
        orderedIds: ['e1'],
        closed: false,
      },
    });

    const { rerender } = render(<Scene meeting={advanced} />);
    rerender(<Scene meeting={undone} />);

    expect(notificationCtor).not.toHaveBeenCalled();
  });

  it('fires nothing when notifications are disabled', () => {
    seedPreferences({ enabled: false });
    const agenda: AgendaItem[] = [
      { kind: 'item', id: 'a', name: 'A', presenterIds: ['github:alice'] },
      { kind: 'item', id: 'b', name: 'B', presenterIds: ['github:alice'] },
    ];
    const prev = makeMeeting({ agenda, current: { topicSpeakers: [], agendaItemId: 'a' } });
    const { rerender } = render(<Scene meeting={prev} />);

    const next = makeMeeting({ agenda, current: { topicSpeakers: [], agendaItemId: 'b' } });
    rerender(<Scene meeting={next} />);

    expect(notificationCtor).not.toHaveBeenCalled();
  });

  it('respects per-event toggles (agenda-advance off)', () => {
    seedPreferences({ enabled: true, prefs: { onAgendaAdvance: false } });
    const agenda: AgendaItem[] = [
      { kind: 'item', id: 'a', name: 'A', presenterIds: ['github:bob'] },
      { kind: 'item', id: 'b', name: 'B', presenterIds: ['github:bob'] },
    ];
    const prev = makeMeeting({ agenda, current: { topicSpeakers: [], agendaItemId: 'a' } });
    const { rerender } = render(<Scene meeting={prev} />);

    const next = makeMeeting({ agenda, current: { topicSpeakers: [], agendaItemId: 'b' } });
    rerender(<Scene meeting={next} />);

    const advanceCalls = notificationCtor.mock.calls.filter(([title]) => title === 'Agenda advanced');
    expect(advanceCalls).toHaveLength(0);
  });

  it('fires "Over its estimate" when the current agenda item crosses its estimate', () => {
    vi.useFakeTimers();
    try {
      seedPreferences({ enabled: true, prefs: { onAgendaItemOverrun: true } });
      const now = new Date('2026-04-19T10:00:00Z').getTime();
      vi.setSystemTime(now);
      const agenda: AgendaItem[] = [
        {
          kind: 'item',
          id: 'a',
          name: 'Opening',
          presenterIds: ['github:alice'],
          durationMs: 5 * MS_PER_MINUTE,
        },
      ]; // 5-minute estimate
      const meeting = makeMeeting({
        agenda,
        current: {
          topicSpeakers: [],
          agendaItemId: 'a',
          agendaItemStartTime: new Date(now).toISOString(),
        },
      });

      render(<Scene meeting={meeting} />);

      // Nothing has fired yet — timer is pending.
      expect(notificationCtor).not.toHaveBeenCalled();

      // Advance 5 minutes + a tick. The timer should fire.
      vi.advanceTimersByTime(5 * 60_000 + 1);

      expect(notificationCtor).toHaveBeenCalledWith('Over its estimate', {
        body: '“Opening” is over its 5m estimate.',
        tag: 'm:overrun:a:2026-04-19T10:00:00.000Z',
        data: MEETING_DATA,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('fires "Over its estimate" at an exact sub-minute deadline and names the rounded estimate', () => {
    vi.useFakeTimers();
    try {
      seedPreferences({ enabled: true, prefs: { onAgendaItemOverrun: true } });
      const now = new Date('2026-04-19T10:00:00Z').getTime();
      vi.setSystemTime(now);
      // A previously completed item (exact realised duration 4m 40s) that
      // the chair has reordered back to become current again.
      const durationMs = 4 * MS_PER_MINUTE + 40_000;
      const agenda: AgendaItem[] = [
        { kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:alice'], durationMs },
      ];
      const meeting = makeMeeting({
        agenda,
        current: {
          topicSpeakers: [],
          agendaItemId: 'a',
          agendaItemStartTime: new Date(now).toISOString(),
        },
      });

      render(<Scene meeting={meeting} />);

      vi.advanceTimersByTime(durationMs - 1);
      expect(notificationCtor).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(notificationCtor).toHaveBeenCalledWith(
        'Over its estimate',
        expect.objectContaining({ body: '“Opening” is over its 5m estimate.' }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not fire "Over its estimate" retroactively when the item was already overrun at load', () => {
    vi.useFakeTimers();
    try {
      seedPreferences({ enabled: true, prefs: { onAgendaItemOverrun: true } });
      const now = new Date('2026-04-19T10:30:00Z').getTime();
      vi.setSystemTime(now);
      const agenda: AgendaItem[] = [
        {
          kind: 'item',
          id: 'a',
          name: 'Opening',
          presenterIds: ['github:alice'],
          durationMs: 5 * MS_PER_MINUTE,
        },
      ];
      // Start time was 30 minutes ago — deadline is 25 minutes in the past.
      const meeting = makeMeeting({
        agenda,
        current: {
          topicSpeakers: [],
          agendaItemId: 'a',
          agendaItemStartTime: new Date(now - 30 * 60_000).toISOString(),
        },
      });

      render(<Scene meeting={meeting} />);

      // Advance a full hour — nothing should fire because the overrun had
      // already happened before the page loaded.
      vi.advanceTimersByTime(60 * 60_000);
      const overrunCalls = notificationCtor.mock.calls.filter(([title]) => title === 'Over its estimate');
      expect(overrunCalls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not fire "Over its estimate" when the onAgendaItemOverrun pref is off', () => {
    vi.useFakeTimers();
    try {
      seedPreferences({ enabled: true }); // default: onAgendaItemOverrun false
      const now = new Date('2026-04-19T10:00:00Z').getTime();
      vi.setSystemTime(now);
      const agenda: AgendaItem[] = [
        {
          kind: 'item',
          id: 'a',
          name: 'Opening',
          presenterIds: ['github:alice'],
          durationMs: 5 * MS_PER_MINUTE,
        },
      ];
      const meeting = makeMeeting({
        agenda,
        current: {
          topicSpeakers: [],
          agendaItemId: 'a',
          agendaItemStartTime: new Date(now).toISOString(),
        },
      });

      render(<Scene meeting={meeting} />);
      vi.advanceTimersByTime(5 * 60_000 + 1);

      const overrunCalls = notificationCtor.mock.calls.filter(([title]) => title === 'Over its estimate');
      expect(overrunCalls).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('tags', () => {
    // Each render stands in for one tab, with its own hook instance. A tab can
    // handle several deltas in one render, so tabs don't all see the same
    // intermediate states.
    function tagsFor(title: string): (string | undefined)[] {
      return notificationCtor.mock.calls
        .filter(([t]) => t === title)
        .map(([, options]) => (options as NotificationOptions).tag);
    }

    it('are the same in every tab for "You\'re up next", however its deltas are batched into renders', () => {
      seedPreferences({ enabled: true });
      const bobs: QueueEntry = { id: 'q1', type: 'topic', topic: 'bob topic', userId: 'github:bob' };
      const mine: QueueEntry = { id: 'q2', type: 'topic', topic: 'my turn', userId: 'github:alice' };
      const current = { topicSpeakers: [], speaker: speakerTurn('s1') };
      const before = atVersion(
        makeMeeting({ queue: { entries: { q1: bobs, q2: mine }, orderedIds: ['q1', 'q2'], closed: false }, current }),
        4,
      );
      // Bob withdraws, so Alice's entry reaches the head...
      const withdrawn = atVersion(
        makeMeeting({ queue: { entries: { q2: mine }, orderedIds: ['q2'], closed: false }, current }),
        5,
      );
      // ...and then the chair closes the queue.
      const closed = atVersion(
        makeMeeting({ queue: { entries: { q2: mine }, orderedIds: ['q2'], closed: true }, current }),
        6,
      );

      const oneAtATime = render(<Scene meeting={before} />);
      const batched = render(<Scene meeting={before} />);
      oneAtATime.rerender(<Scene meeting={withdrawn} />);
      oneAtATime.rerender(<Scene meeting={closed} />);
      batched.rerender(<Scene meeting={closed} />);

      expect(tagsFor('You’re up next')).toEqual(['m:queue-next:q2:s1', 'm:queue-next:q2:s1']);
    });

    it('are the same in every tab for "Your agenda item is next", however its deltas are batched into renders', () => {
      seedPreferences({ enabled: true });
      const opening: AgendaItem = { kind: 'item', id: 'a', name: 'Opening', presenterIds: ['github:bob'] };
      const bobs: AgendaItem = { kind: 'item', id: 'c', name: "Bob's item", presenterIds: ['github:bob'] };
      const mine: AgendaItem = { kind: 'item', id: 'b', name: 'My item', presenterIds: ['github:alice'] };
      const current = { topicSpeakers: [], agendaItemId: 'a', agendaItemStartTime: '2026-01-01T01:00:00.000Z' };
      const before = atVersion(makeMeeting({ agenda: [opening, bobs, mine], current }), 4);
      // The chair moves Alice's item up to follow the current one...
      const reordered = atVersion(makeMeeting({ agenda: [opening, mine, bobs], current }), 5);
      // ...and then closes the queue.
      const closed = atVersion(
        makeMeeting({ agenda: [opening, mine, bobs], current, queue: { entries: {}, orderedIds: [], closed: true } }),
        6,
      );

      const oneAtATime = render(<Scene meeting={before} />);
      const batched = render(<Scene meeting={before} />);
      oneAtATime.rerender(<Scene meeting={reordered} />);
      oneAtATime.rerender(<Scene meeting={closed} />);
      batched.rerender(<Scene meeting={closed} />);

      expect(tagsFor('Your agenda item is next')).toEqual([
        'm:agenda-next:b:2026-01-01T01:00:00.000Z',
        'm:agenda-next:b:2026-01-01T01:00:00.000Z',
      ]);
    });

    it('change when your entry reaches the head again under a new speaker, so it alerts again', () => {
      seedPreferences({ enabled: true });
      const mine: QueueEntry = { id: 'q1', type: 'topic', topic: 'my turn', userId: 'github:alice' };
      const question: QueueEntry = { id: 'q2', type: 'question', topic: 'why?', userId: 'github:bob' };
      const during = (speakerId: string, ...entries: QueueEntry[]) =>
        makeMeeting({
          queue: {
            entries: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
            orderedIds: entries.map((entry) => entry.id),
            closed: false,
          },
          current: { topicSpeakers: [], speaker: speakerTurn(speakerId) },
        });

      const { rerender } = render(<Scene meeting={during('s1')} />);
      // Alice's entry reaches the head.
      rerender(<Scene meeting={during('s1', mine)} />);
      // A question jumps ahead of it and is withdrawn while the same
      // speaker holds the floor: Alice was told she's next moments ago, so the
      // same tag quietly replaces that notification.
      rerender(<Scene meeting={during('s1', question, mine)} />);
      rerender(<Scene meeting={during('s1', mine)} />);
      // Another question jumps ahead, and this time it takes the floor,
      // leaving Alice's entry at the head under a new speaker.
      rerender(<Scene meeting={during('s1', question, mine)} />);
      rerender(<Scene meeting={during('s2', mine)} />);

      expect(tagsFor('You’re up next')).toEqual(['m:queue-next:q1:s1', 'm:queue-next:q1:s1', 'm:queue-next:q1:s2']);
    });

    it('change when your entry is called again after an undo, but not when an undo gives you the floor back', () => {
      seedPreferences({ enabled: true });
      const during = (speaker: CurrentSpeaker) => makeMeeting({ current: { topicSpeakers: [], speaker } });
      const myTurn = (seconds: number): CurrentSpeaker => ({
        ...speakerTurn('q1'),
        userId: asUserKey('github:alice'),
        startTime: at(seconds),
      });

      const { rerender } = render(<Scene meeting={during(speakerTurn('s1'))} />);
      // Alice is called by mistake. The chair undoes it, then calls Alice later.
      rerender(<Scene meeting={during(myTurn(1))} />);
      rerender(<Scene meeting={during(speakerTurn('s1'))} />);
      rerender(<Scene meeting={during(myTurn(9))} />);
      // That turn is cut short by mistake. Undoing that gives Alice the same one back.
      rerender(<Scene meeting={during(speakerTurn('s2'))} />);
      rerender(<Scene meeting={during(myTurn(9))} />);

      expect(tagsFor('It’s your turn to speak')).toEqual([
        `m:called:q1:${at(1)}`,
        `m:called:q1:${at(9)}`,
        `m:called:q1:${at(9)}`,
      ]);
    });
  });

  it('self-heals the top-level toggle when permission is revoked', () => {
    seedPreferences({ enabled: true });
    const prev = makeMeeting({});
    const { rerender } = render(<Scene meeting={prev} />);

    // Simulate the user revoking permission in browser settings.
    (Notification as unknown as { permission: NotificationPermission }).permission = 'denied';

    const next = makeMeeting({
      queue: {
        entries: { q1: { id: 'q1', type: 'topic', topic: 'anything', userId: 'github:bob' } },
        orderedIds: ['q1'],
        closed: false,
      },
    });
    rerender(<Scene meeting={next} />);

    // No event notifications fired.
    expect(notificationCtor).not.toHaveBeenCalled();
    // Preference self-healed to off — persisted to localStorage.
    expect(localStorage.getItem('tcq-notifications-enabled')).toBe('false');
  });
  describe('poll requested', () => {
    const request = (id: string, requesterId: UserKey, topic?: string): PollRequest => ({
      id,
      requesterId,
      ...(topic ? { topic } : {}),
      multiSelect: true,
      options: [],
      requestedAt: new Date().toISOString(),
    });

    it('fires "Poll requested" for a chair when a participant files a request (opt-in)', () => {
      seedPreferences({ enabled: true, prefs: { onPollRequested: true } });
      const prev = makeMeeting();
      const { rerender } = render(<Scene meeting={prev} user={alice} />);

      rerender(
        <Scene meeting={makeMeeting({ pollRequests: [request('r1', 'github:bob', 'Ship it?')] })} user={alice} />,
      );

      expect(notificationCtor).toHaveBeenCalledWith('Poll requested', {
        body: 'Bob · Ship it?',
        tag: 'm:poll-requested:r1',
        data: MEETING_DATA,
      });
    });

    it('is off by default', () => {
      seedPreferences({ enabled: true });
      const { rerender } = render(<Scene meeting={makeMeeting()} user={alice} />);
      rerender(<Scene meeting={makeMeeting({ pollRequests: [request('r1', 'github:bob')] })} user={alice} />);
      expect(notificationCtor.mock.calls.filter(([t]) => t === 'Poll requested')).toHaveLength(0);
    });

    it('does NOT fire for non-chairs, nor for the requester themselves', () => {
      seedPreferences({ enabled: true, prefs: { onPollRequested: true } });
      // Bob is not a chair.
      const { rerender, unmount } = render(<Scene meeting={makeMeeting()} user={bob} />);
      rerender(<Scene meeting={makeMeeting({ pollRequests: [request('r1', 'github:alice')] })} user={bob} />);
      expect(notificationCtor.mock.calls.filter(([t]) => t === 'Poll requested')).toHaveLength(0);
      unmount();

      // Alice is a chair but filed the request herself.
      const second = render(<Scene meeting={makeMeeting()} user={alice} />);
      second.rerender(<Scene meeting={makeMeeting({ pollRequests: [request('r2', 'github:alice')] })} user={alice} />);
      expect(notificationCtor.mock.calls.filter(([t]) => t === 'Poll requested')).toHaveLength(0);
    });

    it('does not re-fire for a request that was already pending', () => {
      seedPreferences({ enabled: true, prefs: { onPollRequested: true } });
      const pending = makeMeeting({ pollRequests: [request('r1', 'github:bob')] });
      const { rerender } = render(<Scene meeting={pending} user={alice} />);
      // Unrelated change: the queue closes.
      rerender(<Scene meeting={{ ...pending, queue: { ...pending.queue, closed: true } }} user={alice} />);
      expect(notificationCtor.mock.calls.filter(([t]) => t === 'Poll requested')).toHaveLength(0);
    });
  });
});
