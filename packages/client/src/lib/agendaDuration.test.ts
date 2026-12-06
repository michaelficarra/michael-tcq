import { describe, it, expect } from 'vitest';
import { exceedsCapacity, MS_PER_MINUTE, roundToMinutes } from '@tcq/shared';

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
