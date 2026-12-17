/**
 * Helpers that format dates, times, and durations for display. The
 * <RelativeTime> component lives alongside in RelativeTime.tsx — helpers are
 * split out so Fast Refresh keeps working.
 */

import type { DurationStyle } from '@tcq/shared';
import { formatDuration as formatDurationParts } from '@tcq/shared';
import { repeatedTime } from './zoneOffset.js';

/**
 * Display locales already worked out, keyed by the viewer's locale (`''` for
 * the browser's own). Outside tests this holds a single entry.
 */
const displayLocales = new Map<string, string>();

/**
 * The locale to format dates and times in. The interface is in English, so
 * day and month names are too, but the order of day and month and the 12- or
 * 24-hour clock follow the viewer's own locale (the browser's, unless
 * `userLocale` is given). A viewer who prefers French sees "Wed, 9 Dec,
 * 00:00", not "mer. 9 déc., 00:00" or the US "Wed, Dec 9, 12:00 AM".
 *
 * English has variants for many regions (`en-FR`, `en-DE`, …) but not all of
 * them; elsewhere, international English (`en-001`, day before month) stands
 * in. The clock is carried over explicitly, since the stand-in's may differ.
 */
export function displayLocale(userLocale?: string): string {
  const key = userLocale ?? '';
  let locale = displayLocales.get(key);
  if (!locale) {
    const viewer = new Intl.DateTimeFormat(userLocale, { hour: 'numeric' }).resolvedOptions();
    const region = new Intl.Locale(viewer.locale).maximize().region;
    // An engine without English for the region resolves to plain `en`, so
    // check that the region survived.
    const hasRegional =
      region !== undefined &&
      new Intl.Locale(new Intl.DateTimeFormat(`en-${region}`).resolvedOptions().locale).region === region;
    locale = new Intl.Locale(hasRegional ? `en-${region}` : 'en-001', { hourCycle: viewer.hourCycle }).toString();
    displayLocales.set(key, locale);
  }
  return locale;
}

/**
 * What follows a time to say which time round it is, if the viewer's clocks,
 * or those of `timeZone` (for tests), show it twice as they go back: e.g.
 * "01:30 AM (first)" for the earlier of 2 instants that both read 01:30 AM.
 * It is empty for any other time, whatever zone the time was written in.
 *
 * An ordinary space comes before it, as a narrow column, such as a poll
 * option's, then breaks the line before the mark rather than inside the time.
 */
export function repeatMark(epochMs: number, timeZone?: string): string {
  const which = repeatedTime(epochMs, timeZone);
  return which === null ? '' : ` (${which})`;
}

/**
 * Format a full timestamp for a tooltip, in the viewer's time zone and
 * {@link displayLocale}: e.g. "13 April 2026 at 14:32:07" or "April 13, 2026
 * at 02:32:07 PM", with a {@link repeatMark}.
 */
export function formatFullTimestamp(iso: string): string {
  const date = new Date(iso);
  const timestamp = date.toLocaleString(displayLocale(), {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  return timestamp + repeatMark(date.getTime());
}

/**
 * Format the wall-clock time of an instant as hours and minutes, in the
 * viewer's time zone and {@link displayLocale}: e.g. "14:32" or "02:32 PM",
 * with a {@link repeatMark}.
 */
export function formatClockTime(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString(displayLocale(), {
    hour: '2-digit',
    minute: '2-digit',
  });
  return time + repeatMark(date.getTime());
}

/**
 * Format the local calendar day of an instant, in the viewer's time zone and
 * {@link displayLocale}: e.g. "Thursday 1 January" or "Thursday, January 1".
 * The year appears unless it is the year of `nowMs`. Leave that out for a date
 * that will be read later, as on paper.
 */
export function formatLongDate(iso: string, nowMs?: number): string {
  const date = new Date(iso);
  const yearGoesWithoutSaying = nowMs !== undefined && date.getFullYear() === new Date(nowMs).getFullYear();
  return date.toLocaleDateString(displayLocale(), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: yearGoesWithoutSaying ? undefined : 'numeric',
  });
}

/**
 * Format the local calendar days that something started and ended on, in the
 * viewer's time zone and {@link displayLocale}: e.g. "Thursday, January 28, to
 * Saturday, January 30, 2027", or only the one day if they are the same. The
 * last day always has its year, and the first has its own if that differs.
 */
export function formatDateRange(startIso: string, endIso: string): string {
  const lastDay = formatLongDate(endIso);
  if (formatLongDate(startIso) === lastDay) return lastDay;
  return `${formatLongDate(startIso, Date.parse(endIso))}, to ${lastDay}`;
}

/**
 * The English name of the viewer's time zone, or of `timeZone` (for tests), for
 * saying which one a whole document's times are in: e.g. "Pacific Time". It is
 * the same in summer and winter, as the times may be from either.
 */
export function timeZoneName(timeZone?: string): string {
  const parts = new Intl.DateTimeFormat(displayLocale(), { timeZone, timeZoneName: 'longGeneric' }).formatToParts();
  return parts.find((part) => part.type === 'timeZoneName')!.value;
}

/**
 * Format the wall-clock time of an instant, with a calendar-day suffix when
 * it isn't on the same local day as `nowMs`:
 *   - same day:      "06:32"
 *   - next day:      "06:32 tomorrow"
 *   - previous day:  "06:32 yesterday"
 *   - further away:  "06:32 on Wed, 3 May"
 *
 * Formatted in {@link displayLocale}, so 12h vs 24h follows the viewer's
 * locale. `nowMs` lets the suffix update live as midnight passes. A
 * {@link repeatMark} comes before the suffix: "01:30 (second) yesterday".
 */
export function formatTimeAndDay(iso: string, nowMs: number): string {
  const instant = new Date(iso);
  const time = formatClockTime(iso);
  const dayDiff = localDayDiff(new Date(nowMs), instant);
  if (dayDiff === 0) return time;
  if (dayDiff === 1) return `${time} tomorrow`;
  if (dayDiff === -1) return `${time} yesterday`;
  const date = instant.toLocaleDateString(displayLocale(), {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  return `${time} on ${date}`;
}

/** Options for {@link formatLocalDateTime}. */
export interface LocalDateTimeOptions {
  /** Whether to show seconds; set when the source gave them. */
  hasSeconds: boolean;
  /** The current time, for deciding whether the year is needed. Defaults to now. */
  now?: number;
  /** A locale to take regional conventions from instead of the viewer's (for tests). */
  userLocale?: string;
  /** A time zone to format in instead of the viewer's (for tests). */
  timeZone?: string;
}

/**
 * Formatters for {@link formatLocalDateTime}, keyed by their options. Outside
 * tests the locale and zone are always the viewer's, so this holds at most
 * the 4 combinations of seconds and year.
 */
const localDateTimeFormatters = new Map<string, Intl.DateTimeFormat>();

function localDateTimeFormatter(
  locale: string,
  timeZone: string | undefined,
  hasSeconds: boolean,
  withYear: boolean,
): Intl.DateTimeFormat {
  const key = JSON.stringify([locale, timeZone, hasSeconds, withYear]);
  let formatter = localDateTimeFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      timeZone,
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: withYear ? 'numeric' : undefined,
      hour: '2-digit',
      minute: '2-digit',
      second: hasSeconds ? '2-digit' : undefined,
    });
    localDateTimeFormatters.set(key, formatter);
  }
  return formatter;
}

/**
 * Format an instant named in user text (see `zonedDateTime.ts`) as a date and
 * time in the viewer's time zone and {@link displayLocale}: e.g. "Wed 9 Dec,
 * 00:00" or "Tue, Dec 8, 08:00 AM", with a {@link repeatMark}. The year
 * appears only when it differs from the current year in the viewer's time zone.
 */
export function formatLocalDateTime(epochMs: number, options: LocalDateTimeOptions): string {
  const { hasSeconds, now = Date.now(), userLocale, timeZone } = options;
  const locale = displayLocale(userLocale);
  // Both years are read in the viewer's time zone, where a date-time late
  // on 31 December UTC may already be in the next year.
  const yearFormatter = localDateTimeFormatter(locale, timeZone, false, true);
  const yearOf = (ms: number) => yearFormatter.formatToParts(ms).find((p) => p.type === 'year')?.value;
  const withYear = yearOf(epochMs) !== yearOf(now);
  return localDateTimeFormatter(locale, timeZone, hasSeconds, withYear).format(epochMs) + repeatMark(epochMs, timeZone);
}

// Calendar-day delta in the viewer's local timezone. setHours(0,0,0,0)
// operates in local time, so DST transitions don't bias the day count.
function localDayDiff(from: Date, to: Date): number {
  const f = new Date(from);
  f.setHours(0, 0, 0, 0);
  const t = new Date(to);
  t.setHours(0, 0, 0, 0);
  return Math.round((t.getTime() - f.getTime()) / 86_400_000);
}

/** Whether 2 instants are on the same calendar day in the viewer's time zone. */
export function isSameDay(isoA: string, isoB: string): boolean {
  return localDayDiff(new Date(isoA), new Date(isoB)) === 0;
}

/** Compute a relative time string like "5m ago". */
export function relativeTime(iso: string, now: number): string {
  const diff = now - new Date(iso).getTime();
  const seconds = Math.round(diff / 1000);
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

/**
 * Format a duration in ms for reading. Sub-minute durations show seconds;
 * from a minute up, seconds are dropped: "45s", "12m", "1h 5m" in the
 * narrow style the Log tab uses, or "45 sec", "12 min", "1 hr, 5 min" in the
 * short style its export uses. Delegates display to the shared
 * `Intl.DurationFormat` helper.
 */
export function formatDuration(ms: number, style: DurationStyle): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return formatDurationParts({ seconds: totalSeconds }, style);
  const minutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  const parts = hours === 0 ? { minutes } : remainingMinutes === 0 ? { hours } : { hours, minutes: remainingMinutes };
  return formatDurationParts(parts, style);
}
