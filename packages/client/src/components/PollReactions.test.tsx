import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ActivePoll, MeetingState, User, PollOption } from '@tcq/shared';
import { PollReactions } from './PollReactions.js';
import { formatLocalDateTime } from '../lib/timeFormat.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { makeMeeting as buildMeeting } from '../test/makeMeeting.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';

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

/** Sample options for testing. */
const sampleOptions: PollOption[] = [
  { id: 'opt-1', emoji: '❤️', label: 'Strong Positive' },
  { id: 'opt-2', emoji: '👍', label: 'Positive' },
  { id: 'opt-3', emoji: '👀', label: 'Following' },
  { id: 'opt-4', emoji: '❓', label: 'Confused' },
];

function makePoll(overrides?: Partial<ActivePoll>): ActivePoll {
  return {
    options: sampleOptions,
    reactions: [],
    startTime: new Date().toISOString(),
    startChairId: 'github:alice',
    multiSelect: true,
    ...overrides,
  };
}

function makeMeeting(overrides?: Partial<MeetingState>): MeetingState {
  return buildMeeting(overrides, { id: 'test' });
}

function renderPoll(meeting: MeetingState, user: User | null = alice, socket: TypedSocket | null = null) {
  return render(
    <TestMeetingProvider meeting={meeting} user={user}>
      <SocketContext value={socket}>
        <PollReactions />
      </SocketContext>
    </TestMeetingProvider>,
  );
}

afterEach(() => {
  vi.useRealTimers();
});

describe('PollReactions', () => {
  it('renders nothing when no poll is active', () => {
    const { container } = renderPoll(makeMeeting());
    expect(container.firstChild).toBeNull();
  });

  it('renders a button for each poll option', () => {
    renderPoll(makeMeeting({ poll: makePoll() }));

    expect(screen.getByLabelText(/strong positive/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^positive/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/following/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/confused/i)).toBeInTheDocument();
  });

  it('shows the count for each option', () => {
    const meeting = makeMeeting({
      poll: makePoll({
        reactions: [
          { optionId: 'opt-1', userId: 'github:alice' },
          { optionId: 'opt-1', userId: 'github:bob' },
          { optionId: 'opt-2', userId: 'github:alice' },
        ],
      }),
    });
    renderPoll(meeting);

    expect(screen.getByLabelText(/strong positive: 2/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^positive: 1/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/following: 0/i)).toBeInTheDocument();
  });

  it('scales the bars so the option with the most votes fills its bar', () => {
    const meeting = makeMeeting({
      poll: makePoll({
        reactions: [
          { optionId: 'opt-1', userId: 'github:alice' },
          { optionId: 'opt-1', userId: 'github:bob' },
          { optionId: 'opt-2', userId: 'github:alice' },
        ],
      }),
    });
    renderPoll(meeting);

    const barWidth = (name: RegExp) =>
      screen.getByRole('button', { name }).querySelector<HTMLElement>('[style]')?.style.width;
    expect(barWidth(/^strong positive:/i)).toBe('100%');
    expect(barWidth(/^positive:/i)).toBe('50%');
    expect(barWidth(/^following:/i)).toBe('0%');
  });

  it('leaves every bar empty while nobody has voted', () => {
    renderPoll(makeMeeting({ poll: makePoll() }));

    for (const button of screen.getAllByRole('button')) {
      expect(button.querySelector<HTMLElement>('[style]')?.style.width).toBe('0%');
    }
  });

  it('counts each voter once, however many options they chose', () => {
    const meeting = makeMeeting({
      poll: makePoll({
        reactions: [
          { optionId: 'opt-1', userId: 'github:alice' },
          { optionId: 'opt-2', userId: 'github:alice' },
          { optionId: 'opt-2', userId: 'github:bob' },
        ],
      }),
    });
    renderPoll(meeting);
    expect(screen.getByText('2 voters')).toBeInTheDocument();
  });

  it('says "1 voter" in the singular', () => {
    const meeting = makeMeeting({
      poll: makePoll({ reactions: [{ optionId: 'opt-3', userId: 'github:bob' }] }),
    });
    renderPoll(meeting);
    expect(screen.getByText('1 voter')).toBeInTheDocument();
  });

  it("highlights the current user's selected reactions", () => {
    const meeting = makeMeeting({
      poll: makePoll({
        reactions: [{ optionId: 'opt-2', userId: 'github:alice' }],
      }),
    });
    renderPoll(meeting, alice);

    const positiveBtn = screen.getByLabelText(/^positive: 1/i);
    expect(positiveBtn).toHaveAttribute('aria-pressed', 'true');

    const followingBtn = screen.getByLabelText(/following: 0/i);
    expect(followingBtn).toHaveAttribute('aria-pressed', 'false');
  });

  it('emits poll:react with optionId when clicked', () => {
    const emit = vi.fn();
    const mockSocket = { emit } as unknown as TypedSocket;

    renderPoll(makeMeeting({ poll: makePoll() }), alice, mockSocket);

    fireEvent.click(screen.getByLabelText(/confused/i));
    expect(emit).toHaveBeenCalledWith('poll:react', { optionId: 'opt-4' });
  });

  it('shows user names in the tooltip', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': alice, 'github:bob': bob },
      poll: makePoll({
        reactions: [
          { optionId: 'opt-1', userId: 'github:alice' },
          { optionId: 'opt-1', userId: 'github:bob' },
        ],
      }),
    });
    renderPoll(meeting);

    const btn = screen.getByLabelText(/strong positive: 2/i);
    expect(btn).toHaveAttribute('title', 'Alice, Bob');
  });

  it('has an accessible group label', () => {
    renderPoll(makeMeeting({ poll: makePoll() }));
    expect(screen.getByRole('group', { name: /poll reactions/i })).toBeInTheDocument();
  });

  it('displays the poll topic when provided', () => {
    const meeting = makeMeeting({
      poll: makePoll({ topic: 'Should we advance this proposal?' }),
    });
    renderPoll(meeting);
    expect(screen.getByText('Should we advance this proposal?')).toBeInTheDocument();
  });

  it('renders the poll topic as markdown, with date-times in local time', () => {
    // The write boundary escapes `[` and `_`, so this is how a topic naming
    // a time zone is stored.
    const meeting = makeMeeting({
      poll: makePoll({ topic: '**Break** until 2026-12-08T10:00\\[America/New\\_York]?' }),
    });
    const { container } = renderPoll(meeting);
    expect(screen.getByText('Break').tagName).toBe('STRONG');
    const time = container.querySelector('time[datetime="2026-12-08T15:00:00.000Z"]');
    expect(time?.textContent).toBe(formatLocalDateTime(Date.UTC(2026, 11, 8, 15), { hasSeconds: false }));
    expect(time?.getAttribute('title')).toBe('2026-12-08T10:00[America/New_York]');
  });

  it('shows date-times in option labels in local time', () => {
    const local = formatLocalDateTime(Date.UTC(2026, 11, 8, 15), { hasSeconds: false });
    const meeting = makeMeeting({
      poll: makePoll({ options: [{ id: 'opt-1', emoji: '🕙', label: 'Back at 2026-12-08T15:00Z' }] }),
    });
    const { container } = renderPoll(meeting);
    expect(container.querySelector('time[datetime="2026-12-08T15:00:00.000Z"]')?.textContent).toBe(local);
    expect(screen.getByRole('button', { name: `Back at ${local}: 0` })).toHaveAttribute('title', `Back at ${local}`);
  });

  it('does not display a topic line when no topic is set', () => {
    const meeting = makeMeeting({ poll: makePoll() });
    renderPoll(meeting);
    // Only the options and group should be rendered, no topic paragraph
    expect(screen.queryByText(/should|topic/i)).not.toBeInTheDocument();
  });

  it('displays a count-up timer based on poll.startTime', () => {
    // The shared clock reports whole seconds, so pin "now" to one.
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 4, 1, 9, 0, 0));
    const meeting = makeMeeting({
      poll: makePoll({ startTime: new Date(Date.now() - 125_000).toISOString() }),
    });
    renderPoll(meeting);
    expect(screen.getByText('2:05')).toBeInTheDocument();
  });
});
