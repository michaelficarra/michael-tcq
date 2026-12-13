import { describe, it, expect } from 'vitest';
import type { AgendaEntry } from '@tcq/shared';
import { asUserKey, MS_PER_MINUTE } from '@tcq/shared';
import { computeContainment } from './containment.js';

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
    const { containedBy, runTotal } = computeContainment([]);
    expect(containedBy.size).toBe(0);
    expect(runTotal.size).toBe(0);
  });

  it('ignores items that appear before any session', () => {
    const entries: AgendaEntry[] = [item('a', 10), item('b', 15)];
    const { containedBy, runTotal } = computeContainment(entries);
    expect(containedBy.size).toBe(0);
    expect(runTotal.size).toBe(0);
  });

  it('contains items that fit within capacity and reports the run total', () => {
    const entries: AgendaEntry[] = [session('s', 30), item('a', 10), item('b', 15)];
    const { containedBy, overflowBy, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.get('b')).toBe('s');
    expect(overflowBy.size).toBe(0);
    expect(runTotal.get('s')).toBe(min(25));
  });

  it('lists each session run, contained and overflowing items alike, in order', () => {
    const entries: AgendaEntry[] = [
      item('before', 5),
      session('s', 20),
      item('a', 10),
      item('b', 30),
      session('t', 60),
      session('u', 60),
      item('c', 5),
    ];
    const { runItems } = computeContainment(entries);
    const ids = (sessionId: string) => runItems.get(sessionId)?.map((e) => e.id);
    expect(ids('s')).toEqual(['a', 'b']);
    expect(ids('t')).toEqual([]);
    expect(ids('u')).toEqual(['c']);
    expect(runItems.size).toBe(3);
  });

  it('reports a session with no items as runTotal=0', () => {
    const { runTotal } = computeContainment([session('s', 30)]);
    expect(runTotal.get('s')).toBe(0);
  });

  it('fills exactly to capacity', () => {
    const entries: AgendaEntry[] = [session('s', 30), item('a', 10), item('b', 20)];
    const { containedBy, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.get('b')).toBe('s');
    expect(runTotal.get('s')).toBe(min(30));
  });

  it('excludes items past the capacity line but still counts them in runTotal', () => {
    // Capacity 30, items 15+15+10 — the first two fit exactly (30), the
    // third overflows. runTotal should be 40.
    const entries: AgendaEntry[] = [session('s', 30), item('a', 15), item('b', 15), item('c', 10)];
    const { containedBy, overflowBy, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.get('b')).toBe('s');
    expect(containedBy.has('c')).toBe(false);
    expect(overflowBy.get('c')).toBe('s');
    expect(runTotal.get('s')).toBe(min(40));
  });

  it('treats items with no duration as 0m and keeps them contained', () => {
    const entries: AgendaEntry[] = [session('s', 30), item('a'), item('b', 10)];
    const { containedBy, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.get('b')).toBe('s');
    expect(runTotal.get('s')).toBe(min(10));
  });

  it('stops a session run at the next session header', () => {
    const entries: AgendaEntry[] = [session('s1', 30), item('a', 10), session('s2', 60), item('b', 20)];
    const { containedBy } = computeContainment(entries);
    // 'a' belongs to s1, 'b' belongs to s2 — neither crosses the boundary.
    expect(containedBy.get('a')).toBe('s1');
    expect(containedBy.get('b')).toBe('s2');
  });

  it('closes the contained prefix at the first overflowing item (does not skip ahead to a smaller one)', () => {
    // Capacity 30, first item 40 is already too big alone, next item 5
    // would fit on its own but must NOT be contained — the prefix is
    // broken at the 40.
    const entries: AgendaEntry[] = [session('s', 30), item('a', 40), item('b', 5)];
    const { containedBy, overflowBy, runTotal } = computeContainment(entries);
    expect(containedBy.has('a')).toBe(false);
    expect(containedBy.has('b')).toBe(false);
    expect(overflowBy.get('a')).toBe('s');
    expect(overflowBy.get('b')).toBe('s');
    expect(runTotal.get('s')).toBe(min(45));
  });

  it('closes the prefix mid-run: later items past an overflow are not contained', () => {
    // Capacity 30, items 10 (fits; 10 contained), 40 (overflows → prefix
    // closes), 5 (would fit if squeezed, but must be excluded). runTotal
    // reflects the full run for correct overflow display.
    const entries: AgendaEntry[] = [session('s', 30), item('a', 10), item('b', 40), item('c', 5)];
    const { containedBy, overflowBy, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.has('b')).toBe(false);
    expect(containedBy.has('c')).toBe(false);
    expect(overflowBy.get('b')).toBe('s');
    expect(overflowBy.get('c')).toBe('s');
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
    // Session capacity 20, first item 15 fits (15 contained), next item 10
    // would push to 25 — doesn't fit, so remains uncontained but still
    // contributes to runTotal.
    const entries: AgendaEntry[] = [session('s', 20), item('a', 15), item('b', 10)];
    const { containedBy, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.has('b')).toBe(false);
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
    const { containedBy, overflowBy, runTotal } = computeContainment(entries);
    expect(overflowBy.size).toBe(0);
    expect(containedBy.get('g')).toBe('s');
    expect(runTotal.get('s')).toBe(min(89) + 30_000);
  });

  it('keeps an item contained when it overshoots capacity by less than 30s', () => {
    // 20m 29.999s in a 20m session: the overflow would display as 0m, so
    // the item still counts as fitting.
    const entries: AgendaEntry[] = [session('s', 20), itemMs('a', min(10) + 29_999), item('b', 10)];
    const { containedBy, overflowBy } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.get('b')).toBe('s');
    expect(overflowBy.size).toBe(0);
  });

  it('overflows once an item overshoots capacity by 30s or more', () => {
    // 20m 30s in a 20m session: the overflow displays as 1m, so 'b' starts
    // the overflow tail.
    const entries: AgendaEntry[] = [session('s', 20), itemMs('a', min(10) + 30_000), item('b', 10)];
    const { containedBy, overflowBy, runTotal } = computeContainment(entries);
    expect(containedBy.get('a')).toBe('s');
    expect(containedBy.has('b')).toBe(false);
    expect(overflowBy.get('b')).toBe('s');
    expect(runTotal.get('s')).toBe(min(20) + 30_000);
  });
});
