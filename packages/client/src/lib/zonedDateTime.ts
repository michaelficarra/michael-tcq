// Pull in the `Temporal` type declarations without changing the emit target.
// Types only: `Temporal` is used solely where the browser provides it.
/// <reference lib="esnext.temporal" />

/**
 * Recognise ISO 8601 / RFC 9557 date-times that name an exact instant —
 * those with a UTC offset, a bracketed time zone, or both — inside user
 * text, so they can be shown in each viewer's own time zone. Chairs write
 * session times this way (e.g. `2026-12-08T10:00[America/New_York]`) and
 * remote attendees no longer have to convert them by hand.
 *
 * Resolution uses native `Temporal` where the browser has it and a small
 * `Date` + `Intl` fallback elsewhere (notably Safari), rather than a
 * polyfill. Both must agree on every case in the fixture corpus
 * (`src/test/fixtures/zoned-date-times/corpus.json`).
 */

import { plainTextOf } from '@tcq/shared';
import { githubShortlink } from './githubLinks.js';
import { parsedMarkdown } from './parsedMarkdown.js';
import { formatLocalDateTime, type LocalDateTimeOptions } from './timeFormat.js';

/** The numeric fields of a recognised date-time, for the `Date` fallback. */
export interface ZonedDateTimeFields {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
  /** The UTC offset in minutes; 0 for `Z`; null when none was given. */
  offsetMinutes: number | null;
  /** Whether the offset was `Z`, which names an exact instant whatever the zone. */
  utc: boolean;
  /** The bracketed time zone (a name or `±HH:MM`), or null when none was given. */
  timeZone: string | null;
}

/** Resolve a recognised date-time to milliseconds since the epoch, or null if it names no instant. */
export type ZonedDateTimeResolver = (source: string, fields: ZonedDateTimeFields) => number | null;

/** A recognised date-time within some text. */
export interface ZonedDateTimeMatch {
  /** Where the match starts in the searched text, in UTF-16 code units. */
  index: number;
  /** The matched text, exactly as typed. */
  source: string;
  /** The instant it names, in milliseconds since the epoch. */
  epochMs: number;
  /** Whether the source gave seconds, so the local form can keep them. */
  hasSeconds: boolean;
}

// The syntax recognised:
//
//   date-time  = YYYY "-" MM "-" DD ("T" / "t" / " ") HH ":" MM
//                [":" SS [("." / ",") 1*9DIGIT]] zone
//   zone       = offset [annotation] / annotation
//   offset     = "Z" / "z" / ("+" / "-") HH ":" MM
//   annotation = "[" (time-zone-name / ("+" / "-") HH ":" MM) "]"
//
// A date-time without a zone is floating, so it names no instant and is not
// recognised. The lookarounds stop a match from starting or ending inside a
// longer token, and the trailing `[` keeps an unrecognised annotation (such
// as `[u-ca=hebrew]`) from being split off. Every quantifier is bounded, so
// matching is linear-time.
const ZONED_DATE_TIME_RE =
  /(?<![A-Za-z0-9])(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?(?:([Zz])|([+-])(\d{2}):(\d{2}))?(?:\[([A-Za-z][A-Za-z0-9_+/-]{0,63}|[+-]\d{2}:\d{2})\])?(?![A-Za-z0-9[])/g;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

/**
 * Milliseconds since the epoch of a UTC date and time. Unlike `Date.UTC`,
 * this reads years 0–99 as written rather than as 1900–1999.
 */
function utcMs(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, ms = 0): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, ms);
  return date.getTime();
}

function daysInMonth(year: number, month: number): number {
  if (month !== 2) return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
}

/**
 * Parse a `±HH:MM` offset into minutes, or null if out of range.
 */
function parseOffset(sign: string, hours: string, minutes: string): number | null {
  const h = Number(hours);
  const m = Number(minutes);
  if (h > 23 || m > 59) return null;
  return (sign === '-' ? -1 : 1) * (h * 60 + m);
}

/**
 * Resolve with native `Temporal`, which validates the whole source itself.
 * A bracketed zone needs `ZonedDateTime`; an offset alone is an `Instant`.
 */
export const epochMsViaTemporal: ZonedDateTimeResolver = (source, fields) => {
  try {
    return fields.timeZone === null
      ? Temporal.Instant.from(source).epochMilliseconds
      : Temporal.ZonedDateTime.from(source).epochMilliseconds;
  } catch {
    return null;
  }
};

/**
 * Formatters used to read a named zone's wall-clock time at an instant. Only
 * names that `Intl` accepts are cached, so the cache is bounded by the set
 * of IANA time zones however many invalid names users type.
 */
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

function zoneFormatter(timeZone: string): Intl.DateTimeFormat | null {
  const key = timeZone.toLowerCase();
  let formatter = zoneFormatters.get(key);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    } catch {
      return null;
    }
    zoneFormatters.set(key, formatter);
  }
  return formatter;
}

/**
 * The zone's UTC offset at `epochMs`, in milliseconds: its wall-clock time
 * read as if it were UTC, minus the instant.
 */
function zoneOffsetMs(formatter: Intl.DateTimeFormat, epochMs: number): number {
  const parts: Record<string, number> = {};
  for (const { type, value } of formatter.formatToParts(epochMs)) parts[type] = Number(value);
  const wall = utcMs(parts.year, parts.month, parts.day, parts.hour, parts.minute, parts.second);
  // The parts stop at whole seconds, so compare with the instant truncated
  // to one. No zone has had a sub-second offset.
  return wall - (epochMs - (((epochMs % 1000) + 1000) % 1000));
}

/**
 * Resolve with `Date` and `Intl` alone, matching `Temporal`'s defaults: an
 * offset that contradicts its named zone is rejected, and a wall-clock time
 * that a transition skips or repeats resolves as `disambiguation:
 * 'compatible'` does.
 */
export const epochMsViaDate: ZonedDateTimeResolver = (_source, fields) => {
  const { year, month, day, hour, minute, second, millisecond, offsetMinutes, utc, timeZone } = fields;

  // `Date` silently rolls out-of-range fields over (30 February becomes
  // 2 March), so check every field against the calendar first. A leap
  // second (60) is accepted and clamped to 59, as `Temporal` does.
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  if (hour > 23 || minute > 59 || second > 60) return null;
  const wall = utcMs(year, month, day, hour, minute, Math.min(second, 59), millisecond);

  if (timeZone === null) return offsetMinutes === null ? null : wall - offsetMinutes * MINUTE_MS;

  // From here on, `Z` names the instant outright, but the zone must still be
  // valid; any other offset must agree with the zone. A numeric annotation
  // is a fixed offset.
  const fixed = timeZone.match(/^([+-])(\d{2}):(\d{2})$/);
  if (fixed) {
    const zoneOffset = parseOffset(fixed[1], fixed[2], fixed[3]);
    if (zoneOffset === null) return null;
    if (utc) return wall;
    if (offsetMinutes !== null && offsetMinutes !== zoneOffset) return null;
    return wall - zoneOffset * MINUTE_MS;
  }

  const formatter = zoneFormatter(timeZone);
  if (!formatter) return null;
  if (utc) return wall;

  if (offsetMinutes !== null) {
    const epochMs = wall - offsetMinutes * MINUTE_MS;
    return zoneOffsetMs(formatter, epochMs) === offsetMinutes * MINUTE_MS ? epochMs : null;
  }

  // Each candidate assumes the offset in force a day either side of the
  // wall-clock time. A candidate is valid if the zone really has that offset
  // at that instant. If both are valid the time is repeated, and if neither
  // is it was skipped; in both cases `wall - before` is what 'compatible'
  // picks (the earlier instant, or the time shifted later by the gap).
  const before = zoneOffsetMs(formatter, wall - DAY_MS);
  const after = zoneOffsetMs(formatter, wall + DAY_MS);
  const earlier = wall - before;
  const later = wall - after;
  if (zoneOffsetMs(formatter, earlier) !== before && zoneOffsetMs(formatter, later) === after) return later;
  return earlier;
};

/** Resolve with native `Temporal` if the browser has it, otherwise with the fallback. */
const resolveNatively: ZonedDateTimeResolver = (source, fields) =>
  typeof Temporal === 'undefined' ? epochMsViaDate(source, fields) : epochMsViaTemporal(source, fields);

/**
 * Find every recognised date-time in `text` that names a real instant.
 * Candidates that fail validation (an impossible date, an unknown zone, an
 * offset contradicting its zone) are skipped, so they display as typed.
 */
export function findZonedDateTimes(
  text: string,
  resolve: ZonedDateTimeResolver = resolveNatively,
): ZonedDateTimeMatch[] {
  const matches: ZonedDateTimeMatch[] = [];
  for (const m of text.matchAll(ZONED_DATE_TIME_RE)) {
    const [source, year, month, day, hour, minute, second, fraction, z, sign, offsetHours, offsetMins, timeZone] = m;
    // The regex leaves both the offset and the zone optional, but at least
    // one is needed to name an instant.
    if (z === undefined && sign === undefined && timeZone === undefined) continue;
    let offsetMinutes: number | null = z === undefined ? null : 0;
    if (sign !== undefined) {
      offsetMinutes = parseOffset(sign, offsetHours, offsetMins);
      if (offsetMinutes === null) continue;
    }
    const fields: ZonedDateTimeFields = {
      year: Number(year),
      month: Number(month),
      day: Number(day),
      hour: Number(hour),
      minute: Number(minute),
      second: second === undefined ? 0 : Number(second),
      // Digits past milliseconds are truncated, as `epochMilliseconds` does.
      millisecond: fraction === undefined ? 0 : Number(fraction.slice(0, 3).padEnd(3, '0')),
      offsetMinutes,
      utc: z !== undefined,
      timeZone: timeZone ?? null,
    };
    const epochMs = resolve(source, fields);
    if (epochMs === null) continue;
    matches.push({ index: m.index, source, epochMs, hasSeconds: second !== undefined });
  }
  return matches;
}

/**
 * Replace every recognised date-time in plain `text` with its local form,
 * for places that can only hold a string (attributes, notifications).
 */
export function localiseDateTimes(text: string, options: Omit<LocalDateTimeOptions, 'hasSeconds'> = {}): string {
  let result = '';
  let last = 0;
  for (const { index, source, epochMs, hasSeconds } of findZonedDateTimes(text)) {
    result += text.slice(last, index) + formatLocalDateTime(epochMs, { ...options, hasSeconds });
    last = index + source.length;
  }
  return result + text.slice(last);
}

/**
 * The readable text of stored inline markdown, with date-times localised (not
 * in code or links), and GitHub links shortened, as the renderers would, for
 * attributes and notifications that repeat a user-authored field.
 */
export function plainDisplayText(markdown: string): string {
  return plainTextOf(parsedMarkdown(markdown), {
    mapText: (text) => localiseDateTimes(text),
    mapLink: (url, text) => githubShortlink(url, text) ?? text,
  });
}
