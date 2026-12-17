import { describe, expect, it } from 'vitest';
import { repeatedTime } from './zoneOffset.js';

const at = (iso: string) => Date.parse(iso);

describe('repeatedTime', () => {
  // On 1 November 2026, Denver's clocks go back from 02:00 MDT (08:00Z) to
  // 01:00 MST, so 01:00–01:59 happens first from 07:00Z and again from 08:00Z.
  it.each([
    ['2026-11-01T06:59:59.999Z', null],
    ['2026-11-01T07:00:00.000Z', 'first'],
    ['2026-11-01T07:30:00.000Z', 'first'],
    ['2026-11-01T07:59:59.999Z', 'first'],
    ['2026-11-01T08:00:00.000Z', 'second'],
    ['2026-11-01T08:30:00.000Z', 'second'],
    ['2026-11-01T08:59:59.999Z', 'second'],
    ['2026-11-01T09:00:00.000Z', null],
  ])('tells which time round %s is in Denver', (iso, expected) => {
    expect(repeatedTime(at(iso), 'America/Denver')).toBe(expected);
  });

  it('depends on the zone it is shown in, as 1 instant can be the second time round in one and the first in another', () => {
    // 01:30 EST in New York, and 01:30 CDT in Chicago, an hour behind.
    expect(repeatedTime(at('2026-11-01T06:30:00Z'), 'America/New_York')).toBe('second');
    expect(repeatedTime(at('2026-11-01T06:30:00Z'), 'America/Chicago')).toBe('first');
  });

  it('marks nothing when the clocks go forward, around the hour they skip', () => {
    // On 8 March 2026, Denver's clocks go forward from 02:00 MST (09:00Z) to 03:00 MDT.
    for (const iso of ['2026-03-08T08:30:00Z', '2026-03-08T09:00:00Z', '2026-03-08T09:30:00Z']) {
      expect(repeatedTime(at(iso), 'America/Denver')).toBeNull();
    }
  });

  it('finds the times repeated by a change of half an hour', () => {
    // On 5 April 2026, Lord Howe Island's clocks go back from 02:00 (+11:00,
    // 15:00Z) to 01:30 (+10:30).
    const lordHowe = (iso: string) => repeatedTime(at(iso), 'Australia/Lord_Howe');
    expect(lordHowe('2026-04-04T14:29:59.999Z')).toBeNull();
    expect(lordHowe('2026-04-04T14:45:00Z')).toBe('first');
    expect(lordHowe('2026-04-04T15:15:00Z')).toBe('second');
    expect(lordHowe('2026-04-04T15:30:00Z')).toBeNull();
  });

  it('finds the times repeated in the southern hemisphere, where the clocks go back in April', () => {
    // On 5 April 2026, Sydney's clocks go back from 03:00 AEDT (16:00Z) to 02:00 AEST.
    expect(repeatedTime(at('2026-04-04T15:30:00Z'), 'Australia/Sydney')).toBe('first');
    expect(repeatedTime(at('2026-04-04T16:30:00Z'), 'Australia/Sydney')).toBe('second');
  });

  it('marks nothing in a zone whose clocks never change', () => {
    expect(repeatedTime(at('2026-11-01T07:30:00Z'), 'Asia/Tokyo')).toBeNull();
    expect(repeatedTime(at('2026-11-01T07:30:00Z'), 'UTC')).toBeNull();
  });
});
