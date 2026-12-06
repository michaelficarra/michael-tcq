import { describe, it, expect } from 'vitest';
import type { AgendaEntry } from '@tcq/shared';
import { asUserKey, MS_PER_MINUTE } from '@tcq/shared';
import { computeContainment, computePastSessions } from './containment.js';

/** Whole minutes as the milliseconds containment reports. */
function min(minutes: number): number {
  return minutes * MS_PER_MINUTE;
}

/**
 * Concise agenda-entry builders for test fixtures. `item` takes whole minutes
 * (an entered estimate); `itemMs` takes exact milliseconds (a realised
 * duration written back on completion).
 */
function item(id: string, minutes?: number): AgendaEntry {
  return itemMs(id, minutes === undefined ? undefined : min(minutes));
}
function itemMs(id: string, durationMs?: number): AgendaEntry {
  return { kind: 'item', id, name: id, presenterIds: [asUserKey('github:presenter')], durationMs };
}
function session(id: string, capacity: number): AgendaEntry {
  return { kind: 'session', id, name: id, capacity };
}

describe('computeContainment', () => {
  it('returns empty maps for an empty agenda', () => {
    const { containedBy, used, runTotal } = computeContainment([]);
    expect(containedBy.size).toBe(0);
    expect(used.size).toBe(0);
    expect(runTotal.size).toBe(0);
  });

  it('ignores items that appear before any session', () => {
    const entries: AgendaEntry[] = [item('a', 10), item('b', 15)];
    const { containedBy, used, runTotal } = computeContainment(entries);
    expect(containedBy.size).toBe(0);
    expect(used.size).toBe(0);
    expect(runTotal.size).toBe(0);
  });

  it('contains items that fit within capacity and reports the used sum', () => {
    const entries: AgendaEntry[] = [session('s', 30), item('a', 10), item('b', 15)];
    const { containedBy, overflowBy, used, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.get('b')).toBe('s');
    expect(overflowBy.size).toBe(0);
    expect(used.get('s')).toBe(min(25));
    expect(runTotal.get('s')).toBe(min(25));
  });

  it('reports a session with no items as used=0 and runTotal=0', () => {
    const { used, runTotal } = computeContainment([session('s', 30)]);
    expect(used.get('s')).toBe(0);
    expect(runTotal.get('s')).toBe(0);
  });

  it('fills exactly to capacity', () => {
    const entries: AgendaEntry[] = [session('s', 30), item('a', 10), item('b', 20)];
    const { containedBy, used, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.get('b')).toBe('s');
    expect(used.get('s')).toBe(min(30));
    expect(runTotal.get('s')).toBe(min(30));
  });

  it('excludes items past the capacity line but still counts them in runTotal', () => {
    // Capacity 30, items 15+15+10 — the first two fit exactly (30), the
    // third overflows. runTotal should be 40.
    const entries: AgendaEntry[] = [session('s', 30), item('a', 15), item('b', 15), item('c', 10)];
    const { containedBy, overflowBy, overflowAmount, used, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.get('b')).toBe('s');
    expect(containedBy.has('c')).toBe(false);
    expect(overflowBy.get('c')).toBe('s');
    // First overflowing item, contained prefix uses 30/30; the full
    // duration of 'c' is the protruding remainder.
    expect(overflowAmount.get('c')).toBe(min(10));
    expect(used.get('s')).toBe(min(30));
    expect(runTotal.get('s')).toBe(min(40));
  });

  it('treats items with no duration as 0m and keeps them contained', () => {
    const entries: AgendaEntry[] = [session('s', 30), item('a'), item('b', 10)];
    const { containedBy, used, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.get('b')).toBe('s');
    expect(used.get('s')).toBe(min(10));
    expect(runTotal.get('s')).toBe(min(10));
  });

  it('stops a session run at the next session header', () => {
    const entries: AgendaEntry[] = [session('s1', 30), item('a', 10), session('s2', 60), item('b', 20)];
    const { containedBy, used } = computeContainment(entries);
    // 'a' belongs to s1, 'b' belongs to s2 — neither crosses the boundary.
    expect(containedBy.get('a')).toBe('s1');
    expect(containedBy.get('b')).toBe('s2');
    expect(used.get('s1')).toBe(min(10));
    expect(used.get('s2')).toBe(min(20));
  });

  it('closes the contained prefix at the first overflowing item (does not skip ahead to a smaller one)', () => {
    // Capacity 30, first item 40 is already too big alone, next item 5
    // would fit on its own but must NOT be contained — the prefix is
    // broken at the 40.
    const entries: AgendaEntry[] = [session('s', 30), item('a', 40), item('b', 5)];
    const { containedBy, overflowBy, used, runTotal } = computeContainment(entries);
    expect(containedBy.has('a')).toBe(false);
    expect(containedBy.has('b')).toBe(false);
    expect(overflowBy.get('a')).toBe('s');
    expect(overflowBy.get('b')).toBe('s');
    expect(used.get('s')).toBe(0);
    expect(runTotal.get('s')).toBe(min(45));
  });

  it('closes the prefix mid-run: later items past an overflow are not contained', () => {
    // Capacity 30, items 10 (fits → used=10), 40 (overflows → prefix
    // closes), 5 (would fit if squeezed, but must be excluded). runTotal
    // reflects the full run for correct overflow display.
    const entries: AgendaEntry[] = [session('s', 30), item('a', 10), item('b', 40), item('c', 5)];
    const { containedBy, overflowBy, overflowAmount, used, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.has('b')).toBe(false);
    expect(containedBy.has('c')).toBe(false);
    expect(overflowBy.get('b')).toBe('s');
    expect(overflowBy.get('c')).toBe('s');
    // 'b' straddles the line: 10 fit, 40 contributes (10 + 40 − 30) = 20m.
    // 'c' sits entirely past the closed prefix: its whole 5m is overflow.
    // Sum (20 + 5 = 25) matches runTotal − capacity (55 − 30 = 25).
    expect(overflowAmount.get('b')).toBe(min(20));
    expect(overflowAmount.get('c')).toBe(min(5));
    expect(used.get('s')).toBe(min(10));
    expect(runTotal.get('s')).toBe(min(55));
  });

  it('does not record overflow for items outside any session run', () => {
    const entries: AgendaEntry[] = [item('a', 10), session('s', 30), item('b', 5)];
    const { overflowBy } = computeContainment(entries);
    expect(overflowBy.has('a')).toBe(false);
    expect(overflowBy.has('b')).toBe(false);
  });

  it('marks every overflow item across two consecutive overflowing sessions', () => {
    // Each session's overflow tail is scoped to its own run; the second
    // session's run starts fresh after the boundary.
    const entries: AgendaEntry[] = [session('s1', 10), item('a', 15), item('b', 5), session('s2', 5), item('c', 20)];
    const { overflowBy } = computeContainment(entries);
    expect(overflowBy.get('a')).toBe('s1');
    expect(overflowBy.get('b')).toBe('s1');
    expect(overflowBy.get('c')).toBe('s2');
  });

  it('handles an item whose own duration exceeds the remaining capacity', () => {
    // Session capacity 20, first item 15 fits (used=15), next item 10
    // would push to 25 — doesn't fit, so remains uncontained but still
    // contributes to runTotal.
    const entries: AgendaEntry[] = [session('s', 20), item('a', 15), item('b', 10)];
    const { containedBy, used, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.has('b')).toBe(false);
    expect(used.get('s')).toBe(min(15));
    expect(runTotal.get('s')).toBe(min(25));
  });

  it('sums exact realised durations rather than whole minutes (issue #70)', () => {
    // Six completed items that each took 10m 5s (60m 30s in total), then a
    // 29m estimate, in a 90m session. In wall-clock terms the run ends 30s
    // before the session does. Rounding each completed item up to 11m
    // would have reported a 95m run and a 5m overflow.
    const tenMinutesFiveSeconds = min(10) + 5_000;
    const past = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => itemMs(id, tenMinutesFiveSeconds));
    const entries: AgendaEntry[] = [session('s', 90), ...past, item('g', 29)];
    const { containedBy, overflowBy, used, runTotal } = computeContainment(entries);
    expect(overflowBy.size).toBe(0);
    expect(containedBy.get('g')).toBe('s');
    expect(used.get('s')).toBe(min(89) + 30_000);
    expect(runTotal.get('s')).toBe(min(89) + 30_000);
  });

  it('keeps an item contained when it overshoots capacity by less than 30s', () => {
    // 20m 29.999s in a 20m session: the overflow would display as 0m, so
    // the item still counts as fitting.
    const entries: AgendaEntry[] = [session('s', 20), itemMs('a', min(10) + 29_999), item('b', 10)];
    const { containedBy, overflowBy, used } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.get('b')).toBe('s');
    expect(overflowBy.size).toBe(0);
    expect(used.get('s')).toBe(min(20) + 29_999);
  });

  it('overflows once an item overshoots capacity by 30s or more', () => {
    // 20m 30s in a 20m session: the overflow displays as 1m, so 'b' starts
    // the overflow tail and contributes only its protruding 30s.
    const entries: AgendaEntry[] = [session('s', 20), itemMs('a', min(10) + 30_000), item('b', 10)];
    const { containedBy, overflowBy, overflowAmount, used, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.has('b')).toBe(false);
    expect(overflowBy.get('b')).toBe('s');
    expect(overflowAmount.get('b')).toBe(30_000);
    expect(used.get('s')).toBe(min(10) + 30_000);
    expect(runTotal.get('s')).toBe(min(20) + 30_000);
  });
});

describe('computePastSessions', () => {
  // Fixture: two sessions, s1 covering items a,b (indices 1,2) and s2
  // covering items c,d (indices 4,5).
  const twoSessions: AgendaEntry[] = [
    session('s1', 30),
    item('a', 15),
    item('b', 15),
    session('s2', 30),
    item('c', 15),
    item('d', 15),
  ];

  it('returns an empty set for an empty agenda', () => {
    expect(computePastSessions([], -1, false).size).toBe(0);
  });

  it('marks every session past when the meeting has concluded (past-final)', () => {
    // currentIndex is irrelevant once isPastFinal is set.
    const past = computePastSessions(twoSessions, -1, true);
    expect(past).toEqual(new Set(['s1', 's2']));
  });

  it('marks no session past before the meeting starts (no current item)', () => {
    expect(computePastSessions(twoSessions, -1, false).size).toBe(0);
  });

  it('does not mark a session past while the current item sits within its run', () => {
    // Current item is 'b' (index 2), inside s1's run.
    const past = computePastSessions(twoSessions, 2, false);
    expect(past.has('s1')).toBe(false);
    expect(past.has('s2')).toBe(false);
  });

  it('marks a session past once the current item lies beyond its whole run', () => {
    // Current item is 'c' (index 4), in s2's run — so s1 is entirely behind us.
    const past = computePastSessions(twoSessions, 4, false);
    expect(past.has('s1')).toBe(true);
    expect(past.has('s2')).toBe(false);
  });

  it('does not mark an upcoming session past when the current item precedes its run', () => {
    // Current item is 'a' (index 1), before s2's run — s2 is upcoming.
    const past = computePastSessions(twoSessions, 1, false);
    expect(past.has('s1')).toBe(false);
    expect(past.has('s2')).toBe(false);
  });

  it('treats a session as current (not past) when the current item is in its overflow tail', () => {
    // Capacity 20 with items 15 + 15: 'a' is contained, 'b' overflows. The
    // current item is the overflowing 'b' (index 2) — still within s's run,
    // so the session is current and keeps its indicators.
    const entries: AgendaEntry[] = [session('s', 20), item('a', 15), item('b', 15)];
    expect(computePastSessions(entries, 2, false).has('s')).toBe(false);
  });

  it('marks the last session past once the meeting advances to its final overflow item', () => {
    // Both sessions overflow; current item is the very last item (index 5),
    // which is inside s2's run, so only s1 is past.
    const past = computePastSessions(twoSessions, 5, false);
    expect(past.has('s1')).toBe(true);
    expect(past.has('s2')).toBe(false);
  });
});
