/**
 * Relative-time formatting helpers + a shared 15-second clock hook.
 * The <RelativeTime> component that consumes these lives alongside in
 * RelativeTime.tsx — helpers are split out so Fast Refresh keeps working.
 */

import { useSyncExternalStore } from 'react';
import type { DurationStyle } from '@tcq/shared';
import { formatDuration as formatDurationParts } from '@tcq/shared';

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
 * Format a full timestamp for a tooltip, in the viewer's time zone and
 * {@link displayLocale}: e.g. "13 April 2026 at 14:32:07" or "April 13, 2026
 * at 02:32:07 PM".
 */
export function formatFullTimestamp(iso: string): string {
  const date = new Date(iso);
  return date.toLocaleString(displayLocale(), {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/**
 * Format the wall-clock time of an instant as hours and minutes, in the
 * viewer's time zone and {@link displayLocale}: e.g. "14:32" or "02:32 PM".
 */
export function formatClockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(displayLocale(), {
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Format the local calendar day of an instant as a heading, in the viewer's
 * time zone and {@link displayLocale}: e.g. "Thursday 1 January" or
 * "Thursday, January 1". The year appears only when it isn't the year of
 * `nowMs`.
 */
export function formatDayHeading(iso: string, nowMs: number): string {
  const date = new Date(iso);
  return date.toLocaleDateString(displayLocale(), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: date.getFullYear() === new Date(nowMs).getFullYear() ? undefined : 'numeric',
  });
}

/**
 * Format the wall-clock time of a future deadline, with a calendar-day
 * suffix when the deadline isn't on the same local day as `nowMs`:
 *   - same day:     "06:32"
 *   - next day:     "06:32 tomorrow"
 *   - 2+ days out:  "06:32 on Wed, 3 May"
 *
 * Formatted in {@link displayLocale}, so 12h vs 24h follows the viewer's
 * locale. `nowMs` lets the suffix update live as midnight passes.
 */
export function formatDeadline(deadlineIso: string, nowMs: number): string {
  const deadline = new Date(deadlineIso);
  const time = formatClockTime(deadlineIso);
  const dayDiff = localDayDiff(new Date(nowMs), deadline);
  if (dayDiff <= 0) return time;
  if (dayDiff === 1) return `${time} tomorrow`;
  const date = deadline.toLocaleDateString(displayLocale(), {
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
 * 00:00" or "Tue, Dec 8, 08:00 AM". The year appears only when it differs
 * from the current year in the viewer's time zone.
 */
export function formatLocalDateTime(epochMs: number, options: LocalDateTimeOptions): string {
  const { hasSeconds, now = Date.now(), userLocale, timeZone } = options;
  const locale = displayLocale(userLocale);
  // Both years are read in the viewer's time zone, where a date-time late
  // on 31 December UTC may already be in the next year.
  const yearFormatter = localDateTimeFormatter(locale, timeZone, false, true);
  const yearOf = (ms: number) => yearFormatter.formatToParts(ms).find((p) => p.type === 'year')?.value;
  const withYear = yearOf(epochMs) !== yearOf(now);
  return localDateTimeFormatter(locale, timeZone, hasSeconds, withYear).format(epochMs);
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

/** Compute a relative time string like "5 min ago". */
export function relativeTime(iso: string, now: number): string {
  const diff = now - new Date(iso).getTime();
  const seconds = Math.round(diff / 1000);
  if (seconds < 5) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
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

// A single 15-second interval drives every consumer of useNow via
// useSyncExternalStore, instead of each instance creating its own setInterval.
//
// getSnapshot must return a stable reference between ticks — returning a
// fresh Date.now() on every call violates useSyncExternalStore's contract
// and causes React to throw "tearing" errors that unmount the subtree.
// So we cache the current tick here and only advance it when the interval
// fires, in the same step that notifies subscribers.

const listeners = new Set<() => void>();
let currentNow = Date.now();

setInterval(() => {
  currentNow = Date.now();
  for (const listener of listeners) listener();
}, 15_000);

function subscribeNow(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getNow() {
  return currentNow;
}

/** Hook returning the current wall-clock time, refreshed every 15s. */
export function useNow(): number {
  return useSyncExternalStore(subscribeNow, getNow);
}
