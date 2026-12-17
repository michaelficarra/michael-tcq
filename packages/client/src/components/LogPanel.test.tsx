import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { AgendaEntry, AgendaItem, MeetingState, User, LogEntry, TopicSpeaker } from '@tcq/shared';
import { CONTENTS_MEDIA_QUERY } from './ContentsList.js';
import { LogPanel } from './LogPanel.js';
import { SocketContext } from '../contexts/SocketContext.js';
import { TabDraftsProvider } from '../contexts/TabDraftsContext.js';
import {
  formatClockTime,
  formatDateRange,
  formatFullTimestamp,
  formatLocalDateTime,
  formatLongDate,
  timeZoneName,
} from '../lib/timeFormat.js';
import { TabScroller, fakeReading } from '../test/fakeReading.js';
import { matchMediaQuery } from '../test/matchMediaQuery.js';
import { answeringSocket, type Answer } from '../test/mockSocket.js';
import { expectAvailable, expectUnavailable } from '../test/availability.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { CONCLUDED_CURRENT, makeMeeting as buildMeeting, pausedAfter } from '../test/makeMeeting.js';

// Capture the Markdown export instead of downloading it.
vi.mock('../lib/download.js', () => ({ downloadFile: vi.fn() }));
import { downloadFile } from '../lib/download.js';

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
  organisation: 'ACME',
  avatarUrl: 'https://github.com/bob.png?size=80',
};
const carol: User = {
  provider: 'github',
  accountId: 'carol',
  handle: 'carol',
  name: 'Carol',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/carol.png?size=80',
};

function makeMeeting(overrides?: Partial<MeetingState>): MeetingState {
  return buildMeeting(overrides, {
    id: 'test',
    users: { 'github:alice': alice, 'github:bob': bob, 'github:carol': carol },
    chairIds: ['github:alice'],
  });
}

/** `Omit` applied to each member of a union, so the members stay distinct. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * `log` is supplied without `id`s — the helper assigns sequential ids
 * so tests don't have to. The values themselves are not asserted on,
 * just used for React keys.
 */
type LogFixture = DistributiveOmit<LogEntry, 'id'>;

function logPanel(meeting: MeetingState, log: LogFixture[] = [], presenting = false) {
  const entries = log.map((entry, i) => ({ ...entry, id: `e${i}` }) as LogEntry);
  return (
    <TestMeetingProvider meeting={meeting}>
      <LogPanel log={entries} status="loaded" presenting={presenting} />
    </TestMeetingProvider>
  );
}

function renderLog(meeting: MeetingState, log: LogFixture[] = [], presenting = false) {
  return render(logPanel(meeting, log, presenting), { wrapper: TabScroller });
}

/** An ISO timestamp `minutes` after 10:00 UTC on 1 January 2026. */
function at(minutes: number): string {
  return new Date(Date.UTC(2026, 0, 1, 10, minutes)).toISOString();
}

function started(timestamp: string, itemName: string, itemId?: string): LogFixture {
  return {
    type: 'agenda-item-started',
    timestamp,
    chairId: 'github:alice',
    itemName,
    itemPresenterIds: [],
    ...(itemId ? { itemId } : {}),
  };
}

function finished(timestamp: string, itemName: string, durationMs: number, extra?: object): LogFixture {
  return {
    type: 'agenda-item-finished',
    timestamp,
    chairId: 'github:alice',
    itemName,
    duration: durationMs,
    participantIds: [],
    ...extra,
  };
}

/** A topic-discussed log entry for `speakers`, named after the first. */
function discussed(speakers: TopicSpeaker[]): LogFixture {
  return {
    type: 'topic-discussed',
    timestamp: speakers[0].startTime,
    chairId: 'github:alice',
    topicName: speakers[0].topic,
    speakers,
    duration: speakers.reduce((total, s) => total + (s.duration ?? 0), 0),
  };
}

function pollRan(timestamp: string, extra?: object): LogFixture {
  return {
    type: 'poll-ran',
    timestamp,
    startChairId: 'github:alice',
    endChairId: 'github:alice',
    duration: 60_000,
    totalVoters: 5,
    results: [
      { emoji: '👍', label: 'Yes', count: 4 },
      { emoji: '👎', label: 'No', count: 1 },
    ],
    ...extra,
  };
}

function agendaItem(id: string, name: string): AgendaEntry {
  return { kind: 'item', id, name, presenterIds: [] };
}

function agendaSession(id: string, name: string): AgendaEntry {
  return { kind: 'session', id, name, capacity: 60 };
}

/** Whether `a` comes before `b` in document order. */
function precedes(a: Element, b: Element): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** An ISO timestamp for a time on a day in January 2026, in the viewer's time zone. */
function local(day: number, hour: number, minute: number): string {
  return new Date(2026, 0, day, hour, minute).toISOString();
}

/** An instant as `ClockTime` gives it with its date. */
function dated(iso: string): string {
  return formatLocalDateTime(Date.parse(iso), { hasSeconds: false });
}

/** The section for the agenda item named `name`. */
function itemSection(name: RegExp): HTMLElement {
  return screen.getByRole('region', { name });
}

describe('LogPanel', () => {
  it('shows empty state message when there are no log entries', () => {
    renderLog(makeMeeting());
    expect(screen.getByText(/the log is empty/i)).toBeTruthy();
  });

  it("heads each item with its agenda number, name, and clock times, but not its chair's badge", () => {
    renderLog(
      makeMeeting({
        agenda: [agendaItem('item-a', 'Proposal A'), agendaItem('item-b', 'Proposal B')],
      }),
      [started(at(0), 'Proposal B', 'item-b'), finished(at(15), 'Proposal B', 15 * 60_000)],
    );

    const section = itemSection(/Proposal B/);
    const heading = within(section).getByRole('heading', { level: 3 });
    expect(heading.textContent).toMatch(/^Item 2\s*·\s*Proposal B$/);

    const times = within(section).getAllByText((_, el) => el?.tagName === 'TIME');
    expect(times.map((t) => t.textContent)).toEqual([formatClockTime(at(0)), formatClockTime(at(15))]);
    expect(times[0].getAttribute('title')).toBe(formatFullTimestamp(at(0)));
    expect(within(section).getByText(/15m/)).toBeTruthy();
    expect(screen.queryByText('Alice')).toBeNull();
  });

  it('leaves the number out for an item the log does not identify or that has left the agenda', () => {
    renderLog(makeMeeting({ agenda: [agendaItem('item-a', 'Proposal A')] }), [
      started(at(0), 'Old entry'),
      finished(at(5), 'Old entry', 5 * 60_000),
      started(at(5), 'Deleted item', 'item-gone'),
    ]);

    expect(within(itemSection(/Old entry/)).getByRole('heading').textContent).toBe('Old entry');
    expect(within(itemSection(/Deleted item/)).getByRole('heading').textContent).toBe('Deleted item');
  });

  it('shows the running item as running until now, with its elapsed time', () => {
    // Half a minute past 13 minutes, so the 15-second clock can't round it
    // to another minute.
    const start = new Date(Date.now() - 13.5 * 60_000).toISOString();
    renderLog(makeMeeting({ current: { agendaItemId: 'item-a', topicSpeakers: [] } }), [
      started(start, 'Running item', 'item-a'),
    ]);

    const section = itemSection(/Running item/);
    expect(within(section).getByText(formatClockTime(start))).toBeTruthy();
    expect(section.textContent).toMatch(/–now\s*·\s*13m/);
  });

  it('shows a paused meeting as no more than the items before the pause', () => {
    const agenda = [agendaSession('s-1', 'Morning'), agendaItem('item-a', 'Proposal A')];
    renderLog(makeMeeting({ agenda, current: pausedAfter('item-a', at(5)) }), [
      started(at(0), 'Proposal A', 'item-a'),
      finished(at(5), 'Proposal A', 5 * 60_000),
    ]);
    expect(itemSection(/Proposal A/)).toBeInTheDocument();
    expect(screen.queryByText(/paused/i)).toBeNull();
  });

  it("labels the running item's heading Now, and sets its times in the now card's teal", () => {
    const start = new Date(Date.now() - 5 * 60_000).toISOString();
    renderLog(makeMeeting({ current: { agendaItemId: 'item-b', topicSpeakers: [] } }), [
      started(at(0), 'Earlier item', 'item-a'),
      finished(at(5), 'Earlier item', 5 * 60_000),
      started(start, 'Running item', 'item-b'),
    ]);

    const running = itemSection(/Running item/);
    expect(within(within(running).getByRole('heading', { level: 3 })).getByText('Now')).toBeInTheDocument();
    expect(within(running).getByText(dated(start)).closest('p')).toHaveClass('text-teal-700');
    expect(within(itemSection(/Earlier item/)).queryByText('Now')).toBeNull();
  });

  it("lists items newest first, and each item's events in the order they happened", () => {
    const topicA = { userId: 'github:bob', type: 'topic', startTime: at(1), duration: 60_000 } as const;
    renderLog(makeMeeting(), [
      started(at(0), 'Earlier item'),
      discussed([{ ...topicA, topic: 'First topic' }]),
      discussed([{ ...topicA, topic: 'Second topic', startTime: at(2) }]),
      finished(at(5), 'Earlier item', 5 * 60_000),
      started(at(5), 'Later item'),
    ]);

    const later = itemSection(/Later item/);
    const earlier = itemSection(/Earlier item/);
    expect(precedes(later, earlier)).toBe(true);
    expect(precedes(screen.getByText('First topic'), screen.getByText('Second topic'))).toBe(true);
  });

  it('shows the conclusion at the top of its item', () => {
    renderLog(makeMeeting(), [
      started(at(0), 'Proposal A'),
      discussed([{ userId: 'github:bob', type: 'topic', topic: 'A topic', startTime: at(1), duration: 60_000 }]),
      finished(at(5), 'Proposal A', 5 * 60_000, { conclusion: 'Decided to advance to stage 3' }),
    ]);

    const conclusion = screen.getByText('Decided to advance to stage 3');
    // Labelled for assistive technology; the callout's styling marks it visually.
    expect(conclusion.closest('p')?.textContent).toBe('Conclusion: Decided to advance to stage 3');
    expect(precedes(conclusion, screen.getByText('A topic'))).toBe(true);
  });

  it('shows no conclusion callout when the item has none', () => {
    renderLog(makeMeeting(), [started(at(0), 'Proposal A'), finished(at(5), 'Proposal A', 5 * 60_000)]);
    expect(screen.queryByText(/Conclusion:/)).toBeNull();
  });

  it('renders remaining queue in a disclosure at the end of its item', () => {
    renderLog(makeMeeting(), [
      started(at(0), 'Proposal A'),
      finished(at(5), 'Proposal A', 5 * 60_000, { remainingQueue: 'New Topic: Leftover (bob)' }),
    ]);
    const section = itemSection(/Proposal A/);
    expect(within(section).getByText('Remaining queue')).toBeTruthy();
    expect(section.querySelector('pre')).toHaveTextContent('New Topic: Leftover (bob)');
  });

  it('isolates each topic and author of a remaining queue, and leaves its text as it was', () => {
    const remainingQueue = 'Reply: اقتراح 2 (ليلى)\nNew Topic: Leftover (bob)\n…and 3 more';
    renderLog(makeMeeting(), [
      started(at(0), 'Proposal A'),
      finished(at(5), 'Proposal A', 5 * 60_000, { remainingQueue }),
    ]);
    const snapshot = itemSection(/Proposal A/).querySelector('pre')!;
    expect([...snapshot.querySelectorAll('bdi')].map((part) => part.textContent)).toEqual([
      'اقتراح 2',
      'ليلى',
      'Leftover',
      'bob',
    ]);
    // For whoever copies it by hand, to restore.
    expect(snapshot.textContent).toBe(remainingQueue);
  });

  it('does not show remaining queue when absent', () => {
    renderLog(makeMeeting(), [started(at(0), 'Proposal A'), finished(at(5), 'Proposal A', 5 * 60_000)]);
    expect(screen.queryByText('Remaining queue')).toBeNull();
  });

  describe('the remaining queue’s buttons', () => {
    const REMAINING = 'New Topic: Leftover (bob)\nReply: Agreed (EOM) (carol)';
    const ENTRIES = [
      { type: 'topic', topic: 'Leftover', asUsername: 'bob' },
      { type: 'reply', topic: 'Agreed (EOM)', asUsername: 'carol' },
    ];
    const running = { agendaItemId: 'item-b', startedAt: at(0), topicSpeakers: [] };

    /** Render the Log with an item that left a queue, as a chair unless `user` says otherwise. */
    function renderRemaining({
      meeting = makeMeeting({ current: running }),
      user = alice,
      presenting = false,
      remainingQueue = REMAINING,
    } = {}) {
      const emit = vi.fn();
      const answers: Answer[] = [];
      const entry = { ...finished(at(5), 'Proposal A', 5 * 60_000, { remainingQueue }), id: 'e1' } as LogEntry;
      render(
        <TestMeetingProvider meeting={meeting} user={user}>
          <SocketContext value={answeringSocket(emit, (answer) => answers.push(answer))}>
            <LogPanel log={[entry]} status="loaded" presenting={presenting} />
          </SocketContext>
        </TestMeetingProvider>,
        { wrapper: TabScroller },
      );
      return { emit, answers };
    }
    const restore = () => screen.getByRole('button', { name: 'Restore queue', hidden: true });

    it('copies it as it was logged', async () => {
      const writeText = vi.fn(async () => {});
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
      try {
        renderRemaining();
        fireEvent.click(screen.getByRole('button', { name: 'Copy queue', hidden: true }));
        await vi.waitFor(() => expect(writeText).toHaveBeenCalledExactlyOnceWith(REMAINING));
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('adds it to the queue once, and says so', () => {
      const { emit, answers } = renderRemaining();
      fireEvent.click(restore());
      expect(emit).toHaveBeenCalledExactlyOnceWith('queue:restore', { entries: ENTRIES });
      expectUnavailable(restore(), 'The queue is being restored.');
      fireEvent.click(restore());
      expect(emit).toHaveBeenCalledTimes(1);

      act(() => answers[0](null, { ok: true }));
      expect(screen.getByText('2 entries were added to the queue.')).toBeInTheDocument();
      expectAvailable(restore());
    });

    it.each([
      ['hasn’t started', { topicSpeakers: [] }],
      ['is paused', pausedAfter(null)],
      ['has concluded', { topicSpeakers: [], startedAt: at(0) }],
    ])('says why it can’t be restored while the meeting %s', (state, current) => {
      const { emit } = renderRemaining({ meeting: makeMeeting({ current }) });
      expectUnavailable(restore(), `The meeting ${state}.`);
      fireEvent.click(restore());
      expect(emit).not.toHaveBeenCalled();
    });

    // Points of order were once queued, and are in the logs of that time.
    it('says so when it holds nothing that can be restored', () => {
      const { emit } = renderRemaining({ remainingQueue: 'Point of Order: No sound (bob)' });
      fireEvent.click(restore());
      expect(screen.getByRole('alert')).toHaveTextContent('None of these entries can be restored.');
      expect(emit).not.toHaveBeenCalled();
    });

    it.each([
      ['participants', { user: bob }],
      ['anyone in presentation mode', { presenting: true }],
    ])('are not shown to %s', (_, options) => {
      renderRemaining(options);
      expect(screen.getByText('Remaining queue')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Queue/, hidden: true })).not.toBeInTheDocument();
    });
  });

  it('gives each turn its type, topic, speaker, and own duration, nesting responses under their topic', () => {
    renderLog(makeMeeting(), [
      started(at(0), 'Proposal A'),
      discussed([
        { userId: 'github:bob', type: 'topic', topic: 'Main point', startTime: at(1), duration: 2 * 60_000 },
        { userId: 'github:carol', type: 'reply', topic: 'I agree', startTime: at(3), duration: 45_000 },
        { userId: 'github:alice', type: 'question', topic: 'What about B?', startTime: at(4), duration: 60_000 },
      ]),
    ]);

    // The topic is named once, on its own turn.
    expect(screen.getAllByText('Main point')).toHaveLength(1);
    const topicTurn = screen.getByText('Main point').closest('li')!;
    expect(topicTurn.textContent).toMatch(/^Topic: Main point\s*Bob \(ACME\)/);
    expect(within(topicTurn).getByText('2m')).toBeTruthy();

    const responses = within(topicTurn).getByRole('list');
    const [reply, question] = within(responses).getAllByRole('listitem');
    expect(reply.textContent).toMatch(/Reply: I agree\s*Carol \(ACME\)/);
    expect(within(reply).getByText('45s')).toBeTruthy();
    expect(question.textContent).toMatch(/Clarifying Question: What about B\?\s*Alice \(ACME\)/);
  });

  it("shows the presenter's opening turn as the item's introduction", () => {
    renderLog(makeMeeting(), [
      started(at(0), 'Proposal A'),
      discussed([
        { userId: 'github:bob', type: 'topic', topic: 'Introducing: Proposal A', startTime: at(0), duration: 60_000 },
      ]),
    ]);

    const turn = screen.getByText('Introduction').closest('li')!;
    expect(turn.textContent).toMatch(/^Introduction\s*Bob \(ACME\)/);
    expect(screen.queryByText(/Introducing:/)).toBeNull();
  });

  it('shows the ongoing turn in the running item with a live timer', () => {
    const now = new Date().toISOString();
    renderLog(
      makeMeeting({
        current: {
          agendaItemId: 'item-a',
          topicSpeakers: [{ userId: 'github:bob', type: 'topic', topic: 'Active discussion', startTime: now }],
        },
      }),
      [started(now, 'Proposal A', 'item-a')],
    );

    const turn = screen.getByText('Active discussion').closest('li')!;
    expect(within(turn).getByTitle(/^Since /).textContent).toMatch(/^\d+:\d{2}$/);
  });

  describe('while the current speaker has yet to save a topic', () => {
    /** Bob has the floor for a clarifying question that he has yet to write, in a topic of Alice's. */
    function renderUnwritten({ disconnected = false } = {}) {
      renderLog(
        makeMeeting({
          current: {
            agendaItemId: 'item-a',
            topicSpeakers: [
              { userId: 'github:alice', type: 'topic', topic: 'Raised by Alice', startTime: at(1), duration: 60_000 },
              { userId: 'github:bob', type: 'question', topic: 'Not yet written', startTime: at(2) },
            ],
            speaker: {
              id: 'turn',
              userId: 'github:bob',
              type: 'question',
              topic: 'Not yet written',
              pending: true,
              ...(disconnected ? { disconnected } : {}),
              source: 'queue',
              startTime: at(2),
            },
          },
        }),
        [started(at(0), 'Proposal A', 'item-a')],
      );
    }

    it('shows that they are writing it, rather than its stand-in', () => {
      renderUnwritten();
      const turn = screen.getByText('Clarifying Question').closest('li')!;
      expect(within(turn).getByRole('status', { name: 'Composing topic' })).toBeTruthy();
      expect(within(turn).queryByText('Not yet written')).toBeNull();
      expect(screen.getByText('Raised by Alice')).toBeTruthy();
      expect(screen.getAllByRole('status', { name: 'Composing topic' })).toHaveLength(1);
      expect(screen.queryByText('Disconnected')).toBeNull();
    });

    it('says so when they are disconnected', () => {
      renderUnwritten({ disconnected: true });
      const turn = screen.getByText('Clarifying Question').closest('li')!;
      expect(within(turn).getByText('Disconnected')).toBeTruthy();
    });
  });

  it('leaves out the ongoing turn until the log has the item it belongs to', () => {
    renderLog(
      makeMeeting({
        current: {
          agendaItemId: 'item-b',
          topicSpeakers: [{ userId: 'github:bob', type: 'topic', topic: 'Introducing: Next', startTime: at(5) }],
        },
      }),
      [started(at(0), 'Proposal A'), finished(at(5), 'Proposal A', 5 * 60_000)],
    );

    expect(screen.queryByText('Introduction')).toBeNull();
    expect(screen.queryByText('Bob')).toBeNull();
  });

  it("shows a poll as a card with each option's count and a bar beside it, without the chairs", () => {
    renderLog(makeMeeting(), [
      started(at(0), 'Proposal A'),
      pollRan(at(1), { topic: 'Should we advance?', endChairId: 'github:carol' }),
    ]);

    expect(screen.getByText('Should we advance?')).toBeTruthy();
    expect(screen.getByText('5 voted')).toBeTruthy();
    const yes = screen.getByText('Yes').closest('li')!;
    expect(within(yes).getByText('4')).toBeTruthy();
    const no = screen.getByText('No').closest('li')!;
    expect(within(no).getByText('1')).toBeTruthy();
    expect(screen.queryByText('Alice')).toBeNull();
    expect(screen.queryByText('Carol')).toBeNull();
  });

  it("scales a poll's bars so the option with the most votes fills its bar", () => {
    renderLog(makeMeeting(), [
      started(at(0), 'Proposal A'),
      pollRan(at(1), {
        totalVoters: 9,
        results: [
          { emoji: '👍', label: 'Yes', count: 4 },
          { emoji: '👎', label: 'No', count: 1 },
          { emoji: '🤷', label: 'Indifferent', count: 3 },
          { emoji: '❓', label: 'Confused', count: 0 },
        ],
      }),
    ]);

    const barWidth = (label: string) =>
      screen.getByText(label).closest('li')!.querySelector<HTMLElement>('[style]')?.style.width;
    expect(barWidth('Yes')).toBe('100%');
    expect(barWidth('No')).toBe('25%');
    expect(barWidth('Indifferent')).toBe('75%');
    expect(barWidth('Confused')).toBe('0%');
  });

  it('leaves every bar empty for a poll nobody voted in', () => {
    renderLog(makeMeeting(), [
      started(at(0), 'Proposal A'),
      pollRan(at(1), {
        totalVoters: 0,
        results: [
          { emoji: '👍', label: 'Yes', count: 0 },
          { emoji: '👎', label: 'No', count: 0 },
        ],
      }),
    ]);

    for (const label of ['Yes', 'No']) {
      expect(screen.getByText(label).closest('li')!.querySelector<HTMLElement>('[style]')?.style.width).toBe('0%');
    }
  });

  it('heads a poll without a topic as a poll', () => {
    renderLog(makeMeeting(), [started(at(0), 'Proposal A'), pollRan(at(1))]);
    expect(screen.getByText('Poll')).toBeTruthy();
  });

  it('renders a poll topic as markdown and its date-times in local time', () => {
    const { container } = renderLog(makeMeeting(), [
      started(at(0), 'Proposal A'),
      pollRan(at(1), {
        topic: '**Break** until 2026-12-08T15:00Z?',
        totalVoters: 3,
        results: [{ emoji: '👍', label: 'Back at 2026-12-08T16:00Z', count: 3 }],
      }),
    ]);
    expect(screen.getByText('Break').tagName).toBe('STRONG');
    expect(container.querySelector('time[datetime="2026-12-08T15:00:00.000Z"]')?.textContent).toBe(
      formatLocalDateTime(Date.UTC(2026, 11, 8, 15), { hasSeconds: false }),
    );
    expect(container.querySelector('time[datetime="2026-12-08T16:00:00.000Z"]')?.textContent).toBe(
      formatLocalDateTime(Date.UTC(2026, 11, 8, 16), { hasSeconds: false }),
    );
  });

  it('shows who requested a poll that was started from an approved request', () => {
    renderLog(makeMeeting(), [started(at(0), 'Proposal A'), pollRan(at(1), { requesterId: 'github:bob' })]);
    expect(screen.getByText('requested by')).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();
  });

  // Polls logged before this was recorded, which the tests above cover, give only how many voted.
  it.each([
    [true, 'choose any that apply'],
    [false, 'choose 1'],
  ])('says how many options each voter could choose (several: %s), as the export does', (multiSelect, words) => {
    renderLog(makeMeeting(), [started(at(0), 'Proposal A'), pollRan(at(1), { multiSelect })]);
    expect(screen.getByText(`5 voted · ${words}`)).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const markdown = vi.mocked(downloadFile).mock.calls.at(-1)![0];
    expect(markdown).toContain(`**Poll** (1 min, 5 voted, ${words}) — @alice`);
  });

  it('exports a poll logged without how many options each voter could choose', () => {
    renderLog(makeMeeting(), [started(at(0), 'Proposal A'), pollRan(at(1))]);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(vi.mocked(downloadFile).mock.calls.at(-1)![0]).toContain('**Poll** (1 min, 5 voted) — @alice');
  });

  it('puts events from before the first item under a heading of their own', () => {
    renderLog(makeMeeting(), [pollRan(at(0), { topic: 'Early poll' }), started(at(5), 'Proposal A')]);

    const early = screen.getByRole('region', { name: 'Before the first agenda item' });
    expect(within(early).getByText('Early poll')).toBeTruthy();
  });

  it("groups items under a heading for each of the agenda's sessions, newest first", () => {
    renderLog(
      makeMeeting({
        agenda: [
          agendaItem('item-a', 'Proposal A'),
          agendaSession('am', 'Day 1 — `AM`'),
          agendaItem('item-b', 'Proposal B'),
          agendaSession('pm', 'Day 1 — PM'),
          agendaItem('item-c', 'Proposal C'),
        ],
      }),
      [
        started(at(0), 'Proposal A', 'item-a'),
        finished(at(5), 'Proposal A', 5 * 60_000),
        started(at(5), 'Proposal B', 'item-b'),
        finished(at(10), 'Proposal B', 5 * 60_000),
        started(at(10), 'Proposal C', 'item-c'),
      ],
    );

    const headings = screen.getAllByRole('heading').map((h) => `${h.tagName} ${h.textContent}`);
    expect(headings).toEqual([
      // The title, for paper alone.
      'H1 test',
      'H2 Day 1 — PM',
      'H3 Item 3·Proposal C',
      'H2 Day 1 — AM',
      'H3 Item 2·Proposal B',
      'H2 Before the first session',
      'H3 Item 1·Proposal A',
    ]);
    // The session's name renders its inline markdown, as the Agenda tab does.
    expect(screen.getByText('AM').tagName).toBe('CODE');
  });

  it('heads no group when the agenda has no sessions', () => {
    renderLog(makeMeeting({ agenda: [agendaItem('item-a', 'Proposal A')] }), [
      started(at(0), 'Proposal A', 'item-a'),
      finished(new Date(2026, 5, 1).toISOString(), 'Proposal A', 5 * 60_000),
    ]);
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
  });

  it('notes the time and date the meeting started after all its items, without the chair', () => {
    renderLog(makeMeeting(), [
      { type: 'meeting-started', timestamp: at(0), chairId: 'github:alice' },
      started(at(0), 'Proposal A'),
    ]);

    const note = screen.getByText(/Meeting started/);
    expect(note.textContent).toBe(
      `Meeting started at ${formatClockTime(at(0))} on ${formatLongDate(at(0), Date.now())}`,
    );
    expect(precedes(itemSection(/Proposal A/), note)).toBe(true);
    expect(screen.queryByText('Alice')).toBeNull();
  });
});

describe('LogPanel dates', () => {
  /** The times that head the section named `name`, as text. */
  const times = (name: RegExp) =>
    within(itemSection(name))
      .getAllByText((_, el) => el?.tagName === 'TIME')
      .map((time) => time.textContent);

  it('come with every time once the meeting has run on more than 1 day', () => {
    renderLog(makeMeeting({ current: { agendaItemId: 'item-c', topicSpeakers: [] } }), [
      started(local(27, 13, 29), 'Proposal A', 'item-a'),
      finished(local(27, 14, 11), 'Proposal A', 42 * 60_000),
      pollRan(local(27, 14, 15)),
      started(local(28, 10, 1), 'Proposal B', 'item-b'),
      finished(local(28, 10, 25), 'Proposal B', 24 * 60_000),
      started(local(28, 10, 25), 'Proposal C', 'item-c'),
    ]);

    // An item ends on the day that it started, so that day is given once.
    expect(times(/Proposal A/)).toEqual([dated(local(27, 13, 29)), formatClockTime(local(27, 14, 11))]);
    expect(times(/Between agenda items/)).toEqual([dated(local(27, 14, 15))]);
    expect(times(/Proposal B/)).toEqual([dated(local(28, 10, 1)), formatClockTime(local(28, 10, 25))]);
    expect(times(/Proposal C/)).toEqual([dated(local(28, 10, 25))]);
  });

  it('are left out of a meeting that has run on only 1', () => {
    renderLog(makeMeeting({ current: { agendaItemId: 'item-b', topicSpeakers: [] } }), [
      started(local(28, 0, 0), 'Proposal A', 'item-a'),
      finished(local(28, 23, 59), 'Proposal A', 1439 * 60_000),
      started(local(28, 23, 59), 'Proposal B', 'item-b'),
    ]);

    expect(times(/Proposal A/)).toEqual([formatClockTime(local(28, 0, 0)), formatClockTime(local(28, 23, 59))]);
    expect(times(/Proposal B/)).toEqual([formatClockTime(local(28, 23, 59))]);
  });

  it('come with both times of an item that ran past midnight', () => {
    renderLog(makeMeeting(), [
      started(local(28, 23, 50), 'Proposal A', 'item-a'),
      finished(local(29, 0, 20), 'Proposal A', 30 * 60_000),
    ]);
    expect(times(/Proposal A/)).toEqual([dated(local(28, 23, 50)), dated(local(29, 0, 20))]);
  });
});

describe('LogPanel once the meeting has concluded', () => {
  const agenda = [
    agendaSession('am', 'Morning'),
    agendaItem('item-a', 'Proposal A'),
    agendaItem('item-b', 'Proposal B'),
    agendaSession('pm', 'Afternoon'),
    agendaItem('item-c', 'Proposal C'),
  ];
  /** The meeting once it has concluded, having last been changed `minutes` after it started. */
  const concludedAndChanged = (minutes: number) =>
    buildMeeting(
      { agenda, current: CONCLUDED_CURRENT, operational: { lastActivityTime: at(minutes) } },
      { chairIds: ['github:alice'], users: { 'github:alice': alice } },
    );
  const concluded = concludedAndChanged(15);
  /** A log whose last item finishes `minutes` after the meeting started. */
  const logUntil = (minutes: number): LogFixture[] => [
    { type: 'meeting-started', timestamp: at(0), chairId: 'github:alice' },
    started(at(0), 'Proposal A', 'item-a'),
    finished(at(5), 'Proposal A', 5 * 60_000),
    started(at(5), 'Proposal B', 'item-b'),
    finished(at(10), 'Proposal B', 5 * 60_000),
    started(at(10), 'Proposal C', 'item-c'),
    finished(at(minutes), 'Proposal C', (minutes - 10) * 60_000),
  ];
  // Below the printed title, which is here whatever the medium, as jsdom has no stylesheet to hide it.
  const headings = () =>
    screen
      .getAllByRole('heading')
      .slice(1)
      .map((h) => h.textContent);
  const notice = () => screen.getByText('This meeting has concluded.').closest('p')!;
  /** What the notice says of a meeting last changed `minutes` after it started, which is kept for 90 days from then. */
  const deletionAfter = (minutes: number) =>
    `It will be deleted on ${formatLongDate(at(minutes + 90 * 24 * 60), Date.now())}.`;

  it('runs from the first item to the last, in the minutes and in the contents list', () => {
    const restoreMatchMedia = matchMediaQuery(CONTENTS_MEDIA_QUERY, true);
    renderLog(concluded, logUntil(15));
    restoreMatchMedia();

    expect(headings()).toEqual(['Morning', 'Item 1·Proposal A', 'Item 2·Proposal B', 'Afternoon', 'Item 3·Proposal C']);
    const links = within(screen.getByRole('navigation', { name: 'Contents' })).getAllByRole('link');
    expect(links.map((link) => link.textContent.trim())).toEqual(['1 Proposal A', '2 Proposal B', '3 Proposal C']);
  });

  it('turns round as the meeting concludes, and back as it resumes, but not while it is paused', () => {
    const newestFirst = ['Afternoon', 'Item 3·Proposal C', 'Morning', 'Item 2·Proposal B', 'Item 1·Proposal A'];
    const oldestFirst = ['Morning', 'Item 1·Proposal A', 'Item 2·Proposal B', 'Afternoon', 'Item 3·Proposal C'];
    const { rerender } = renderLog(makeMeeting({ agenda, current: pausedAfter('item-c') }), logUntil(15));
    expect(headings()).toEqual(newestFirst);
    const section = itemSection(/Proposal B/);

    rerender(logPanel(concluded, logUntil(15)));
    expect(headings()).toEqual(oldestFirst);
    // The same element, so that a conclusion being written in it isn't lost.
    expect(itemSection(/Proposal B/)).toBe(section);

    rerender(logPanel(makeMeeting({ agenda, current: pausedAfter('item-c') }), logUntil(15)));
    expect(headings()).toEqual(newestFirst);
  });

  it('opens with when the meeting ran, in place of the line at the end saying when it started', () => {
    renderLog(concluded, logUntil(15));
    expect(notice().textContent).toBe(
      `This meeting has concluded. It ran on ${formatLongDate(at(0), Date.now())}, ` +
        `from ${formatClockTime(at(0))} to ${formatClockTime(at(15))}. ${deletionAfter(15)}`,
    );
    expect(precedes(notice(), itemSection(/Proposal A/))).toBe(true);
    expect(screen.queryByText(/Meeting started/)).toBeNull();
  });

  it('gives the day of each if it started and ended on different ones', () => {
    const end = 2 * 24 * 60;
    renderLog(concludedAndChanged(end), logUntil(end));
    expect(notice().textContent).toBe(
      `This meeting has concluded. It ran from ${formatClockTime(at(0))} on ${formatLongDate(at(0), Date.now())}, ` +
        `to ${formatClockTime(at(end))} on ${formatLongDate(at(end), Date.now())}. ${deletionAfter(end)}`,
    );
  });

  it('puts the deletion off as the meeting is changed', () => {
    const week = 7 * 24 * 60;
    const { rerender } = renderLog(concluded, logUntil(15));
    expect(notice()).toHaveTextContent(deletionAfter(15));

    rerender(logPanel(concludedAndChanged(week), logUntil(15)));
    expect(notice()).toHaveTextContent(deletionAfter(week));
    expect(notice()).not.toHaveTextContent(deletionAfter(15));
  });

  it('counts the end of the last item as the end of the meeting, whatever was logged after it', () => {
    renderLog(concluded, [...logUntil(15), pollRan(at(20), { topic: 'Afterwards' })]);
    expect(notice()).toHaveTextContent(formatClockTime(at(15)));
    expect(notice()).not.toHaveTextContent(formatClockTime(at(20)));
    expect(precedes(itemSection(/Proposal C/), screen.getByText('Afterwards'))).toBe(true);
  });

  it('leaves out when it ran if the log lacks when it started', () => {
    renderLog(concluded, logUntil(15).slice(1));
    expect(notice().textContent).toBe(`This meeting has concluded. ${deletionAfter(15)}`);
  });

  it('says none of this while the meeting goes on', () => {
    renderLog(
      makeMeeting({ agenda, current: { agendaItemId: 'item-c', topicSpeakers: [] } }),
      logUntil(15).slice(0, -1),
    );
    expect(screen.queryByText(/has concluded/)).toBeNull();
    expect(screen.getByText(/Meeting started/)).toBeInTheDocument();
  });
});

// What prints, and how, is up to the stylesheet, which `e2e/log.spec.ts` covers.
describe('LogPanel printed title', () => {
  const agenda = [agendaItem('item-a', 'Proposal A')];
  const title = 'TC39 111th plenary';
  const days = (count: number) => count * 24 * 60;
  const wholeLog: LogFixture[] = [
    { type: 'meeting-started', timestamp: at(0), chairId: 'github:alice' },
    started(at(0), 'Proposal A', 'item-a'),
    finished(at(days(2)), 'Proposal A', days(2) * 60_000),
  ];
  /** The line below the meeting's title. */
  const line = () => screen.getByRole('heading', { level: 1, name: title }).nextElementSibling!.textContent;

  it("heads the minutes with the meeting's title, its dates, and the time zone of its times", () => {
    renderLog(makeMeeting({ title, agenda, current: CONCLUDED_CURRENT }), wholeLog);
    expect(line()).toBe(`${formatDateRange(at(0), at(days(2)))} · Times are in ${timeZoneName()}`);
    expect(precedes(screen.getByRole('heading', { level: 1 }), itemSection(/Proposal A/))).toBe(true);
  });

  it('gives only the day that the meeting started until it concludes', () => {
    renderLog(makeMeeting({ title, agenda, current: pausedAfter('item-a') }), wholeLog);
    expect(line()).toBe(`Started on ${formatLongDate(at(0))} · Times are in ${timeZoneName()}`);
  });

  it('leaves the dates out if the log lacks when the meeting started', () => {
    renderLog(makeMeeting({ title, agenda, current: CONCLUDED_CURRENT }), wholeLog.slice(1));
    expect(line()).toBe(`Times are in ${timeZoneName()}`);
  });
});

describe('LogPanel contents list', () => {
  let restoreMatchMedia: () => void;

  beforeEach(() => {
    restoreMatchMedia = matchMediaQuery(CONTENTS_MEDIA_QUERY, true);
  });

  afterEach(() => {
    restoreMatchMedia();
    vi.unstubAllGlobals();
  });

  const contents = () => screen.getByRole('navigation', { name: 'Contents' });

  const meeting = makeMeeting({
    agenda: [
      agendaSession('am', 'Morning *session*'),
      agendaItem('item-a', 'Proposal A'),
      agendaSession('pm', 'Afternoon'),
      agendaItem('item-b', 'Proposal [B](https://example.com)'),
    ],
    current: { agendaItemId: 'item-b', topicSpeakers: [] },
  });
  const log = [
    started(at(0), 'Proposal A', 'item-a'),
    finished(at(5), 'Proposal A', 5 * 60_000),
    pollRan(at(6)),
    started(at(10), 'Proposal [B](https://example.com)', 'item-b'),
  ];

  it('links to every section, newest first, under the sessions the log is headed by', () => {
    renderLog(meeting, log);

    const groups = within(contents()).getAllByRole('list');
    expect(groups.map((group) => group.getAttribute('aria-labelledby'))).not.toContain(null);
    expect(
      ['Afternoon', 'Morning session'].map((name) =>
        within(within(contents()).getByRole('list', { name }))
          .getAllByRole('link')
          .map((link) => link.textContent.trim()),
      ),
    ).toEqual([['2 Proposal B Now'], ['Between agenda items', '1 Proposal A']]);

    for (const link of within(contents()).getAllByRole('link')) {
      const target = document.getElementById(link.getAttribute('href')!.slice(1));
      expect(target?.tagName).toBe('SECTION');
    }
    expect(within(contents()).getByRole('link', { name: /Proposal A/ })).toHaveAttribute('href', '#log/item-a');
  });

  it('gives the full name of an item on hover, as plain text', () => {
    renderLog(meeting, log);
    expect(within(contents()).getByTitle('Proposal B')).toHaveTextContent('Proposal B');
  });

  it('is a single list without headings when the agenda has no sessions', () => {
    renderLog(makeMeeting({ agenda: [agendaItem('item-a', 'Proposal A')] }), log);
    expect(within(contents()).getAllByRole('list')).toHaveLength(1);
    expect(contents()).not.toHaveTextContent('session');
  });

  it('marks the section being read', () => {
    const reading = fakeReading();
    renderLog(meeting, log);
    reading.scrollTo([[itemSection(/Proposal A/), 0, 500]]);

    const marked = within(contents())
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') === 'location');
    expect(marked.map((link) => link.textContent)).toEqual(['1 Proposal A']);
  });

  it('is left out of a window without room for it, and of an empty log', () => {
    const { unmount } = renderLog(meeting);
    expect(screen.queryByRole('navigation')).toBeNull();
    unmount();

    restoreMatchMedia();
    renderLog(meeting, log);
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('is left out while the meeting is presented, leaving the minutes', () => {
    renderLog(meeting, log, true);
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.getByRole('heading', { name: /Proposal A/ })).toBeInTheDocument();
  });
});

describe('LogPanel contents list in a window without room for it beside the minutes', () => {
  const meeting = makeMeeting({
    agenda: [agendaSession('am', 'Morning'), agendaItem('item-a', 'Proposal A'), agendaItem('item-b', 'Proposal B')],
    current: { agendaItemId: 'item-b', topicSpeakers: [] },
  });
  const log = [
    started(at(0), 'Proposal A', 'item-a'),
    finished(at(5), 'Proposal A', 5 * 60_000),
    started(at(5), 'Proposal B', 'item-b'),
  ];

  afterEach(() => {
    window.history.replaceState(null, '', window.location.pathname);
    vi.unstubAllGlobals();
  });

  const button = () => screen.queryByRole('button', { name: 'Contents' });
  const dialog = () => screen.queryByRole('dialog', { name: 'Contents' });
  const link = (name: RegExp) => within(dialog()!).getByRole('link', { name });
  const open = () => fireEvent.click(button()!);

  it('is in a dialog that the Contents button opens, starting on its title', () => {
    renderLog(meeting, log);
    expect(screen.queryByRole('navigation')).toBeNull();

    open();
    const list = within(dialog()!).getByRole('navigation', { name: 'Contents' });
    const links = within(within(list).getByRole('list', { name: 'Morning' })).getAllByRole('link');
    expect(links.map((link) => [link.textContent.trim(), link.getAttribute('href')])).toEqual([
      ['2 Proposal B Now', '#log/item-b'],
      ['1 Proposal A', '#log/item-a'],
    ]);
    expect(within(dialog()!).getByRole('heading', { name: 'Contents' })).toHaveFocus();
  });

  it('marks the section being read', () => {
    const reading = fakeReading();
    renderLog(meeting, log);
    open();
    reading.scrollTo([[itemSection(/Proposal A/), 0, 500]]);
    expect(link(/Proposal A/)).toHaveAttribute('aria-current', 'location');
    expect(link(/Proposal B/)).not.toHaveAttribute('aria-current');
  });

  it('has closed by the time the browser follows a link, so that the section can take the focus', () => {
    renderLog(meeting, log);
    open();
    let openAsFollowed: boolean | undefined;
    const listener = () => (openAsFollowed = dialog() !== null);
    // Nothing on the page hears a click after the window does.
    window.addEventListener('click', listener);
    fireEvent.click(link(/Proposal A/));
    window.removeEventListener('click', listener);
    expect(openAsFollowed).toBe(false);
  });

  it('stays open as a link is opened in another browser tab', () => {
    renderLog(meeting, log);
    open();
    // jsdom can't open another browser tab, and says so.
    link(/Proposal A/).addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(link(/Proposal A/), { metaKey: true });
    expect(dialog()).not.toBeNull();
  });

  it('closes with its Close button', () => {
    renderLog(meeting, log);
    open();
    fireEvent.click(within(dialog()!).getByRole('button', { name: 'Close' }));
    expect(dialog()).toBeNull();
  });

  it('closes for good as its tab is hidden, even if an open editor keeps that rendered', () => {
    const tab = (hidden: boolean) => <TabDraftsProvider hidden={hidden}>{logPanel(meeting, log)}</TabDraftsProvider>;
    const { rerender } = render(tab(false), { wrapper: TabScroller });
    open();
    rerender(tab(true));
    expect(dialog()).toBeNull();
    rerender(tab(false));
    expect(dialog()).toBeNull();
  });

  it('has no button in a window with room for the list, in an empty log, or while the meeting is presented', () => {
    const { unmount } = renderLog(meeting);
    expect(button()).toBeNull();
    unmount();

    const { unmount: unmountPresented } = renderLog(meeting, log, true);
    expect(button()).toBeNull();
    unmountPresented();

    const restoreMatchMedia = matchMediaQuery(CONTENTS_MEDIA_QUERY, true);
    renderLog(meeting, log);
    restoreMatchMedia();
    expect(button()).toBeNull();
  });
});

describe('LogPanel as it opens', () => {
  /** What the panel says as it draws `log`, in order, each time that it draws something else. */
  async function shownWhileDrawing(log: LogFixture[]) {
    const shown: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const { addedNodes } of records) for (const node of addedNodes) shown.push(node.textContent ?? '');
    });
    const { rerender } = render(null, { wrapper: TabScroller });
    observer.observe(document.body, { childList: true, subtree: true });
    await act(async () => rerender(logPanel(makeMeeting(), log)));
    observer.disconnect();
    return shown;
  }

  it('says that it is loading before it draws a log, which can take a while', async () => {
    const shown = await shownWhileDrawing([started(at(0), 'Temporal')]);
    expect(shown[0]).toBe('Loading…');
    expect(shown.at(-1)).toContain('Temporal');
  });

  it('says at once that there is nothing in an empty log', async () => {
    const shown = await shownWhileDrawing([]);
    expect(shown).toEqual(['The Log is empty. It fills in as the meeting goes on.']);
  });
});

describe('LogPanel opened at a section', () => {
  const meeting = makeMeeting({ agenda: [agendaItem('item-a', 'Proposal A'), agendaItem('item-b', 'Proposal B')] });
  const log = [
    started(at(0), 'Proposal A', 'item-a'),
    finished(at(5), 'Proposal A', 5 * 60_000),
    started(at(5), 'Proposal B', 'item-b'),
  ];

  let scrollIntoView: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    window.history.replaceState(null, '', '#log/item-a');
    scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
  });

  afterEach(() => {
    window.history.replaceState(null, '', window.location.pathname);
    scrollIntoView.mockRestore();
  });

  it('scrolls to the section the URL names, and focuses it', () => {
    renderLog(meeting, log);
    expect(scrollIntoView.mock.contexts).toEqual([itemSection(/Proposal A/)]);
    expect(itemSection(/Proposal A/)).toHaveFocus();
  });

  it('waits for the log to arrive, then leaves the reader where they are as it grows', () => {
    const { rerender } = renderLog(meeting);
    expect(scrollIntoView).not.toHaveBeenCalled();

    rerender(logPanel(meeting, log.slice(0, 2)));
    expect(itemSection(/Proposal A/)).toHaveFocus();

    rerender(logPanel(meeting, log));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it('goes to the section again as the tab is shown, if an open editor had kept it rendered', () => {
    const tab = (hidden: boolean) => <TabDraftsProvider hidden={hidden}>{logPanel(meeting, log)}</TabDraftsProvider>;
    const { rerender } = render(tab(false), { wrapper: TabScroller });
    window.history.replaceState(null, '', '#agenda');
    rerender(tab(true));
    act(() => itemSection(/Proposal A/).blur());
    scrollIntoView.mockClear();

    window.history.replaceState(null, '', '#log/item-b');
    rerender(tab(false));
    expect(scrollIntoView.mock.contexts).toEqual([itemSection(/Proposal B/)]);
    expect(itemSection(/Proposal B/)).toHaveFocus();
  });

  it('stays at the top when the URL names only the tab', () => {
    window.history.replaceState(null, '', '#log');
    renderLog(meeting, log);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(document.body).toHaveFocus();
  });
});

describe('LogPanel EOM speakers', () => {
  const start = '2026-01-01T00:00:00.000Z';
  const eomSpeaker: TopicSpeaker = {
    userId: 'github:bob',
    type: 'topic',
    topic: '+1 for Stage 1',
    eom: true,
    startTime: start,
    duration: 2000,
  };
  const eomReply: TopicSpeaker = {
    userId: 'github:carol',
    type: 'reply',
    topic: 'Agreed',
    eom: true,
    startTime: start,
    duration: 1000,
  };
  const plainSpeaker: TopicSpeaker = {
    userId: 'github:alice',
    type: 'topic',
    topic: 'Main point',
    startTime: start,
    duration: 60_000,
  };
  const itemStarted = started(start, 'Proposal A', 'item-a');

  /** The log for an item in which `speakers` discussed a topic. */
  function topicDiscussed(speakers: TopicSpeaker[]): LogFixture[] {
    return [itemStarted, discussed(speakers)];
  }

  it('shows an EOM pill before the topic of a single-speaker EOM entry', () => {
    renderLog(makeMeeting(), topicDiscussed([eomSpeaker]));

    const pill = screen.getByTitle(/end of message/i);
    expect(precedes(pill, screen.getByText('+1 for Stage 1'))).toBe(true);
  });

  it('shows an EOM pill on a nested EOM reply only', () => {
    renderLog(makeMeeting(), topicDiscussed([plainSpeaker, eomReply]));

    const pills = screen.getAllByTitle(/end of message/i);
    expect(pills).toHaveLength(1);
    expect(precedes(pills[0], screen.getByText('Agreed'))).toBe(true);
    expect(precedes(screen.getByText('Main point'), pills[0])).toBe(true);
  });

  it('shows an EOM pill on the ongoing topic group', () => {
    const { duration: _ongoing, ...ongoing } = eomSpeaker;
    renderLog(makeMeeting({ current: { agendaItemId: 'item-a', topicSpeakers: [ongoing] } }), [itemStarted]);

    expect(screen.getByTitle(/end of message/i)).toBeTruthy();
  });

  it('writes the standard marker into the Markdown export', () => {
    renderLog(makeMeeting(), topicDiscussed([eomSpeaker, eomReply]));

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    const markdown = vi.mocked(downloadFile).mock.calls.at(-1)![0];
    expect(markdown).toMatch(/^- \*\*New Topic:\*\* \+1 for Stage 1 \(EOM\) \(2 sec\) — @bob$/m);
    expect(markdown).toMatch(/^ {2}- \*\*Reply:\*\* Agreed \(EOM\) \(1 sec\) — @carol$/m);
  });

  it("shows an EOM speaker's +1s after their name on a single-speaker entry", () => {
    renderLog(makeMeeting(), topicDiscussed([{ ...eomSpeaker, supporters: ['github:alice', 'github:carol'] }]));

    const stack = screen.getByRole('group', { name: '+1s' });
    expect(
      within(stack)
        .getAllByRole('img')
        .map((img) => img.getAttribute('title')),
    ).toEqual(['Alice (@alice · github)', 'Carol (@carol · github)']);
    expect(precedes(screen.getByText('Bob'), stack)).toBe(true);
    expect(screen.queryByRole('button', { name: /^\+1 entry/ })).toBeNull();
  });

  it("shows a nested EOM reply's +1s on that reply only", () => {
    renderLog(makeMeeting(), topicDiscussed([plainSpeaker, { ...eomReply, supporters: ['github:bob'] }]));

    const stack = screen.getByRole('group', { name: '+1s' });
    expect(within(stack).getByRole('img').getAttribute('title')).toBe('Bob (@bob · github)');
    expect(precedes(screen.getByText('Carol'), stack)).toBe(true);
  });

  it("lists an EOM speaker's +1s in the Markdown export", () => {
    renderLog(
      makeMeeting(),
      topicDiscussed([
        { ...eomSpeaker, supporters: ['github:alice', 'github:carol'] },
        { ...eomReply, supporters: ['github:bob'] },
      ]),
    );

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    const markdown = vi.mocked(downloadFile).mock.calls.at(-1)![0];
    expect(markdown).toMatch(
      /^- \*\*New Topic:\*\* \+1 for Stage 1 \(EOM\) \(2 sec\) — @bob \(\+1: @alice, @carol\)$/m,
    );
    expect(markdown).toMatch(/^ {2}- \*\*Reply:\*\* Agreed \(EOM\) \(1 sec\) — @carol \(\+1: @bob\)$/m);
  });
});

describe('LogPanel topics that were never written', () => {
  const turn = (type: TopicSpeaker['type'], topic: string): TopicSpeaker => ({
    userId: 'github:bob',
    type,
    topic,
    startTime: at(1),
    duration: 60_000,
  });
  const log: LogFixture[] = [
    started(at(0), 'One', 'item-a'),
    // The last has the capitals that older logs have.
    discussed([turn('topic', 'New Topic'), turn('reply', 'Reply'), turn('question', 'Clarifying question')]),
    // The author's own words, though another type's default.
    discussed([turn('topic', 'Clarifying Question')]),
  ];

  it('says so, rather than repeating the type', () => {
    renderLog(makeMeeting(), log);
    const texts = within(itemSection(/One/))
      .getAllByText(/^(Topic|Reply|Clarifying Question):?$/)
      .map((label) => label.closest('p')!.textContent);
    // The last is found by its type and by its topic.
    expect([...new Set(texts)]).toEqual([
      'Topic: not written down',
      'Reply: not written down',
      'Clarifying Question: not written down',
      'Topic: Clarifying Question',
    ]);
  });

  it('says so in the Markdown export', () => {
    renderLog(makeMeeting(), log);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const markdown = vi.mocked(downloadFile).mock.calls.at(-1)![0] as string;
    expect(markdown.split('\n').filter((line) => line.includes('@bob') && line.includes('**'))).toEqual([
      '- **New Topic:** _not written down_ (1 min) — @bob',
      '  - **Reply:** _not written down_ (1 min) — @bob',
      '  - **Clarifying Question:** _not written down_ (1 min) — @bob',
      '- **New Topic:** Clarifying Question (1 min) — @bob',
    ]);
  });
});

describe('LogPanel undone advancements', () => {
  const turn = (minutes: number, topic: string, durationMs?: number): TopicSpeaker => ({
    userId: 'github:bob',
    type: 'topic',
    topic,
    startTime: at(minutes),
    ...(durationMs !== undefined ? { duration: durationMs } : {}),
  });
  const log: LogFixture[] = [
    started(at(0), 'One', 'item-a'),
    discussed([turn(0, 'First topic', 300_000)]),
    discussed([turn(5, 'Called by mistake', 60_000)]),
    { type: 'next-speaker-undone', timestamp: at(6), chairId: 'github:alice' },
  ];
  const meeting = () => makeMeeting({ current: { agendaItemId: 'item-a', topicSpeakers: [turn(6, 'First topic')] } });

  it('keeps the turn cut short, and says who undid it before the turn that carries on', () => {
    renderLog(meeting(), log);

    const events = within(screen.getByRole('region', { name: /One/ }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(events).toHaveLength(4);
    expect(events[0]).toMatch(/First topic.*5m/);
    expect(events[1]).toMatch(/Called by mistake.*1m/);
    expect(events[2]).toMatch(/Next speaker undone by.*Alice/);
    expect(events[3]).toMatch(/First topic/);
  });

  it('exports the undo in its place', () => {
    renderLog(meeting(), log);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    const markdown = vi.mocked(downloadFile).mock.calls.at(-1)![0] as string;
    expect(markdown.split('\n').filter((line) => /topic|mistake|undone/.test(line))).toEqual([
      '- **New Topic:** First topic (5 min) — @bob',
      '- **New Topic:** Called by mistake (1 min) — @bob',
      'Next speaker undone — @alice (2026-01-01 10:06:00 UTC)',
      '- **New Topic:** First topic (ongoing) — @bob',
    ]);
  });
});

describe('LogPanel conclusions', () => {
  const JUNE = 'The draft freezes in June';
  const JULY = 'The draft freezes in July';
  /** A change to the conclusion of the item in `logged`, which the entry `e1` ended. */
  const edited = (minutes: number, conclusion?: string, chairId: 'github:alice' | 'github:bob' = 'github:bob') => ({
    type: 'conclusion-edited' as const,
    timestamp: at(minutes),
    chairId,
    finishedId: 'e1',
    ...(conclusion !== undefined ? { conclusion } : {}),
  });
  /** The log of an item that finished with `conclusion`, then whatever `edits` were made to it. */
  const logged = (conclusion: string | undefined, ...edits: LogFixture[]): LogFixture[] => [
    started(at(0), 'Report', 'item-1'),
    finished(at(10), 'Report', 600_000, { conclusion }),
    ...edits,
  ];

  interface Viewer {
    user?: User;
    presenting?: boolean;
    chairIds?: MeetingState['chairIds'];
    agenda?: AgendaEntry[];
  }

  /** Render `log` to `viewer`, by default its chair, Alice. `answers` holds the server's answer to each edit. */
  function renderConclusion(log: LogFixture[], viewer: Viewer = {}) {
    const emit = vi.fn();
    const answers: Answer[] = [];
    const socket = answeringSocket(emit, (answer) => answers.push(answer));
    const tree = (
      log: LogFixture[],
      { user = alice, presenting = false, chairIds = ['github:alice'], agenda = [] }: Viewer,
    ) => (
      <TestMeetingProvider meeting={makeMeeting({ chairIds, agenda })} user={user}>
        <SocketContext value={socket}>
          <LogPanel
            log={log.map((entry, i) => ({ ...entry, id: `e${i}` }) as LogEntry)}
            status="loaded"
            presenting={presenting}
          />
        </SocketContext>
      </TestMeetingProvider>
    );
    const { rerender } = render(tree(log, viewer));
    return { emit, answers, update: (log: LogFixture[], viewer: Viewer = {}) => rerender(tree(log, viewer)) };
  }

  const section = () => screen.getByRole('region', { name: /Report/ });
  const button = (name: string) => within(section()).getByRole('button', { name });
  const buttons = () =>
    within(section())
      .queryAllByRole('button')
      .map((b) => b.textContent);
  const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Conclusion' });
  const openEditor = (name = 'Edit conclusion') => fireEvent.click(button(name));
  const type = (value: string) => fireEvent.change(field(), { target: { value } });

  it.each<[name: string, log: LogFixture[], text: RegExp, everyone: string[], chair: string]>([
    ['never changed', logged(JUNE), /Conclusion: The draft freezes in June/, [], 'Edit conclusion'],
    [
      'corrected once',
      logged(JUNE, edited(12, JULY)),
      /Conclusion: The draft freezes in July.*Corrected by Bob/,
      ['Show original'],
      'Edit conclusion',
    ],
    [
      'corrected more than once',
      logged(JUNE, edited(12, 'May'), edited(13, JULY, 'github:alice')),
      /Conclusion: The draft freezes in July.*Corrected by Alice/,
      ['Show earlier versions'],
      'Edit conclusion',
    ],
    ['none recorded', logged(undefined), /^(?!.*[Cc]onclusion:)/, [], 'Add conclusion'],
    [
      'added later',
      logged(undefined, edited(12, JULY)),
      /Conclusion: The draft freezes in July.*Added by Bob/,
      [],
      'Edit conclusion',
    ],
    [
      'removed',
      logged(JUNE, edited(12)),
      /^(?!.*freezes).*Conclusion removed by Bob/,
      ['Show original'],
      'Add conclusion',
    ],
  ])('%s: shows everyone what became of it, and lets chairs change it', (_name, log, text, everyone, chair) => {
    const { update } = renderConclusion(log, { user: carol });
    expect(section().textContent).toMatch(text);
    expect(buttons()).toEqual(everyone);

    update(log, { user: alice });
    expect(section().textContent).toMatch(text);
    expect(buttons()).toEqual([...everyone, chair]);
    // Every finished item has such a button, so a screen reader needs to know which this is.
    expect(button(chair)).toHaveAccessibleDescription('Report');
  });

  it('has nothing to change while the item is running', () => {
    render(
      <TestMeetingProvider
        meeting={makeMeeting({ current: { agendaItemId: 'item-1', topicSpeakers: [] } })}
        user={alice}
      >
        <LogPanel log={[{ ...started(at(0), 'Report', 'item-1'), id: 'e0' } as LogEntry]} status="loaded" />
      </TestMeetingProvider>,
    );
    expect(buttons()).toEqual([]);
  });

  it('lists every earlier version when asked, oldest first, with who wrote each and when', () => {
    renderConclusion(logged(JUNE, edited(12, 'In **May**'), edited(13), edited(14, JULY, 'github:alice')), {
      user: carol,
    });
    expect(section()).not.toHaveTextContent(JUNE);
    const toggle = button('Show earlier versions');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggle);
    const versions = within(screen.getByRole('list', { name: 'Earlier versions' })).getAllByRole('listitem');
    expect(versions.map((v) => v.textContent)).toEqual([
      `${JUNE}Alice, ${formatClockTime(at(10))}`,
      `In MayBob, ${formatClockTime(at(12))}`,
    ]);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveTextContent('Hide earlier versions');

    fireEvent.click(toggle);
    expect(section()).not.toHaveTextContent(JUNE);
  });

  it.each([
    ['1 day', []],
    ['several days', [started(local(27, 10, 0), 'Opening'), finished(local(27, 10, 30), 'Opening', 30 * 60_000)]],
  ])('dates an earlier version only if it isn’t from the day its item ended, in a meeting of %s', (_, before) => {
    const edit = (timestamp: string, conclusion: string) => ({ ...edited(0, conclusion), timestamp });
    const ended = local(28, 10, 25);
    const sameDay = local(28, 16, 40);
    const later = local(30, 9, 12);
    const log = [
      started(local(28, 10, 1), 'Report', 'item-1'),
      finished(ended, 'Report', 24 * 60_000, { conclusion: JUNE }),
      edit(sameDay, 'May'),
      edit(later, 'April'),
      edit(local(30, 9, 30), JULY),
    ].map((entry) => ('finishedId' in entry ? { ...entry, finishedId: `e${before.length + 1}` } : entry));
    renderConclusion([...before, ...log], { user: carol });

    fireEvent.click(button('Show earlier versions'));
    const versions = within(screen.getByRole('list', { name: 'Earlier versions' })).getAllByRole('listitem');
    expect(versions.map((v) => v.textContent)).toEqual([
      `${JUNE}Alice, ${formatClockTime(ended)}`,
      `MayBob, ${formatClockTime(sameDay)}`,
      `AprilBob, ${dated(later)}`,
    ]);
  });

  it('is edited in place, from the text as it is, and shows the new one once it is logged', () => {
    const { emit, answers, update } = renderConclusion(logged(JUNE, edited(12, JULY)));
    openEditor();
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue(JULY);
    expect(field().selectionStart).toBe(JULY.length);

    type('The draft freezes in August');
    fireEvent.click(button('Save'));
    expect(emit).toHaveBeenCalledExactlyOnceWith('conclusion:edit', {
      finishedId: 'e1',
      latestId: 'e2',
      conclusion: 'The draft freezes in August',
    });
    act(() => answers[0](null, { ok: true }));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    update(logged(JUNE, edited(12, JULY), edited(13, 'The draft freezes in August', 'github:alice')));
    expect(section()).toHaveTextContent(/Conclusion: The draft freezes in August.*Corrected by Alice/);
  });

  it('is saved with Ctrl+Enter, while Enter starts a new line and Esc keeps what was typed', () => {
    const { emit } = renderConclusion(logged(undefined));
    openEditor('Add conclusion');
    expect(field()).toHaveValue('');
    type('Stage 3');
    fireEvent.keyDown(field(), { key: 'Enter' });
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(emit).not.toHaveBeenCalled();
    expect(field()).toHaveValue('Stage 3');
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true });
    expect(emit).toHaveBeenCalledExactlyOnceWith('conclusion:edit', expect.objectContaining({ conclusion: 'Stage 3' }));
  });

  it('gives the focus back to the button that opened the editor, unless it has moved on', () => {
    const { answers } = renderConclusion(logged(JUNE));
    openEditor();
    button('Cancel').focus();
    fireEvent.click(button('Cancel'));
    expect(button('Edit conclusion')).toHaveFocus();

    openEditor();
    type(JULY);
    fireEvent.click(button('Save'));
    screen.getByRole('button', { name: 'Export' }).focus();
    act(() => answers[0](null, { ok: true }));
    expect(screen.getByRole('button', { name: 'Export' })).toHaveFocus();
  });

  // The server accepts a conclusion a moment before the log gains it.
  it('keeps the focus on the button as the first conclusion arrives', () => {
    const { answers, update } = renderConclusion(logged(undefined));
    openEditor('Add conclusion');
    type(JULY);
    fireEvent.click(button('Save'));
    act(() => answers[0](null, { ok: true }));
    expect(button('Add conclusion')).toHaveFocus();
    update(logged(undefined, edited(12, JULY, 'github:alice')));
    expect(button('Edit conclusion')).toHaveFocus();
  });

  it('doesn’t take the focus back once it has moved on', () => {
    const { update } = renderConclusion(logged(undefined));
    const elsewhere = screen.getByRole('button', { name: 'Export' });
    openEditor('Add conclusion');
    fireEvent.click(button('Cancel'));
    elsewhere.focus();

    // Another chair adds one.
    update(logged(undefined, edited(12, JULY)));
    expect(button('Edit conclusion')).toBeInTheDocument();
    expect(elsewhere).toHaveFocus();

    // Its user stops being a chair, then is one again.
    update(logged(undefined, edited(12, JULY)), { chairIds: ['github:bob'] });
    update(logged(undefined, edited(12, JULY)));
    expect(button('Edit conclusion')).toBeInTheDocument();
    expect(elsewhere).toHaveFocus();
  });

  it('says so when another chair changes it meanwhile, keeps what was typed, and then replaces theirs', () => {
    const { emit, update } = renderConclusion(logged(JUNE));
    openEditor();
    type('The draft freezes in August');
    update(logged(JUNE, edited(12, JULY)));
    expect(field()).toHaveValue('The draft freezes in August');
    expect(screen.getByRole('alert')).toHaveTextContent(
      `Bob has changed this conclusion since you started. Saving replaces their version: ${JULY}`,
    );

    fireEvent.click(button('Save'));
    expect(emit).toHaveBeenCalledExactlyOnceWith('conclusion:edit', expect.objectContaining({ latestId: 'e2' }));
  });

  it('says so when another chair removes it meanwhile', () => {
    const { update } = renderConclusion(logged(JUNE));
    openEditor();
    update(logged(JUNE, edited(12)));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Bob has removed this conclusion since you started. Saving puts yours in its place.',
    );
  });

  // Their own change, saved just as the connection dropped, comes back this way.
  it('has nothing to say about a change to the same text', () => {
    const { update } = renderConclusion(logged(JUNE));
    openEditor();
    type(`${JULY} `);
    update(logged(JUNE, edited(12, JULY, 'github:alice')));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  describe('for its presenters', () => {
    type Presenters = AgendaItem['presenterIds'];
    /** The agenda, with the item in `logged` presented by `presenterIds`, and another that Carol presents. */
    const presentedBy = (...presenterIds: Presenters): AgendaEntry[] => [
      { ...agendaItem('item-1', 'Report'), presenterIds } as AgendaItem,
      { ...agendaItem('item-2', 'Other'), presenterIds: ['github:carol'] } as AgendaItem,
    ];
    /** A log in which the item started with `presenterIds`. */
    const startedWith = (...itemPresenterIds: Presenters): LogFixture[] => {
      const [start, ...rest] = logged(JUNE);
      return [{ ...start, itemPresenterIds } as LogFixture, ...rest];
    };

    it.each<[name: string, log: LogFixture[], agenda: AgendaEntry[], canEdit: boolean]>([
      ['the only presenter', startedWith('github:bob'), presentedBy('github:bob'), true],
      ['one of several', startedWith('github:bob'), presentedBy('github:carol', 'github:bob'), true],
      ['one added since it started', startedWith(), presentedBy('github:bob'), true],
      ['one removed since it started', startedWith('github:bob'), presentedBy('github:carol'), false],
      ['a presenter of an item that has left the agenda', startedWith('github:bob'), [], true],
      ['somebody else', startedWith('github:carol'), presentedBy('github:carol'), false],
    ])('%s: is theirs to change only if they present it', (_name, log, agenda, canEdit) => {
      renderConclusion(log, { user: bob, agenda });
      expect(buttons()).toEqual(canEdit ? ['Edit conclusion'] : []);
    });

    it('is edited as by a chair, until they stop presenting it', () => {
      const log = startedWith('github:bob');
      const viewer = { user: bob, agenda: presentedBy('github:bob') };
      const { emit, update } = renderConclusion(log, viewer);
      openEditor();
      type(JULY);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(emit).toHaveBeenCalledExactlyOnceWith('conclusion:edit', {
        finishedId: 'e1',
        latestId: 'e1',
        conclusion: JULY,
      });

      update(log, { ...viewer, agenda: presentedBy('github:carol') });
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(buttons()).toEqual([]);
    });

    it('doesn’t come with the chairs’ controls for the queue it left', () => {
      const log = startedWith('github:bob');
      log[1] = finished(at(10), 'Report', 600_000, { conclusion: JUNE, remainingQueue: 'Reply: Left over (carol)' });
      renderConclusion(log, { user: bob, agenda: presentedBy('github:bob') });
      expect(buttons()).toEqual(['Edit conclusion']);
    });
  });

  it('keeps what was typed as its item, or another, moves to another session', () => {
    const report = agendaItem('item-1', 'Report');
    const next = agendaItem('item-2', 'Next');
    const [morning, afternoon] = [agendaSession('am', 'Morning'), agendaSession('pm', 'Afternoon')];
    const log = [
      ...logged(undefined),
      started(at(10), 'Next', 'item-2'),
      finished(at(20), 'Next', 600_000, { conclusion: JUNE }),
    ];
    const { update } = renderConclusion(log, { agenda: [morning, report, afternoon, next] });
    fireEvent.click(screen.getByRole('button', { name: 'Edit conclusion' }));
    type(JULY);
    const typedIn = field();
    for (const agenda of [
      [morning, afternoon, report, next],
      [morning, next, afternoon, report],
      [report, next],
    ]) {
      update(log, { agenda });
      expect(field()).toBe(typedIn);
      expect(field()).toHaveFocus();
      expect(field()).toHaveValue(JULY);
    }
  });

  it('closes the editor of somebody who stops being a chair, for good', () => {
    const { update } = renderConclusion(logged(JUNE));
    openEditor();
    update(logged(JUNE), { chairIds: ['github:bob'] });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    update(logged(JUNE));
    expect(buttons()).toEqual(['Edit conclusion']);
  });

  it('is shown while the meeting is presented, with its controls hidden and what was typed kept', () => {
    const { update } = renderConclusion(logged(JUNE, edited(12, JULY)));
    const callout = () =>
      within(section())
        .getByText(/Corrected by/)
        .closest('div');
    for (const name of ['Show original', 'Edit conclusion']) {
      expect(button(name).closest('.presentation-hidden')).not.toBeNull();
    }
    openEditor();
    type('The draft freezes in August');
    // The editor takes its place, except on paper, which leaves the editor out.
    expect(callout()).toHaveClass('hidden', 'print:flex');
    update(logged(JUNE, edited(12, JULY)), { presenting: true });
    expect(field().closest('.presentation-hidden')).not.toBeNull();
    expect(callout()).not.toHaveClass('hidden');
    expect(callout()).toHaveTextContent(/Conclusion: The draft freezes in July.*Corrected by Bob/);
    update(logged(JUNE, edited(12, JULY)));
    expect(field()).toHaveValue('The draft freezes in August');
  });

  it.each<[name: string, log: LogFixture[], exported: string[]]>([
    ['never changed', logged(JUNE), [`**Conclusion:** ${JUNE}`]],
    [
      'corrected',
      logged('June,\nor later', edited(12, 'May', 'github:alice'), edited(13, JULY)),
      [
        `**Conclusion:** ${JULY}`,
        '',
        'Corrected by @bob (2026-01-01 10:13:00 UTC). Earlier versions:',
        '',
        '- June, or later — @alice (2026-01-01 10:10:00 UTC)',
        '- May — @alice (2026-01-01 10:12:00 UTC)',
      ],
    ],
    [
      'added',
      logged(undefined, edited(12, JULY)),
      [`**Conclusion:** ${JULY}`, '', 'Added by @bob (2026-01-01 10:12:00 UTC)'],
    ],
    [
      'removed',
      logged(JUNE, edited(12)),
      [
        'Conclusion removed by @bob (2026-01-01 10:12:00 UTC). Earlier versions:',
        '',
        `- ${JUNE} — @alice (2026-01-01 10:10:00 UTC)`,
      ],
    ],
  ])('is exported with its item and its history, when %s', (_name, log, exported) => {
    renderConclusion(log);
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    const markdown = vi.mocked(downloadFile).mock.calls.at(-1)![0] as string;
    const [, afterFinish] = markdown.split('**Finished** (10 min, 0 participants) — @alice\n');
    expect(afterFinish).toBe(['', ...exported, ''].join('\n'));
  });
});

describe('LogPanel rendering', () => {
  // A long log takes over a second to render, so a poll's votes would freeze
  // the page if each of them rendered all of it.
  it('renders only the running item again as the meeting goes on around the log', () => {
    // Counts renders of each item by how often its name is looked up, which
    // building the sections doesn't do.
    const reads = { One: 0, Two: 0 };
    const counted = (name: keyof typeof reads, entry: LogFixture) =>
      Object.defineProperty({ ...entry, id: name } as LogEntry, 'itemName', {
        get: () => {
          reads[name]++;
          return name;
        },
      });
    const log = [
      counted('One', started(at(0), 'One', 'item-1')),
      { ...finished(at(10), 'One', 600_000), id: 'finished' } as LogEntry,
      counted('Two', started(at(10), 'Two', 'item-2')),
    ];
    const meeting = makeMeeting({
      agenda: [agendaItem('item-1', 'One'), agendaItem('item-2', 'Two')],
      current: { agendaItemId: 'item-2', topicSpeakers: [] },
    });
    const panel = (next: MeetingState, activeConnections = 1) => (
      <TestMeetingProvider meeting={next} activeConnections={activeConnections}>
        <LogPanel log={log} status="loaded" />
      </TestMeetingProvider>
    );
    const { rerender } = render(panel(meeting));
    const before = { ...reads };
    expect(before.One).toBeGreaterThan(0);

    // Somebody connects, and then the queue closes.
    rerender(panel(meeting, 2));
    rerender(panel({ ...meeting, queue: { ...meeting.queue, closed: true } }));
    expect(reads).toEqual(before);

    const speaker: TopicSpeaker = { userId: 'github:bob', type: 'topic', topic: 'A new topic', startTime: at(11) };
    rerender(panel({ ...meeting, current: { agendaItemId: 'item-2', topicSpeakers: [speaker] } }));
    expect(screen.getByText('A new topic')).toBeTruthy();
    expect(reads.One).toBe(before.One);
  });
});

describe('LogPanel without a log', () => {
  const panel = (status: ComponentProps<typeof LogPanel>['status']) => (
    <TestMeetingProvider meeting={makeMeeting()}>
      <LogPanel log={[]} status={status} />
    </TestMeetingProvider>
  );

  it('says that there are no events only once it knows', () => {
    const { container, rerender } = render(panel('loading'));
    expect(container.textContent).toBe('Loading…');

    rerender(panel('failed'));
    expect(container.textContent).toBe('Couldn’t load the Log. Trying again…');

    rerender(panel('loaded'));
    expect(container.textContent).toMatch(/^The Log is empty/);
  });
});
