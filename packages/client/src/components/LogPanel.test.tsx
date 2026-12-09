import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { MeetingState, User, LogEntry, TopicSpeaker } from '@tcq/shared';
import { LogPanel } from './LogPanel.js';
import { formatLocalDateTime } from '../lib/timeFormat.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { makeMeeting as buildMeeting } from '../test/makeMeeting.js';

// LogPanel reads the meeting log via the useMeetingLog hook (which
// itself calls fetch + listens for log:dirty). For unit tests we
// short-circuit the hook with a deterministic, in-memory entries
// array so each test can assert against a known log slice without
// spinning up a server or a fetch mock.
vi.mock('../hooks/useMeetingLog.js', () => ({
  useMeetingLog: vi.fn(() => ({ entries: [], loading: false })),
}));
import { useMeetingLog } from '../hooks/useMeetingLog.js';

// Capture the Markdown export instead of downloading it.
vi.mock('../lib/download.js', () => ({ downloadFile: vi.fn() }));
import { downloadFile } from '../lib/download.js';

const mockUseMeetingLog = vi.mocked(useMeetingLog);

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

/**
 * `log` is supplied without `id`s — the helper assigns sequential ids
 * so tests don't have to. The values themselves are not asserted on,
 * just used for React keys.
 */
type LogFixture = Omit<LogEntry, 'id'>;

function renderLog(meeting: MeetingState, log: LogFixture[] = []) {
  const entries = log.map((entry, i) => ({ ...entry, id: `e${i}` }) as LogEntry);
  mockUseMeetingLog.mockReturnValue({ entries, loading: false });
  return render(
    <TestMeetingProvider meeting={meeting}>
      <LogPanel />
    </TestMeetingProvider>,
  );
}

describe('LogPanel', () => {
  it('shows empty state message when there are no log entries', () => {
    renderLog(makeMeeting());
    expect(screen.getByText(/no events yet/i)).toBeTruthy();
  });

  it('renders a meeting-started entry', () => {
    renderLog(makeMeeting(), [
      {
        type: 'meeting-started',
        timestamp: new Date().toISOString(),
        chairId: 'github:alice',
      },
    ]);
    expect(screen.getByText('Meeting started')).toBeTruthy();
    expect(screen.getByText('Alice')).toBeTruthy();
  });

  it('renders an agenda-item-started entry with "Started:" prefix', () => {
    renderLog(makeMeeting(), [
      {
        type: 'agenda-item-started',
        timestamp: new Date().toISOString(),
        chairId: 'github:alice',
        itemName: 'Proposal A',
        itemPresenterIds: ['github:bob'],
      },
    ]);
    expect(screen.getByText('Started:')).toBeTruthy();
    expect(screen.getByText('Proposal A')).toBeTruthy();
    // Chair badge should be shown (not the item presenter)
    expect(screen.getByText('Alice')).toBeTruthy();
  });

  it('renders an agenda-item-finished entry with duration, chair, and participants', () => {
    renderLog(makeMeeting(), [
      {
        type: 'agenda-item-finished',
        timestamp: new Date().toISOString(),
        chairId: 'github:carol',
        itemName: 'Proposal A',
        duration: 15 * 60 * 1000, // 15 min
        participantIds: ['github:alice', 'github:bob'],
      },
    ]);
    expect(screen.getByText('Finished:')).toBeTruthy();
    expect(screen.getByText('Proposal A')).toBeTruthy();
    expect(screen.getByText('15 min')).toBeTruthy();
    // Chair badge
    expect(screen.getByText('Carol')).toBeTruthy();
    // Participants
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();
  });

  it('renders remaining queue in a disclosure on agenda-item-finished', () => {
    renderLog(makeMeeting(), [
      {
        type: 'agenda-item-finished',
        timestamp: new Date().toISOString(),
        chairId: 'github:alice',
        itemName: 'Proposal A',
        duration: 5 * 60 * 1000,
        participantIds: [],
        remainingQueue: 'New Topic: Leftover (bob)',
      },
    ]);
    expect(screen.getByText('Remaining queue')).toBeTruthy();
    expect(screen.getByText('New Topic: Leftover (bob)')).toBeTruthy();
  });

  it('does not show remaining queue when absent', () => {
    renderLog(makeMeeting(), [
      {
        type: 'agenda-item-finished',
        timestamp: new Date().toISOString(),
        chairId: 'github:alice',
        itemName: 'Proposal A',
        duration: 5 * 60 * 1000,
        participantIds: [],
      },
    ]);
    expect(screen.queryByText('Remaining queue')).toBeNull();
  });

  it('renders the conclusion on agenda-item-finished when present', () => {
    renderLog(makeMeeting(), [
      {
        type: 'agenda-item-finished',
        timestamp: new Date().toISOString(),
        chairId: 'github:alice',
        itemName: 'Proposal A',
        duration: 5 * 60 * 1000,
        participantIds: [],
        conclusion: 'Decided to advance to stage 3',
      },
    ]);
    expect(screen.getByText('Conclusion:')).toBeTruthy();
    expect(screen.getByText('Decided to advance to stage 3')).toBeTruthy();
  });

  it('does not render Conclusion label when conclusion is absent', () => {
    renderLog(makeMeeting(), [
      {
        type: 'agenda-item-finished',
        timestamp: new Date().toISOString(),
        chairId: 'github:alice',
        itemName: 'Proposal A',
        duration: 5 * 60 * 1000,
        participantIds: [],
      },
    ]);
    expect(screen.queryByText('Conclusion:')).toBeNull();
  });

  it('renders a compact topic-discussed entry for a single speaker', () => {
    const speakers: TopicSpeaker[] = [
      {
        userId: 'github:bob',
        type: 'topic',
        topic: 'My discussion point',
        startTime: new Date().toISOString(),
        duration: 3 * 60 * 1000,
      },
    ];
    renderLog(makeMeeting(), [
      {
        type: 'topic-discussed',
        timestamp: speakers[0].startTime,
        chairId: 'github:alice',
        topicName: 'My discussion point',
        speakers,
        duration: 3 * 60 * 1000,
      },
    ]);
    // Topic text shown once (compact format, no nested rows)
    const matches = screen.getAllByText('My discussion point');
    expect(matches).toHaveLength(1);
    expect(screen.getByText('Bob')).toBeTruthy();
    expect(screen.getByText('3 min')).toBeTruthy();
  });

  it('renders an expanded topic-discussed entry without duplicating the first speaker', () => {
    const now = new Date();
    const speakers: TopicSpeaker[] = [
      {
        userId: 'github:bob',
        type: 'topic',
        topic: 'Main point',
        startTime: now.toISOString(),
        duration: 2 * 60 * 1000,
      },
      {
        userId: 'github:carol',
        type: 'reply',
        topic: 'I agree',
        startTime: new Date(now.getTime() + 120000).toISOString(),
        duration: 60 * 1000,
      },
    ];
    renderLog(makeMeeting(), [
      {
        type: 'topic-discussed',
        timestamp: speakers[0].startTime,
        chairId: 'github:alice',
        topicName: 'Main point',
        speakers,
        duration: 3 * 60 * 1000,
      },
    ]);
    // Topic name appears once in the heading, not duplicated as a nested row
    const topicMatches = screen.getAllByText('Main point');
    expect(topicMatches).toHaveLength(1);
    // First speaker's badge is in the heading
    expect(screen.getByText('Bob')).toBeTruthy();
    // Reply appears as a nested row
    expect(screen.getByText('I agree')).toBeTruthy();
    expect(screen.getByText('Carol')).toBeTruthy();
    expect(screen.getByText('Reply:')).toBeTruthy();
  });

  it('renders a poll-ran entry with chair, voters, and results', () => {
    renderLog(makeMeeting(), [
      {
        type: 'poll-ran',
        timestamp: new Date().toISOString(),
        startChairId: 'github:alice',
        endChairId: 'github:alice',
        duration: 2 * 60 * 1000,
        totalVoters: 5,
        results: [
          { emoji: '👍', label: 'Yes', count: 4 },
          { emoji: '👎', label: 'No', count: 1 },
        ],
      },
    ]);
    expect(screen.getByText('Ran a poll')).toBeTruthy();
    expect(screen.getByText('2 min')).toBeTruthy();
    expect(screen.getByText('5 voters')).toBeTruthy();
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.getByText(/Yes: 4/)).toBeTruthy();
    expect(screen.getByText(/No: 1/)).toBeTruthy();
  });

  it('shows both chairs on poll-ran when start and end chairs differ', () => {
    renderLog(makeMeeting(), [
      {
        type: 'poll-ran',
        timestamp: new Date().toISOString(),
        startChairId: 'github:alice',
        endChairId: 'github:bob',
        duration: 60 * 1000,
        totalVoters: 1,
        results: [{ emoji: '👍', label: 'Yes', count: 1 }],
      },
    ]);
    expect(screen.getByText('Alice')).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();
  });

  it('renders a poll-ran entry with topic when provided', () => {
    renderLog(makeMeeting(), [
      {
        type: 'poll-ran',
        timestamp: new Date().toISOString(),
        startChairId: 'github:alice',
        endChairId: 'github:alice',
        topic: 'Should we advance?',
        duration: 60 * 1000,
        totalVoters: 3,
        results: [{ emoji: '👍', label: 'Yes', count: 3 }],
      },
    ]);
    expect(screen.getByText(/Should we advance\?/)).toBeTruthy();
  });

  it('renders a poll-ran topic as markdown and its date-times in local time', () => {
    const { container } = renderLog(makeMeeting(), [
      {
        type: 'poll-ran',
        timestamp: new Date().toISOString(),
        startChairId: 'github:alice',
        endChairId: 'github:alice',
        topic: '**Break** until 2026-12-08T15:00Z?',
        duration: 60 * 1000,
        totalVoters: 3,
        results: [{ emoji: '👍', label: 'Back at 2026-12-08T16:00Z', count: 3 }],
      },
    ]);
    expect(screen.getByText('Break').tagName).toBe('STRONG');
    expect(container.querySelector('time[datetime="2026-12-08T15:00:00.000Z"]')?.textContent).toBe(
      formatLocalDateTime(Date.UTC(2026, 11, 8, 15), { hasSeconds: false }),
    );
    expect(container.querySelector('time[datetime="2026-12-08T16:00:00.000Z"]')?.textContent).toBe(
      formatLocalDateTime(Date.UTC(2026, 11, 8, 16), { hasSeconds: false }),
    );
  });

  it('renders the current topic group as ongoing', () => {
    const speakers: TopicSpeaker[] = [
      {
        userId: 'github:bob',
        type: 'topic',
        topic: 'Active discussion',
        startTime: new Date().toISOString(),
      },
    ];
    renderLog(makeMeeting({ current: { topicSpeakers: speakers } }));
    expect(screen.getByText('Active discussion')).toBeTruthy();
    expect(screen.getByText('ongoing')).toBeTruthy();
  });

  it('renders entries in reverse chronological order', () => {
    const t1 = '2026-01-01T10:00:00Z';
    const t2 = '2026-01-01T10:05:00Z';
    renderLog(makeMeeting(), [
      { type: 'meeting-started', timestamp: t1, chairId: 'github:alice' },
      {
        type: 'agenda-item-started',
        timestamp: t2,
        chairId: 'github:alice',
        itemName: 'Item 1',
        itemPresenterIds: ['github:alice'],
      },
    ]);
    const started = screen.getByText('Meeting started');
    const item = screen.getByText('Started:');
    // In the DOM, the agenda-item-started (later timestamp) should come before meeting-started
    expect(item.compareDocumentPosition(started) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('renders a separator after agenda-item-started entries', () => {
    const { container } = renderLog(makeMeeting(), [
      { type: 'meeting-started', timestamp: '2026-01-01T10:00:00Z', chairId: 'github:alice' },
      {
        type: 'agenda-item-started',
        timestamp: '2026-01-01T10:00:00Z',
        chairId: 'github:alice',
        itemName: 'Item 1',
        itemPresenterIds: ['github:alice'],
      },
      {
        type: 'agenda-item-finished',
        timestamp: '2026-01-01T10:10:00Z',
        chairId: 'github:alice',
        itemName: 'Item 1',
        duration: 600000,
        participantIds: ['github:alice'],
      },
      {
        type: 'agenda-item-started',
        timestamp: '2026-01-01T10:10:00Z',
        chairId: 'github:alice',
        itemName: 'Item 2',
        itemPresenterIds: ['github:bob'],
      },
    ]);
    const separators = container.querySelectorAll('hr');
    // Separator after each agenda-item-started except the last in the reversed list
    expect(separators.length).toBeGreaterThanOrEqual(1);
  });

  it('shows who requested a poll that was started from an approved request', () => {
    renderLog(makeMeeting(), [
      {
        type: 'poll-ran',
        timestamp: new Date().toISOString(),
        startChairId: 'github:alice',
        endChairId: 'github:alice',
        requesterId: 'github:bob',
        duration: 60 * 1000,
        totalVoters: 2,
        results: [{ emoji: '👍', label: 'Yes', count: 2 }],
      },
    ]);
    expect(screen.getByText('requested by')).toBeTruthy();
    expect(screen.getByText('Bob')).toBeTruthy();
  });

  it('uses singular "voter" for a single voter', () => {
    renderLog(makeMeeting(), [
      {
        type: 'poll-ran',
        timestamp: new Date().toISOString(),
        startChairId: 'github:alice',
        endChairId: 'github:alice',
        duration: 60 * 1000,
        totalVoters: 1,
        results: [{ emoji: '👍', label: 'Yes', count: 1 }],
      },
    ]);
    expect(screen.getByText('1 voter')).toBeTruthy();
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

  /** A topic-discussed log entry for `speakers`, named after the first. */
  function topicDiscussed(speakers: TopicSpeaker[]): LogFixture {
    return {
      type: 'topic-discussed',
      timestamp: start,
      chairId: 'github:alice',
      topicName: speakers[0].topic,
      speakers,
      duration: 60_000,
    };
  }

  /** Whether `a` comes before `b` in document order. */
  function precedes(a: Element, b: Element): boolean {
    return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  }

  it('shows an EOM pill before the topic of a compact EOM entry', () => {
    renderLog(makeMeeting(), [topicDiscussed([eomSpeaker])]);

    const pill = screen.getByTitle(/end of message/i);
    expect(precedes(pill, screen.getByText('+1 for Stage 1'))).toBe(true);
  });

  it('shows an EOM pill on a nested EOM reply only', () => {
    renderLog(makeMeeting(), [topicDiscussed([plainSpeaker, eomReply])]);

    const pills = screen.getAllByTitle(/end of message/i);
    expect(pills).toHaveLength(1);
    expect(precedes(pills[0], screen.getByText('Agreed'))).toBe(true);
    expect(precedes(screen.getByText('Main point'), pills[0])).toBe(true);
  });

  it('shows an EOM pill on the ongoing topic group', () => {
    const { duration: _ongoing, ...ongoing } = eomSpeaker;
    renderLog(makeMeeting({ current: { topicSpeakers: [ongoing] } }));

    expect(screen.getByTitle(/end of message/i)).toBeTruthy();
  });

  it('writes the standard marker into the Markdown export', () => {
    renderLog(makeMeeting(), [topicDiscussed([eomSpeaker, eomReply])]);

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    const markdown = vi.mocked(downloadFile).mock.calls.at(-1)![0];
    expect(markdown).toMatch(/^- \*\*New Topic:\*\* \+1 for Stage 1 \(EOM\) \([^)]+\) — @bob$/m);
    expect(markdown).toMatch(/^ {2}- \*\*Reply:\*\* Agreed \(EOM\) \([^)]+\) — @carol$/m);
  });

  it("shows an EOM speaker's +1s on a compact entry", () => {
    renderLog(makeMeeting(), [topicDiscussed([{ ...eomSpeaker, supporters: ['github:alice', 'github:carol'] }])]);

    const stack = screen.getByRole('group', { name: '+1s' });
    expect(
      within(stack)
        .getAllByRole('img')
        .map((img) => img.getAttribute('title')),
    ).toEqual(['Alice (@alice · github)', 'Carol (@carol · github)']);
    expect(screen.queryByRole('button', { name: /^\+1 entry/ })).toBeNull();
  });

  it("shows a nested EOM reply's +1s on that reply only", () => {
    renderLog(makeMeeting(), [topicDiscussed([plainSpeaker, { ...eomReply, supporters: ['github:bob'] }])]);

    const stack = screen.getByRole('group', { name: '+1s' });
    expect(within(stack).getByRole('img').getAttribute('title')).toBe('Bob (@bob · github)');
    expect(precedes(screen.getByText('Agreed'), stack)).toBe(true);
  });

  it("lists an EOM speaker's +1s in the Markdown export", () => {
    renderLog(makeMeeting(), [
      topicDiscussed([
        { ...eomSpeaker, supporters: ['github:alice', 'github:carol'] },
        { ...eomReply, supporters: ['github:bob'] },
      ]),
    ]);

    fireEvent.click(screen.getByRole('button', { name: 'Export' }));

    const markdown = vi.mocked(downloadFile).mock.calls.at(-1)![0];
    expect(markdown).toMatch(
      /^- \*\*New Topic:\*\* \+1 for Stage 1 \(EOM\) \([^)]+\) — @bob \(\+1: @alice, @carol\)$/m,
    );
    expect(markdown).toMatch(/^ {2}- \*\*Reply:\*\* Agreed \(EOM\) \([^)]+\) — @carol \(\+1: @bob\)$/m);
  });
});
