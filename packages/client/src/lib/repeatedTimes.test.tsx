// Every way that TCQ shows a time, for a viewer in Denver, where the clocks
// go back from 02:00 to 01:00 on 1 November 2026, so that 07:30Z and 08:30Z
// are both 01:30. The time zone is the process's own, as it is a browser's,
// and is set before anything is imported, as formatters are made with it.

import { afterAll, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ClockTime, TimeAndDay } from '../components/ClockTime.js';
import { CountUpTimer } from '../components/CountUpTimer.js';
import { formatClockTime, formatFullTimestamp, formatLocalDateTime, formatTimeAndDay } from './timeFormat.js';

vi.hoisted(() => {
  vi.stubEnv('TZ', 'America/Denver');
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const FIRST = '2026-11-01T07:30:00.000Z';
const SECOND = '2026-11-01T08:30:00.000Z';
/** 02:30 MST, after the hour that happens twice. */
const ONCE = '2026-11-01T09:30:00.000Z';

/** 01:30 or 02:30, in either clock, followed by `mark`. */
const clock = (hour: 1 | 2, mark = '') => new RegExp(`^0?${hour}:30(\\s?AM)?${mark}$`);
const FIRST_MARK = ' \\(first\\)';
const SECOND_MARK = ' \\(second\\)';

describe("times in the viewer's own time zone", () => {
  it('runs in Denver', () => {
    expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('America/Denver');
  });

  it('marks a clock time with which time round it is', () => {
    expect(formatClockTime(FIRST)).toMatch(clock(1, FIRST_MARK));
    expect(formatClockTime(SECOND)).toMatch(clock(1, SECOND_MARK));
    expect(formatClockTime(ONCE)).toMatch(clock(2));
  });

  it('puts the mark before the day', () => {
    expect(formatTimeAndDay(SECOND, Date.parse('2026-11-01T08:40:00Z'))).toMatch(clock(1, SECOND_MARK));
    expect(formatTimeAndDay(SECOND, Date.parse('2026-11-02T18:00:00Z'))).toMatch(
      /^0?1:30(\s?AM)? \(second\) yesterday$/,
    );
  });

  it('marks a full timestamp', () => {
    expect(formatFullTimestamp(FIRST)).toMatch(/\b0?1:30:00(\s?AM)? \(first\)$/);
    expect(formatFullTimestamp(ONCE)).toMatch(/\b0?2:30:00(\s?AM)?$/);
  });

  it('marks a date and time', () => {
    expect(formatLocalDateTime(Date.parse(SECOND), { hasSeconds: false })).toMatch(/\b0?1:30(\s?AM)? \(second\)$/);
  });

  it('marks a clock time on the page and in its tooltip', () => {
    render(<ClockTime iso={SECOND} />);
    const time = screen.getByText(clock(1, SECOND_MARK));
    expect(time).toHaveAttribute('datetime', SECOND);
    expect(time).toHaveAttribute('title', expect.stringMatching(/ \(second\)$/));
  });

  it('marks a dated clock time and one followed by its day', () => {
    render(
      <>
        <ClockTime iso={FIRST} withDate />
        <TimeAndDay iso={SECOND} />
      </>,
    );
    expect(screen.getByText(/\bNov 1\b.*\b0?1:30(\s?AM)? \(first\)$/)).toHaveAttribute('datetime', FIRST);
    // Today is long after 1 November, so the day follows the mark.
    expect(screen.getByText(/^0?1:30(\s?AM)? \(second\) on \S/)).toHaveAttribute('datetime', SECOND);
  });

  it("marks the start of a timer's count in its tooltip", () => {
    render(<CountUpTimer since={FIRST} />);
    expect(screen.getByTitle(/^Since .* \(first\)$/)).toBeInTheDocument();
  });
});
