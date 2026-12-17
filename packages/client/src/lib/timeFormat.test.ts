import { describe, it, expect } from 'vitest';
import {
  displayLocale,
  formatClockTime,
  formatDateRange,
  formatLongDate,
  formatTimeAndDay,
  formatLocalDateTime,
  isSameDay,
  timeZoneName,
} from './timeFormat.js';

// All timestamps below are constructed via `new Date(y, m, d, h, m)` which
// interprets its arguments in the viewer's local time zone — that's the
// same zone formatTimeAndDay operates in, so calendar-day deltas are
// deterministic regardless of where the test runs.

describe('formatTimeAndDay', () => {
  it('returns just HH:MM when the deadline is later the same local day', () => {
    const now = new Date(2026, 4, 1, 9, 0, 0); // 1 May 09:00 local
    const deadline = new Date(2026, 4, 1, 17, 30, 0); // 1 May 17:30 local
    const out = formatTimeAndDay(deadline.toISOString(), now.getTime());
    expect(out).toMatch(/^\d{1,2}:\d{2}(\s?[AP]M)?$/);
    expect(out).not.toMatch(/tomorrow|\bon\b/);
  });

  it('appends "tomorrow" when the deadline is on the next local day', () => {
    const now = new Date(2026, 4, 1, 23, 30, 0); // 1 May 23:30 local
    const deadline = new Date(2026, 4, 2, 0, 30, 0); // 2 May 00:30 local
    const out = formatTimeAndDay(deadline.toISOString(), now.getTime());
    expect(out).toMatch(/^\d{1,2}:\d{2}(\s?[AP]M)?\s+tomorrow$/);
  });

  it('appends an "on <date>" suffix when the deadline is two or more days out', () => {
    const now = new Date(2026, 4, 1, 12, 0, 0); // 1 May 12:00 local
    const deadline = new Date(2026, 4, 4, 9, 0, 0); // 4 May 09:00 local — 3 days out
    const out = formatTimeAndDay(deadline.toISOString(), now.getTime());
    expect(out).toMatch(/^\d{1,2}:\d{2}(\s?[AP]M)?\s+on\s+.+/);
    // Don't pin to a specific weekday/month string: exact wording depends
    // on the runner's locale. Just confirm there's some text after "on ".
    expect(out).not.toMatch(/tomorrow/);
  });

  it('returns just HH:MM for a time earlier the same local day', () => {
    const now = new Date(2026, 4, 1, 18, 0, 0);
    const earlier = new Date(2026, 4, 1, 9, 0, 0);
    expect(formatTimeAndDay(earlier.toISOString(), now.getTime())).toMatch(/^\d{1,2}:\d{2}(\s?[AP]M)?$/);
  });

  it('appends "yesterday" for a time on the previous local day', () => {
    const now = new Date(2026, 4, 2, 9, 0, 0);
    const earlier = new Date(2026, 4, 1, 17, 2, 0);
    expect(formatTimeAndDay(earlier.toISOString(), now.getTime())).toMatch(/^\d{1,2}:\d{2}(\s?[AP]M)? yesterday$/);
  });

  it('appends the date for a time two or more days ago', () => {
    const now = new Date(2026, 4, 4, 9, 0, 0);
    const earlier = new Date(2026, 4, 1, 17, 2, 0);
    expect(formatTimeAndDay(earlier.toISOString(), now.getTime())).toMatch(/^\d{1,2}:\d{2}(\s?[AP]M)? on .*\b1\b/);
  });
});

describe('isSameDay', () => {
  const local = (...args: [number, number, number, number, number]) => new Date(...args).toISOString();

  it('tells whether 2 instants are on the same local day, in either order', () => {
    const late = local(2026, 4, 1, 23, 59);
    const midnight = local(2026, 4, 2, 0, 0);
    expect(isSameDay(local(2026, 4, 1, 0, 0), late)).toBe(true);
    expect(isSameDay(late, midnight)).toBe(false);
    expect(isSameDay(midnight, late)).toBe(false);
  });

  it('tells apart the same date in different months and years', () => {
    const day = local(2026, 4, 1, 12, 0);
    expect(isSameDay(day, local(2026, 5, 1, 12, 0))).toBe(false);
    expect(isSameDay(day, local(2027, 4, 1, 12, 0))).toBe(false);
  });
});

describe('formatClockTime', () => {
  it('formats the local wall-clock time as hours and minutes only', () => {
    const time = new Date(2026, 4, 1, 17, 5, 42); // 1 May 17:05:42 local
    expect(formatClockTime(time.toISOString())).toBe(
      time.toLocaleTimeString(displayLocale(), { hour: '2-digit', minute: '2-digit' }),
    );
    expect(formatClockTime(time.toISOString())).toMatch(/^\d{1,2}:05(\s?[AP]M)?$/i);
  });
});

describe('formatLongDate', () => {
  // 1 January 2026, a Thursday, at midday local time.
  const day = new Date(2026, 0, 1, 12, 0).toISOString();

  it('names the weekday, day, and month in full', () => {
    const formatted = formatLongDate(day, new Date(2026, 5, 1).getTime());
    expect(formatted).toMatch(/Thursday/);
    expect(formatted).toMatch(/January/);
    expect(formatted).toMatch(/\b1\b/);
  });

  it('adds the year only when it is not the current year', () => {
    expect(formatLongDate(day, new Date(2026, 5, 1).getTime())).not.toMatch(/2026/);
    expect(formatLongDate(day, new Date(2027, 0, 1).getTime())).toMatch(/2026/);
  });

  it('always has the year when not told the current one', () => {
    expect(formatLongDate(day)).toBe(formatLongDate(day, new Date(2027, 0, 1).getTime()));
  });
});

describe('formatDateRange', () => {
  const noon = (year: number, month: number, day: number) => new Date(year, month, day, 12, 0).toISOString();

  it('gives the day once, with its year, for what started and ended on the same one', () => {
    const start = new Date(2027, 0, 28, 10, 2).toISOString();
    const end = new Date(2027, 0, 28, 14, 19).toISOString();
    expect(formatDateRange(start, end)).toBe(formatLongDate(start));
  });

  it('gives the first day and the last, and their year once', () => {
    const range = formatDateRange(noon(2027, 0, 28), noon(2027, 0, 30));
    expect(range).toMatch(/Thursday.*\b28\b.*, to .*Saturday.*\b30\b/);
    expect(range.match(/2027/g)).toHaveLength(1);
    expect(range.indexOf('2027')).toBeGreaterThan(range.indexOf('Saturday'));
  });

  it('gives both years when they differ', () => {
    expect(formatDateRange(noon(2026, 11, 31), noon(2027, 0, 2))).toMatch(/2026.*, to .*2027/);
  });
});

describe('timeZoneName', () => {
  it('names the zone in English, the same all year round', () => {
    expect(timeZoneName('America/Los_Angeles')).toBe('Pacific Time');
    expect(timeZoneName('Europe/Berlin')).toBe('Central European Time');
  });

  it("is the viewer's own zone by default", () => {
    expect(timeZoneName()).toBe(timeZoneName(new Intl.DateTimeFormat().resolvedOptions().timeZone));
  });
});

describe('formatLocalDateTime', () => {
  // 2026-12-08T15:00Z is 00:00 the next day in Tokyo.
  const instant = Date.UTC(2026, 11, 8, 15, 0, 0);
  const pinned = { userLocale: 'en-GB', timeZone: 'Asia/Tokyo', now: Date.UTC(2026, 11, 1) };

  it('formats the date and time in the given locale and time zone, without naming the zone', () => {
    const expected = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Tokyo',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(instant);
    expect(formatLocalDateTime(instant, { hasSeconds: false, ...pinned })).toBe(expected);
    expect(expected).toMatch(/^Wed.*9 Dec.*00:00$/);
  });

  it('uses English names whatever language the viewer prefers', () => {
    expect(formatLocalDateTime(instant, { hasSeconds: false, ...pinned, userLocale: 'fr-FR' })).toMatch(
      /^Wed\b.*\b9 Dec\b.*\b00:00$/,
    );
  });

  it('shows seconds only when the source gave them', () => {
    const withSeconds = Date.UTC(2026, 11, 8, 15, 0, 30);
    expect(formatLocalDateTime(withSeconds, { hasSeconds: false, ...pinned })).not.toMatch(/00:00:30/);
    expect(formatLocalDateTime(withSeconds, { hasSeconds: true, ...pinned })).toMatch(/00:00:30/);
  });

  it('shows the year only when it differs from the current local year', () => {
    expect(formatLocalDateTime(instant, { hasSeconds: false, ...pinned })).not.toMatch(/2026/);
    expect(formatLocalDateTime(instant, { hasSeconds: false, ...pinned, now: Date.UTC(2027, 5, 1) })).toMatch(/2026/);
    // 2026-12-31T15:00Z is already 2027 in Tokyo, so the year is shown
    // even though the instant is in 2026 in UTC.
    expect(formatLocalDateTime(Date.UTC(2026, 11, 31, 15), { hasSeconds: false, ...pinned })).toMatch(/2027/);
  });

  describe('in an hour that happens twice for the viewer', () => {
    // On 1 November 2026, Denver's clocks go back from 02:00 to 01:00, so
    // 07:30Z and 08:30Z are both 01:30 there.
    const first = Date.UTC(2026, 10, 1, 7, 30);
    const second = Date.UTC(2026, 10, 1, 8, 30);
    const inZone = (timeZone: string) => ({
      hasSeconds: false,
      timeZone,
      userLocale: 'en-US',
      now: Date.UTC(2026, 11),
    });

    it('says which time round it is', () => {
      expect(formatLocalDateTime(first, inZone('America/Denver'))).toMatch(/^Sun, Nov 1, 01:30\sAM \(first\)$/);
      expect(formatLocalDateTime(second, inZone('America/Denver'))).toMatch(/^Sun, Nov 1, 01:30\sAM \(second\)$/);
    });

    it('says nothing to a viewer for whom the time happens once', () => {
      expect(formatLocalDateTime(first, inZone('America/New_York'))).toMatch(/^Sun, Nov 1, 02:30\sAM$/);
      expect(formatLocalDateTime(second, inZone('Asia/Tokyo'))).toMatch(/^Sun, Nov 1, 05:30\sPM$/);
    });
  });
});

describe('displayLocale', () => {
  // 2026-12-08T15:00Z, formatted in Tokyo (00:00 on Wednesday 9 December)
  // for a viewer whose browser prefers `userLocale`. The checks are on the
  // shape of the result rather than the locale tag, since which English
  // regional variants exist depends on the engine's locale data.
  const format = (locale: string) =>
    new Intl.DateTimeFormat(locale, {
      timeZone: 'Asia/Tokyo',
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(Date.UTC(2026, 11, 8, 15));
  const sample = (userLocale: string) => format(displayLocale(userLocale));

  it('leaves English locales with their own conventions', () => {
    expect(sample('en-US')).toBe(format('en-US'));
    expect(sample('en-GB')).toBe(format('en-GB'));
    expect(sample('en-US')).toMatch(/\bDec 9\b.*\b12:00\sAM$/);
  });

  it("uses English names with the viewer's order of day and month and their clock", () => {
    expect(sample('fr-FR')).toMatch(/^Wed\b.*\b9 Dec\b.*\b00:00$/);
    expect(sample('ja-JP')).toMatch(/^Wed,? .*00:00$/);
  });

  it('infers the region from a language with none', () => {
    expect(sample('de')).toMatch(/^Wed\b.*\b9 Dec\b.*\b00:00$/);
  });

  it('uses international English for a region with no English variant, keeping the clock', () => {
    // Brazil writes the day first and uses a 24-hour clock; South Korea
    // uses a 12-hour one.
    expect(sample('pt-BR')).toMatch(/^Wed\b.*\b9 Dec\b.*\b00:00$/);
    expect(sample('ko-KR')).toMatch(/^Wed,? .*12:00\s?am$/i);
  });
});
