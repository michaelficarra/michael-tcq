import { describe, it, expect } from 'vitest';
import type { AgendaItem } from '@tcq/shared';
import { MS_PER_MINUTE } from '@tcq/shared';
import { capacityBarLayout } from './capacityBar.js';

/** An agenda item lasting `minutes`, or with no duration when omitted. */
function item(id: string, minutes?: number): AgendaItem {
  return itemMs(id, minutes === undefined ? undefined : minutes * MS_PER_MINUTE);
}
function itemMs(id: string, durationMs?: number): AgendaItem {
  return { kind: 'item', id, name: id, presenterIds: [], durationMs };
}

/** A percentage, rounded for comparison. */
const round = (pct: number) => Math.round(pct * 100) / 100;

/** The layout in a compact, rounded form for comparison. */
function summarise({ pieces, capacityPct }: ReturnType<typeof capacityBarLayout>) {
  return {
    capacity: capacityPct === undefined ? undefined : round(capacityPct),
    pieces: pieces.map((p) => ({
      id: p.item.id,
      start: round(p.startPct),
      width: round(p.widthPct),
      // Minutes that the piece's item, or its overrun, lasts altogether.
      minutes: round(p.durationMs / MS_PER_MINUTE),
      gapAfter: p.gapAfter,
      ...(p.overflow && { overflow: true }),
      ...(p.overrun && { overrun: true }),
    })),
  };
}

describe('capacityBarLayout', () => {
  describe('when the run fits', () => {
    it('draws it against the session capacity, one piece per item', () => {
      expect(summarise(capacityBarLayout([item('a', 5), item('b', 15), item('c', 30)], 90))).toEqual({
        capacity: undefined,
        pieces: [
          { id: 'a', start: 0, width: 5.56, minutes: 5, gapAfter: true },
          { id: 'b', start: 5.56, width: 16.67, minutes: 15, gapAfter: true },
          { id: 'c', start: 22.22, width: 33.33, minutes: 30, gapAfter: true },
        ],
      });
    });

    it('fills the bar to its end when the items fill the capacity exactly', () => {
      expect(summarise(capacityBarLayout([item('a', 15), item('b', 15)], 30))).toEqual({
        capacity: undefined,
        pieces: [
          { id: 'a', start: 0, width: 50, minutes: 15, gapAfter: true },
          { id: 'b', start: 50, width: 50, minutes: 15, gapAfter: false },
        ],
      });
    });

    it('cuts off a run that is over by less than the display rounding', () => {
      // 30m 20s still displays as fitting a 30-minute capacity.
      const run = [item('a', 15), itemMs('b', 15 * MS_PER_MINUTE + 20_000)];
      expect(summarise(capacityBarLayout(run, 30))).toEqual({
        capacity: undefined,
        pieces: [
          { id: 'a', start: 0, width: 50, minutes: 15, gapAfter: true },
          { id: 'b', start: 50, width: 50, minutes: 15.33, gapAfter: false },
        ],
      });
    });

    it('draws nothing for items without a duration', () => {
      expect(summarise(capacityBarLayout([item('a'), item('b', 30), itemMs('c', 0)], 60))).toEqual({
        capacity: undefined,
        pieces: [{ id: 'b', start: 0, width: 50, minutes: 30, gapAfter: true }],
      });
    });

    it('draws nothing for an empty run', () => {
      expect(capacityBarLayout([], 60)).toEqual({ pieces: [] });
    });
  });

  describe('when the run overflows', () => {
    it('covers the whole run, and divides the item that the capacity ends partway through', () => {
      // 45 + 60 + 45 + 50 minutes in a 120-minute session: the third item
      // runs from 105 to 150, so its first 15 minutes are within the capacity.
      const run = [item('a', 45), item('b', 60), item('c', 45), item('d', 50)];
      expect(summarise(capacityBarLayout(run, 120))).toEqual({
        capacity: 60,
        pieces: [
          { id: 'a', start: 0, width: 22.5, minutes: 45, gapAfter: true },
          { id: 'b', start: 22.5, width: 30, minutes: 60, gapAfter: true },
          { id: 'c', start: 52.5, width: 7.5, minutes: 45, gapAfter: false },
          { id: 'c', start: 60, width: 15, minutes: 45, gapAfter: true, overflow: true },
          { id: 'd', start: 75, width: 25, minutes: 50, gapAfter: false, overflow: true },
        ],
      });
    });

    it('draws the excess when the items before it fill the capacity exactly', () => {
      expect(summarise(capacityBarLayout([item('a', 15), item('b', 15), item('c', 10)], 30))).toEqual({
        capacity: 75,
        pieces: [
          { id: 'a', start: 0, width: 37.5, minutes: 15, gapAfter: true },
          { id: 'b', start: 37.5, width: 37.5, minutes: 15, gapAfter: true },
          { id: 'c', start: 75, width: 25, minutes: 10, gapAfter: false, overflow: true },
        ],
      });
    });

    it('divides the first item when it alone exceeds the capacity', () => {
      expect(summarise(capacityBarLayout([item('a', 40), item('b', 10)], 30))).toEqual({
        capacity: 60,
        pieces: [
          { id: 'a', start: 0, width: 60, minutes: 40, gapAfter: false },
          { id: 'a', start: 60, width: 20, minutes: 40, gapAfter: true, overflow: true },
          { id: 'b', start: 80, width: 20, minutes: 10, gapAfter: false, overflow: true },
        ],
      });
    });

    it('counts as overflowing from the half minute that rounds to 1m over', () => {
      const runOf = (ms: number) => [itemMs('a', 30 * MS_PER_MINUTE + ms)];
      expect(capacityBarLayout(runOf(29_000), 30).capacityPct).toBeUndefined();
      expect(capacityBarLayout(runOf(30_000), 30).capacityPct).toBeCloseTo((30 / 30.5) * 100);
    });
  });

  describe('when the current item has run over its estimate', () => {
    /** Item b's estimate, which is its time in the runs below until it is over it. */
    const current = { id: 'b', estimateMs: 30 * MS_PER_MINUTE };

    it('draws the overrun after the estimate, and shifts the items to come along', () => {
      // 20 minutes past, then 42 against an estimate of 30, then 30 to come.
      expect(summarise(capacityBarLayout([item('a', 20), item('b', 42), item('c', 30)], 120, current))).toEqual({
        capacity: undefined,
        pieces: [
          { id: 'a', start: 0, width: 16.67, minutes: 20, gapAfter: true },
          { id: 'b', start: 16.67, width: 25, minutes: 30, gapAfter: true },
          { id: 'b', start: 41.67, width: 10, minutes: 12, gapAfter: true, overrun: true },
          { id: 'c', start: 51.67, width: 25, minutes: 30, gapAfter: true },
        ],
      });
    });

    it('divides an overrun that the capacity ends partway through', () => {
      expect(summarise(capacityBarLayout([item('a', 20), item('b', 50), item('c', 30)], 60, current))).toEqual({
        capacity: 60,
        pieces: [
          { id: 'a', start: 0, width: 20, minutes: 20, gapAfter: true },
          { id: 'b', start: 20, width: 30, minutes: 30, gapAfter: true },
          { id: 'b', start: 50, width: 10, minutes: 20, gapAfter: false, overrun: true },
          { id: 'b', start: 60, width: 10, minutes: 20, gapAfter: true, overflow: true, overrun: true },
          { id: 'c', start: 70, width: 30, minutes: 30, gapAfter: false, overflow: true },
        ],
      });
    });

    it('divides an estimate that the capacity ends partway through, before its overrun', () => {
      expect(summarise(capacityBarLayout([item('a', 20), item('b', 80)], 40, current))).toEqual({
        capacity: 40,
        pieces: [
          { id: 'a', start: 0, width: 20, minutes: 20, gapAfter: true },
          { id: 'b', start: 20, width: 20, minutes: 30, gapAfter: false },
          { id: 'b', start: 40, width: 10, minutes: 30, gapAfter: true, overflow: true },
          { id: 'b', start: 50, width: 50, minutes: 50, gapAfter: false, overflow: true, overrun: true },
        ],
      });
    });

    it('draws the item whole while the overrun is too short to count', () => {
      const ids = (ms: number) =>
        capacityBarLayout([item('a', 20), itemMs('b', current.estimateMs + ms)], 120, current).pieces.map(
          (piece) => piece.item.id,
        );
      expect(ids(29_000)).toEqual(['a', 'b']);
      expect(ids(30_000)).toEqual(['a', 'b', 'b']);
    });

    it('draws an item without an estimate whole, as it has none to be over', () => {
      const run = [item('a', 20), item('b', 50)];
      expect(summarise(capacityBarLayout(run, 100, { id: 'b', estimateMs: undefined }))).toEqual({
        capacity: undefined,
        pieces: [
          { id: 'a', start: 0, width: 20, minutes: 20, gapAfter: true },
          { id: 'b', start: 20, width: 50, minutes: 50, gapAfter: true },
        ],
      });
    });
  });
});
