import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ActivePoll, MeetingState } from '@tcq/shared';
import { PollBar, PollPill } from './PollSummary.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { makeMeeting } from '../test/makeMeeting.js';
import { matchPhone } from '../test/matchPhone.js';

/** A poll opened 42 seconds before the pinned "now", with 1 voter. */
function pollMeeting(): MeetingState {
  const poll: ActivePoll = {
    options: [
      { id: 'yes', emoji: '👍', label: 'Yes' },
      { id: 'no', emoji: '👎', label: 'No' },
    ],
    reactions: [{ optionId: 'yes', userId: 'github:bob' }],
    startTime: new Date(Date.now() - 42_000).toISOString(),
    startChairId: 'github:alice',
    multiSelect: true,
  };
  return makeMeeting({ poll });
}

let restorePhone: (() => void) | undefined;

afterEach(() => {
  restorePhone?.();
  restorePhone = undefined;
  vi.useRealTimers();
});

describe('PollPill', () => {
  it('renders nothing while no poll is running', () => {
    const { container } = render(
      <TestMeetingProvider meeting={makeMeeting()}>
        <PollPill onShow={() => {}} />
      </TestMeetingProvider>,
    );
    expect(container.firstChild).toBeNull();
  });
});

describe('PollBar', () => {
  function renderBar(onShow: () => void = () => {}) {
    // The shared clock reports whole seconds, so pin "now" to one.
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 4, 1, 9, 0, 0));
    return render(
      <TestMeetingProvider meeting={pollMeeting()}>
        <PollBar onShow={onShow} />
      </TestMeetingProvider>,
    );
  }

  it('says how long the poll has run and how many have voted, beside Vote', () => {
    const onShow = vi.fn();
    renderBar(onShow);
    const bar = screen.getByRole('region', { name: 'Poll' });
    const vote = within(bar).getByRole('button', { name: 'Vote' });
    expect(vote).toHaveAccessibleDescription('Poll 0:42 · 1 voted');
    fireEvent.click(vote);
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it('opens the poll when swiped up on a phone', () => {
    restorePhone = matchPhone(true);
    const onShow = vi.fn();
    renderBar(onShow);
    const bar = screen.getByRole('region', { name: 'Poll' });
    fireEvent.pointerDown(bar, { pointerId: 1, clientY: 800 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientY: 700 });
    fireEvent.pointerUp(bar, { pointerId: 1, clientY: 700 });
    // Not during the pointerup, which would light-dismiss the poll it opens.
    expect(onShow).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(0));
    expect(onShow).toHaveBeenCalledTimes(1);
  });

  it('renders nothing while no poll is running', () => {
    const { container } = render(
      <TestMeetingProvider meeting={makeMeeting()}>
        <PollBar onShow={() => {}} />
      </TestMeetingProvider>,
    );
    expect(container.firstChild).toBeNull();
  });
});
