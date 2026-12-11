import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useCoarseNow, useNow } from './clock.js';

/** Shows the whole wall-clock second that a consumer of the 1-second clock sees. */
function SecondReadout() {
  return <span data-testid="second">{Math.floor(useNow() / 1000)}</span>;
}

/** The same, for a consumer of the 15-second clock. */
function CoarseReadout() {
  return <span data-testid="second">{Math.floor(useCoarseNow() / 1000)}</span>;
}

describe('the shared clocks', () => {
  // The wall clock behind Date.now(). Each read advances it by `msPerRead`,
  // which models a page where every render takes at least that long (a slow
  // device, or browser extensions doing work on each DOM mutation).
  let clock: number;
  let msPerRead: number;

  beforeEach(() => {
    // Leave Date unfaked so the Date.now() spy below is the only clock.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    clock = new Date(2026, 11, 2, 9, 0, 0, 500).getTime();
    msPerRead = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      const now = clock;
      clock += msPerRead;
      return now;
    });
  });

  afterEach(() => {
    // Unmount while the fake timers are still installed so the clock's
    // pending tick is cleared from the same timer queue it was scheduled on.
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Moves the wall clock forward and fires any tick that has come due. */
  function elapse(ms: number) {
    clock += ms;
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  }

  it('re-renders consumers when the wall-clock second advances', () => {
    const start = Math.floor(clock / 1000);
    render(<SecondReadout />);
    expect(screen.getByTestId('second')).toHaveTextContent(String(start));

    elapse(1000);
    expect(screen.getByTestId('second')).toHaveTextContent(String(start + 1));

    elapse(1000);
    expect(screen.getByTestId('second')).toHaveTextContent(String(start + 2));
  });

  it('settles when every read of the clock lands on a new millisecond', () => {
    // React re-reads the snapshot after each commit and forces another
    // render if it has changed, so a snapshot that changes on every read
    // would re-render until React gave up with "Maximum update depth
    // exceeded".
    msPerRead = 1;
    const start = Math.floor(clock / 1000);
    render(<SecondReadout />);
    expect(screen.getByTestId('second')).toHaveTextContent(String(start));

    elapse(1000);
    expect(screen.getByTestId('second')).toHaveTextContent(String(start + 1));
  });

  it('settles when every read of the clock lands on a new second', () => {
    const start = Math.floor(clock / 1000);
    render(<SecondReadout />);

    // Slow down only after mounting: every read now spans more than a
    // second, so even whole-second readings differ from one read to the next.
    msPerRead = 1500;
    elapse(1000);
    expect(screen.getByTestId('second')).toHaveTextContent(String(start + 1));
  });

  it('shows the current time to a consumer that mounts after the clock has stopped', () => {
    const start = Math.floor(clock / 1000);
    const { unmount } = render(<SecondReadout />);
    // With its only consumer gone, the clock stops ticking.
    unmount();

    elapse(10_000);
    render(<SecondReadout />);
    expect(screen.getByTestId('second')).toHaveTextContent(String(start + 10));
  });

  it('re-renders consumers of the 15-second clock only each quarter of a minute', () => {
    // The wall clock starts at half a second past a minute.
    const start = Math.floor(clock / 1000);
    render(<CoarseReadout />);
    expect(screen.getByTestId('second')).toHaveTextContent(String(start));

    elapse(14_000);
    expect(screen.getByTestId('second')).toHaveTextContent(String(start));

    elapse(1000);
    expect(screen.getByTestId('second')).toHaveTextContent(String(start + 15));
  });
});
