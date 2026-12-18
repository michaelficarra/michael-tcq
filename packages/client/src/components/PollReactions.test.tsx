import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { asUserKey, userKey, type ActivePoll, type MeetingState, type User, type PollOption } from '@tcq/shared';
import { Countdown } from '../hooks/useCountdown.js';
import { PollReactions } from './PollReactions.js';
import { TOOLTIP_DELAY_MS } from './ui/Tooltip.js';
import { POLL_JUST_OPENED } from '../lib/poll.js';
import { formatLocalDateTime } from '../lib/timeFormat.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { makeMeeting as buildMeeting } from '../test/makeMeeting.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { matchPhone } from '../test/matchPhone.js';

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

function renderPoll(
  meeting: MeetingState,
  user: User | null = alice,
  socket: TypedSocket | null = null,
  onHide: () => void = () => {},
) {
  return render(
    <TestMeetingProvider meeting={meeting} user={user}>
      <SocketContext value={socket}>
        <PollReactions onHide={onHide} onOpenLog={() => {}} countdown={new Countdown(8000)} />
      </SocketContext>
    </TestMeetingProvider>,
  );
}

/** `poll` once it has closed, as Alice sees it. */
function renderClosedPoll(poll: ActivePoll, overrides?: Partial<MeetingState>) {
  return render(
    <TestMeetingProvider meeting={makeMeeting(overrides)} user={alice} closedPoll={poll}>
      <PollReactions onHide={() => {}} onOpenLog={() => {}} countdown={new Countdown(8000)} />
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

    // The name, for screen readers, and the number on the button, for everyone else.
    expect(screen.getByLabelText(/strong positive: 2/i)).toHaveTextContent(/2$/);
    expect(screen.getByLabelText(/^positive: 1/i)).toHaveTextContent(/1$/);
    expect(screen.getByLabelText(/following: 0/i)).toHaveTextContent(/0$/);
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

    const reactions = screen.getByRole('group', { name: 'Poll reactions' });
    for (const button of within(reactions).getAllByRole('button')) {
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
    expect(screen.getByText('2 voted')).toBeInTheDocument();
  });

  it.each([
    [true, 'choose any that apply'],
    [false, 'choose 1'],
  ])('says how many options you can choose (several: %s)', (multiSelect, words) => {
    renderPoll(makeMeeting({ poll: makePoll({ multiSelect }) }));
    expect(screen.getByText(words)).toBeVisible();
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

  it('says which state a click asks for, so that 2 clicks before an answer don’t cancel out', () => {
    const emit = vi.fn();
    const mockSocket = { emit } as unknown as TypedSocket;
    const poll = makePoll();
    const { unmount } = renderPoll(makeMeeting({ poll }), alice, mockSocket);

    fireEvent.click(screen.getByLabelText(/confused/i));
    fireEvent.click(screen.getByLabelText(/confused/i));
    const vote = ['poll:react', { optionId: 'opt-4', reacted: true }];
    expect(emit.mock.calls).toEqual([vote, vote]);
    unmount();
    emit.mockClear();

    const voted = { ...poll, reactions: [{ optionId: 'opt-4', userId: userKey(alice) }] };
    renderPoll(makeMeeting({ poll: voted }), alice, mockSocket);
    fireEvent.click(screen.getByLabelText(/confused/i));
    expect(emit.mock.calls).toEqual([['poll:react', { optionId: 'opt-4', reacted: false }]]);
  });

  it('lists who chose each option in its tooltip, 1 per line, with their organisations and premium marks', () => {
    vi.useFakeTimers();
    const meeting = makeMeeting({
      users: { 'github:alice': { ...alice, isPremium: true }, 'github:bob': bob },
      poll: makePoll({
        reactions: [
          { optionId: 'opt-1', userId: 'github:bob' },
          { optionId: 'opt-1', userId: 'github:alice' },
        ],
      }),
    });
    renderPoll(meeting);
    const option = screen.getByLabelText(/strong positive: 2/i);

    // The viewer first, as in a stack of avatars. Screen readers hear the
    // names as a sentence, which lines run together would not make.
    expect(option).toHaveAccessibleDescription('Alice (ACME), Bob');
    // Nobody chose this one, so there is nothing to say.
    expect(screen.getByLabelText(/following: 0/i)).toHaveAccessibleDescription('');

    fireEvent.pointerMove(option, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(TOOLTIP_DELAY_MS));
    const lines = within(screen.getByRole('tooltip')).getAllByRole('listitem');
    expect(lines.map((line) => line.textContent)).toEqual(['Alice (ACME)', 'Bob']);
    expect(within(lines[0]).getByRole('img', { name: 'Premium' })).toBeInTheDocument();
  });

  it('names someone whose account gives no name by their username, and says when a voter is unknown', () => {
    const meeting = makeMeeting({
      users: { 'github:bob': { ...bob, name: '' } },
      poll: makePoll({
        reactions: [
          { optionId: 'opt-1', userId: 'github:bob' },
          { optionId: 'opt-1', userId: 'github:12345' },
        ],
      }),
    });
    renderPoll(meeting);
    expect(screen.getByLabelText(/strong positive: 2/i)).toHaveAccessibleDescription('bob, unknown');
  });

  it('says why an option can’t be chosen, in place of who chose it, while votes are held', () => {
    const reactions = [{ optionId: 'opt-1', userId: userKey(alice) }];
    render(
      <TestMeetingProvider
        meeting={makeMeeting({ users: { 'github:alice': alice }, poll: makePoll({ reactions }) })}
        user={alice}
      >
        <PollReactions onHide={() => {}} onOpenLog={() => {}} countdown={new Countdown(8000)} votesHeld />
      </TestMeetingProvider>,
    );
    expect(screen.getByLabelText(/strong positive: 1/i)).toHaveAccessibleDescription(POLL_JUST_OPENED);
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
    const meeting = makeMeeting({
      poll: makePoll({ topic: '**Break** until 2026-12-08T10:00[America/New_York]?' }),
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
    expect(screen.getByRole('button', { name: `Back at ${local}: 0` })).toBeInTheDocument();
  });

  it('is headed "Poll" when no topic is set', () => {
    renderPoll(makeMeeting({ poll: makePoll() }));
    expect(screen.getByRole('heading', { name: 'Poll' })).toBeInTheDocument();
  });

  it('puts Hide first, before any option, and calls onHide when it is clicked', () => {
    const onHide = vi.fn();
    renderPoll(makeMeeting({ poll: makePoll({ topic: 'Ship it?' }) }), alice, null, onHide);

    // The first Tab from the heading, where the dialog opens, reaches Hide.
    const hide = screen.getByRole('button', { name: 'Hide' });
    expect(screen.getAllByRole('button')[0]).toBe(hide);
    fireEvent.click(hide);
    expect(onHide).toHaveBeenCalledTimes(1);
  });

  it('puts the chair’s Copy results and Close poll last, after every option', () => {
    renderPoll(makeMeeting({ poll: makePoll(), chairIds: [userKey(alice)] }));
    const names = screen.getAllByRole('button').map((button) => button.textContent);
    expect(names.at(0)).toBe('Hide');
    expect(names.slice(-2)).toEqual(['Copy results', 'Close poll']);
  });

  describe('once it has closed', () => {
    const votes = [
      { optionId: 'opt-1', userId: userKey(bob) },
      { optionId: 'opt-2', userId: userKey(alice) },
      { optionId: 'opt-2', userId: asUserKey('github:carol') },
    ];
    const users = { 'github:alice': alice, 'github:bob': bob };

    it('gives the final counts, marking the viewer’s own choice, with nothing left to press', () => {
      renderClosedPoll(makePoll({ topic: 'Ship it?', reactions: votes }), { users });

      expect(screen.getByRole('heading', { name: 'Ship it?' })).toBeInTheDocument();
      expect(screen.getByText('Closed')).toBeInTheDocument();
      const options = within(screen.getByRole('list', { name: 'Poll results' })).getAllByRole('listitem');
      expect(options.map((option) => /\d+ votes?$/.exec(option.textContent!)?.[0])).toEqual([
        '1 vote',
        '2 votes',
        '0 votes',
        '0 votes',
      ]);
      expect(options.filter((option) => /your choice/.test(option.textContent!))).toEqual([options[1]]);
      // Who chose each is still there on hover.
      expect(options[0]).toHaveAccessibleDescription('Bob');

      const pressable = [...screen.getAllByRole('button'), ...screen.getAllByRole('link')];
      expect(pressable.map((control) => control.getAttribute('aria-label') ?? control.textContent)).toEqual([
        'Close',
        'Log →',
      ]);
    });

    it('says how long it was open, which no longer counts up', () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 4, 1, 9, 0, 0));
      const startTime = new Date(Date.now() - 134_000).toISOString();
      renderClosedPoll(makePoll({ startTime, reactions: votes }), { users });
      expect(screen.getByText('open for 2:14 · 3 voted')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(3000));
      expect(screen.getByText('open for 2:14 · 3 voted')).toBeInTheDocument();
    });

    it('no longer asks anyone to choose', () => {
      renderClosedPoll(makePoll({ reactions: votes }), { users });
      expect(screen.queryByText(/choose/)).not.toBeInTheDocument();
    });

    it('leaves a chair Copy results, in place of Close poll', () => {
      renderClosedPoll(makePoll({ reactions: votes }), { users, chairIds: [userKey(alice)] });
      expect(screen.getByRole('button', { name: 'Copy results' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Close poll' })).not.toBeInTheDocument();
    });
  });

  it('calls onHide when the header is swiped down on a phone', () => {
    const restore = matchPhone(true);
    const onHide = vi.fn();
    try {
      renderPoll(makeMeeting({ poll: makePoll({ topic: 'Ship it?' }) }), alice, null, onHide);
      const header = screen.getByRole('heading', { name: 'Ship it?' });
      fireEvent.pointerDown(header, { pointerId: 1, clientY: 100 });
      fireEvent.pointerMove(header, { pointerId: 1, clientY: 200 });
      fireEvent.pointerUp(header, { pointerId: 1, clientY: 200 });
      expect(onHide).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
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
