import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CountUpTimer, formatElapsed } from './CountUpTimer.js';

describe('formatElapsed', () => {
  it('formats zero as 0:00', () => {
    expect(formatElapsed(0)).toBe('0:00');
  });

  it('formats seconds only', () => {
    expect(formatElapsed(45_000)).toBe('0:45');
  });

  it('formats minutes and seconds', () => {
    expect(formatElapsed(5 * 60_000 + 3_000)).toBe('5:03');
  });

  it('formats exactly one hour', () => {
    expect(formatElapsed(3600_000)).toBe('1:00:00');
  });

  it('formats hours, minutes, and seconds', () => {
    expect(formatElapsed(90 * 60_000 + 5_000)).toBe('1:30:05');
  });

  it('pads minutes with leading zero when hours present', () => {
    expect(formatElapsed(3600_000 + 5 * 60_000)).toBe('1:05:00');
  });

  it('treats negative values as 0:00', () => {
    expect(formatElapsed(-5000)).toBe('0:00');
  });
});

describe('CountUpTimer', () => {
  // The shared clock reports whole seconds, so pin "now" to one; otherwise
  // the sub-second part of the real time would shave a second off the
  // elapsed times below.
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    vi.setSystemTime(new Date(2026, 4, 1, 9, 0, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders elapsed time from a recent timestamp', () => {
    const since = new Date(Date.now() - 65_000).toISOString(); // 1 min 5 sec ago
    render(<CountUpTimer since={since} />);
    expect(screen.getByText('1:05')).toBeInTheDocument();
  });

  it('renders elapsed time over an hour', () => {
    const since = new Date(Date.now() - (90 * 60_000 + 30_000)).toISOString();
    render(<CountUpTimer since={since} />);
    expect(screen.getByText('1:30:30')).toBeInTheDocument();
  });

  it('includes a title with the start time', () => {
    const since = new Date().toISOString();
    render(<CountUpTimer since={since} />);
    const el = screen.getByTitle(/^Since /);
    expect(el).toBeInTheDocument();
  });

  it('takes its styling from className in place of the default', () => {
    render(<CountUpTimer since={new Date().toISOString()} className="text-4xl" />);
    const el = screen.getByText('0:00');
    expect(el.className).toContain('text-4xl');
    expect(el.className).not.toContain('text-xs');
    // Digits keep a fixed width however the timer is styled, so it doesn't jitter as it ticks.
    expect(el.className).toContain('tabular-nums');
  });
});
