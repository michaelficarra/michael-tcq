import { describe, it, expect } from 'vitest';
import type { AgendaEntry } from '@tcq/shared';
import { agendaAsOf, exceedsCapacity, MS_PER_MINUTE, roundToMinutes } from '@tcq/shared';

describe('roundToMinutes', () => {
  it('rounds to the nearest whole minute', () => {
    expect(roundToMinutes(0)).toBe(0);
    expect(roundToMinutes(29_999)).toBe(0);
    expect(roundToMinutes(30_000)).toBe(1);
    expect(roundToMinutes(89_999)).toBe(1);
    expect(roundToMinutes(90_000)).toBe(2);
  });

  it('returns whole minutes unchanged', () => {
    expect(roundToMinutes(45 * MS_PER_MINUTE)).toBe(45);
  });
});

describe('exceedsCapacity', () => {
  const capacity = 30;
  const capacityMs = capacity * MS_PER_MINUTE;

  it('does not count a total at or under capacity as overflowing', () => {
    expect(exceedsCapacity(0, capacity)).toBe(false);
    expect(exceedsCapacity(capacityMs, capacity)).toBe(false);
  });

  it('does not count an overshoot that rounds to 0m as overflowing', () => {
    expect(exceedsCapacity(capacityMs + 29_999, capacity)).toBe(false);
  });

  it('counts an overshoot that rounds to at least 1m as overflowing', () => {
    expect(exceedsCapacity(capacityMs + 30_000, capacity)).toBe(true);
    expect(exceedsCapacity(capacityMs + 5 * MS_PER_MINUTE, capacity)).toBe(true);
  });
});

describe('agendaAsOf', () => {
  const start = Date.UTC(2026, 4, 1, 9);
  const after = (minutes: number) => start + minutes * MS_PER_MINUTE;
  const item = (id: string, minutes?: number): AgendaEntry => ({
    kind: 'item',
    id,
    name: id,
    presenterIds: [],
    durationMs: minutes === undefined ? undefined : minutes * MS_PER_MINUTE,
  });
  const agenda: AgendaEntry[] = [
    { kind: 'session', id: 's', name: 's', capacity: 120 },
    item('past', 19),
    item('estimated', 30),
    item('unestimated'),
  ];
  const current = (agendaItemId: string) => ({ agendaItemId, agendaItemStartTime: new Date(start).toISOString() });

  it('leaves the agenda as it is while the current item is within its estimate', () => {
    expect(agendaAsOf(agenda, current('estimated'), after(0))).toBe(agenda);
    expect(agendaAsOf(agenda, current('estimated'), after(30))).toBe(agenda);
  });

  it('gives the current item the exact time it has taken once that is more than its estimate', () => {
    const now = after(52) + 23_000;
    const asOf = agendaAsOf(agenda, current('estimated'), now);
    expect(asOf[2]).toEqual({ ...agenda[2], durationMs: 52 * MS_PER_MINUTE + 23_000 });
    // Every other entry is the same object, and the agenda given is untouched.
    expect(asOf.filter((_, index) => index !== 2)).toEqual([agenda[0], agenda[1], agenda[3]]);
    expect(asOf[1]).toBe(agenda[1]);
    expect(agenda[2]).toEqual(item('estimated', 30));
  });

  it('counts the time taken by an item without an estimate from its start', () => {
    expect(agendaAsOf(agenda, current('unestimated'), after(0))).toBe(agenda);
    expect(agendaAsOf(agenda, current('unestimated'), after(4))[3]).toMatchObject({ durationMs: 4 * MS_PER_MINUTE });
  });

  it('leaves the agenda as it is when the clock is behind the start of the item', () => {
    expect(agendaAsOf(agenda, current('unestimated'), after(-1))).toBe(agenda);
  });

  it('leaves the agenda as it is while no item is current', () => {
    expect(agendaAsOf(agenda, {}, after(60))).toBe(agenda);
  });
});
