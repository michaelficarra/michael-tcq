/// <reference lib="esnext.temporal" />
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  epochMsViaDate,
  epochMsViaTemporal,
  findZonedDateTimes,
  localiseDateTimes,
  plainDisplayText,
  type ZonedDateTimeResolver,
} from './zonedDateTime.js';
import { formatLocalDateTime } from './timeFormat.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * One corpus case: some user text and every zoned date-time in it that must
 * be recognised, each with the instant it names. Near-misses list no matches.
 */
interface CorpusCase {
  note: string;
  input: string;
  matches: { source: string; instant: string }[];
}

/**
 * One case per accepted form and per edge case of time-zone resolution, plus
 * near-misses that must be left as typed. Both resolvers must agree with
 * every case, so the fallback stays in step with native `Temporal`.
 */
const corpus: CorpusCase[] = JSON.parse(
  readFileSync(join(__dirname, '../test/fixtures/zoned-date-times/corpus.json'), 'utf8'),
);

function recognised(input: string, resolve?: ZonedDateTimeResolver) {
  return findZonedDateTimes(input, resolve).map(({ index, source, epochMs }) => {
    // Every match must report where it was found.
    expect(input.slice(index, index + source.length)).toBe(source);
    return { source, instant: new Date(epochMs).toISOString() };
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('findZonedDateTimes — corpus', () => {
  // Node ships `Temporal` from version 26. Without it the native resolver would
  // go untested.
  it('runs with native Temporal available', () => {
    expect(typeof Temporal).toBe('object');
  });

  it.each(corpus)('$note: via Temporal', ({ input, matches }) => {
    expect(recognised(input, epochMsViaTemporal)).toEqual(matches);
  });

  it.each(corpus)('$note: via the Date fallback', ({ input, matches }) => {
    expect(recognised(input, epochMsViaDate)).toEqual(matches);
  });
});

describe('findZonedDateTimes', () => {
  it('uses the Date fallback when Temporal is unavailable', () => {
    vi.stubGlobal('Temporal', undefined);
    expect(recognised('2026-11-01T01:30[America/New_York]')).toEqual([
      { source: '2026-11-01T01:30[America/New_York]', instant: '2026-11-01T05:30:00.000Z' },
    ]);
  });

  it('reports whether the source gave seconds', () => {
    expect(findZonedDateTimes('2026-12-08T10:00Z 2026-12-08T10:00:00Z').map((m) => m.hasSeconds)).toEqual([
      false,
      true,
    ]);
  });
});

describe('localiseDateTimes', () => {
  const options = { userLocale: 'en-GB', timeZone: 'Asia/Tokyo', now: Date.UTC(2026, 11, 1) };

  it('replaces each recognised date-time with its local form', () => {
    const local = formatLocalDateTime(Date.UTC(2026, 11, 8, 15), { hasSeconds: false, ...options });
    expect(localiseDateTimes('Day 1 2026-12-08T10:00[America/New_York] – lunch', options)).toBe(
      `Day 1 ${local} – lunch`,
    );
  });

  it('leaves text without a recognised date-time unchanged', () => {
    expect(localiseDateTimes('Day 1 10:00–12:00 2026-12-08T10:00', options)).toBe('Day 1 10:00–12:00 2026-12-08T10:00');
  });
});

describe('plainDisplayText', () => {
  it('localises a date-time and strips markdown, however the value was stored', () => {
    // Plain text collapses whitespace, including the narrow no-break space
    // some locales put before AM or PM.
    const local = formatLocalDateTime(Date.UTC(2026, 11, 8, 15), { hasSeconds: false }).replace(/\s+/g, ' ');
    // A session name is stored exactly as typed, so a bracketed time zone
    // keeps its literal `[` and `_`.
    expect(plainDisplayText('**Day 1** 2026-12-08T10:00[America/New_York]')).toBe(`Day 1 ${local}`);
    // Names stored by earlier versions carry `\[` and `\_` escapes, which
    // unescape and localise to the same text.
    expect(plainDisplayText('**Day 1** 2026-12-08T10:00\\[America/New\\_York]')).toBe(`Day 1 ${local}`);
  });

  it('leaves code and link text as typed, as the page does', () => {
    expect(plainDisplayText('`2026-12-08T15:00Z` [2026-12-08T15:00Z](https://example.com)')).toBe(
      '2026-12-08T15:00Z 2026-12-08T15:00Z',
    );
  });

  it('shortens the address of a GitHub issue or PR, as the page does', () => {
    const pr = 'https://github.com/tc39/ecma262/pull/3776';
    expect(plainDisplayText(`Do it (<${pr}>), as in [${pr}](${pr})`)).toBe(
      'Do it (tc39/ecma262#3776), as in tc39/ecma262#3776',
    );
    // Not where it isn't all that the link says, nor in code.
    expect(plainDisplayText(`[the **PR**](${pr}) \`${pr}\` <${pr}/files>`)).toBe(`the PR ${pr} ${pr}/files`);
  });
});
