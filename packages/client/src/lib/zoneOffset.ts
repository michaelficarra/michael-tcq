/**
 * A time zone's offset from UTC at any instant, read with `Intl` alone. It
 * answers 2 separate questions: which instant a date-time written in user text
 * names, in the `Date` fallback of `zonedDateTime.ts`, and whether the
 * viewer's clocks show an instant's time twice, for `repeatMark` in
 * `timeFormat.ts`.
 */

const DAY_MS = 86_400_000;

/**
 * Milliseconds since the epoch of a UTC date and time. Unlike `Date.UTC`,
 * this reads years 0–99 as written rather than as 1900–1999.
 */
export function utcMs(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, ms = 0): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, ms);
  return date.getTime();
}

/**
 * Formatters used to read a zone's wall-clock time at an instant, keyed by its
 * name in lower case, or by `''` for the viewer's own zone, which, as for the
 * other formatters, is read once per page. Only names that `Intl` accepts are
 * cached, so the cache is bounded by the set of IANA time zones however many
 * invalid names users type.
 */
const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

/** The formatter for `timeZone`, or for the viewer's zone if none is given; null if `Intl` doesn't know it. */
export function zoneFormatter(timeZone?: string): Intl.DateTimeFormat | null {
  const key = timeZone?.toLowerCase() ?? '';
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
export function zoneOffsetMs(formatter: Intl.DateTimeFormat, epochMs: number): number {
  const parts: Record<string, number> = {};
  for (const { type, value } of formatter.formatToParts(epochMs)) parts[type] = Number(value);
  const wall = utcMs(parts.year, parts.month, parts.day, parts.hour, parts.minute, parts.second);
  // The parts stop at whole seconds, so compare with the instant truncated
  // to one. No zone has had a sub-second offset.
  return wall - (epochMs - (((epochMs % 1000) + 1000) % 1000));
}

/**
 * Whether the clocks in `timeZone`, or the viewer's if none is given, show
 * the time of `epochMs` twice, as they do for an hour when they go back, and
 * if so, which time round it is. Only the instant and the zone it is shown in
 * matter, not the zone it was written in: a time written in a zone whose
 * clocks never change can be marked either way, and one that its own zone
 * shows twice may not be marked at all.
 */
export function repeatedTime(epochMs: number, timeZone?: string): 'first' | 'second' | null {
  const formatter = zoneFormatter(timeZone);
  if (!formatter) return null;
  // Nearly every time is in a day either side of which the offset is the
  // same. Only a fall in the offset repeats a time: a rise skips some.
  const before = zoneOffsetMs(formatter, epochMs - DAY_MS);
  const after = zoneOffsetMs(formatter, epochMs + DAY_MS);
  if (after >= before) return null;

  // The time is repeated if the zone also shows it under the other offset,
  // at the instant that is `before - after` later, if this is the first time
  // round, or that much earlier, if it is the second.
  const offset = zoneOffsetMs(formatter, epochMs);
  if (offset === before) return zoneOffsetMs(formatter, epochMs + before - after) === after ? 'first' : null;
  if (offset === after) return zoneOffsetMs(formatter, epochMs - before + after) === before ? 'second' : null;
  return null;
}
