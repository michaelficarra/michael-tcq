import { describe, it, expect } from 'vitest';
import type { AgendaItem } from '@tcq/shared';
import { MS_PER_MINUTE } from '@tcq/shared';
import { capacityBarPieces } from './capacityBar.js';

/** An agenda item lasting `minutes`, or with no duration when omitted. */
function item(id: string, minutes?: number): AgendaItem {
  return itemMs(id, minutes === undefined ? undefined : minutes * MS_PER_MINUTE);
}
function itemMs(id: string, durationMs?: number): AgendaItem {
  return { kind: 'item', id, name: id, presenterIds: [], durationMs };
}

/** The pieces in a compact, rounded form for comparison. */
function summarise(pieces: ReturnType<typeof capacityBarPieces>) {
  return pieces.map((p) => ({
    id: p.item.id,
    start: Math.round(p.startPct * 100) / 100,
    width: Math.round(p.widthPct * 100) / 100,
    overflow: p.overflow,
    gapAfter: p.gapAfter,
    // Only the current item's, and only once it's over its estimate.
    ...(p.overrun && { overrun: true, minutes: p.durationMs / MS_PER_MINUTE }),
  }));
}

describe('capacityBarPieces', () => {
  it('draws a run that fits against the session capacity, one piece per item', () => {
    const pieces = capacityBarPieces([item('a', 5), item('b', 15), item('c', 30)], 90, 3);
    expect(summarise(pieces)).toEqual([
      { id: 'a', start: 0, width: 5.56, overflow: false, gapAfter: true },
      { id: 'b', start: 5.56, width: 16.67, overflow: false, gapAfter: true },
      { id: 'c', start: 22.22, width: 33.33, overflow: false, gapAfter: true },
    ]);
  });

  it('fills what the fitting items leave of the capacity with the start of the first item that overflows', () => {
    // 45 + 60 + 45 + 45 minutes in a 120-minute session: the first two fit,
    // and the third, from 105 to 150, overflows. Its first 15 minutes end
    // the bar, and the fourth item isn't drawn.
    const pieces = capacityBarPieces([item('a', 45), item('b', 60), item('c', 45), item('d', 45)], 120, 2);
    expect(summarise(pieces)).toEqual([
      { id: 'a', start: 0, width: 37.5, overflow: false, gapAfter: true },
      { id: 'b', start: 37.5, width: 50, overflow: false, gapAfter: true },
      { id: 'c', start: 87.5, width: 12.5, overflow: true, gapAfter: false },
    ]);
  });

  it('draws no overflow when the fitting items fill the capacity exactly', () => {
    const pieces = capacityBarPieces([item('a', 15), item('b', 15), item('c', 10)], 30, 2);
    expect(summarise(pieces)).toEqual([
      { id: 'a', start: 0, width: 50, overflow: false, gapAfter: true },
      { id: 'b', start: 50, width: 50, overflow: false, gapAfter: true },
    ]);
  });

  it('fills the whole bar with the overflow when the first item alone exceeds the capacity', () => {
    const pieces = capacityBarPieces([item('a', 40), item('b', 5)], 30, 0);
    expect(summarise(pieces)).toEqual([{ id: 'a', start: 0, width: 100, overflow: true, gapAfter: false }]);
  });

  it('draws nothing for items without a duration', () => {
    const pieces = capacityBarPieces([item('a'), item('b', 30), itemMs('c', 0)], 60, 3);
    expect(summarise(pieces)).toEqual([{ id: 'b', start: 0, width: 50, overflow: false, gapAfter: true }]);
  });

  it('clips a fitting item that is over by less than the display rounding, leaving no room for overflow', () => {
    // 30m 20s still displays as fitting a 30-minute capacity, so the next
    // item is the first to overflow, and it starts past the end of the bar.
    const pieces = capacityBarPieces([itemMs('a', 30 * MS_PER_MINUTE + 20_000), item('b', 10)], 30, 1);
    expect(summarise(pieces)).toEqual([{ id: 'a', start: 0, width: 100, overflow: false, gapAfter: false }]);
  });

  it('draws nothing for an empty run', () => {
    expect(capacityBarPieces([], 60, 0)).toEqual([]);
  });

  describe('when the current item has run over its estimate', () => {
    /** Item b's estimate, which is its time in the runs below until it is over it. */
    const current = { id: 'b', estimateMs: 30 * MS_PER_MINUTE };

    it('draws the overrun after the estimate, and shifts the items to come along', () => {
      // 20 minutes past, then 42 against an estimate of 30, then 30 to come.
      const pieces = capacityBarPieces([item('a', 20), item('b', 42), item('c', 30)], 120, 3, current);
      expect(summarise(pieces)).toEqual([
        { id: 'a', start: 0, width: 16.67, overflow: false, gapAfter: true },
        { id: 'b', start: 16.67, width: 25, overflow: false, gapAfter: true },
        { id: 'b', start: 41.67, width: 10, overflow: false, gapAfter: true, overrun: true, minutes: 12 },
        { id: 'c', start: 51.67, width: 25, overflow: false, gapAfter: true },
      ]);
    });

    it('keeps the estimate as it was once the overrun is past the capacity, which cuts it off', () => {
      const pieces = capacityBarPieces([item('a', 20), item('b', 50), item('c', 30)], 60, 1, current);
      expect(summarise(pieces)).toEqual([
        { id: 'a', start: 0, width: 33.33, overflow: false, gapAfter: true },
        { id: 'b', start: 33.33, width: 50, overflow: false, gapAfter: true },
        { id: 'b', start: 83.33, width: 16.67, overflow: false, gapAfter: false, overrun: true, minutes: 20 },
      ]);
    });

    it('leaves the overrun out when the estimate already fills the capacity', () => {
      const pieces = capacityBarPieces([item('a', 20), item('b', 50)], 50, 1, current);
      expect(summarise(pieces)).toEqual([
        { id: 'a', start: 0, width: 40, overflow: false, gapAfter: true },
        { id: 'b', start: 40, width: 60, overflow: false, gapAfter: true },
      ]);
    });

    it('draws the item as the overflow when its estimate never fitted', () => {
      const pieces = capacityBarPieces([item('a', 20), item('b', 50)], 40, 1, current);
      expect(summarise(pieces)).toEqual([
        { id: 'a', start: 0, width: 50, overflow: false, gapAfter: true },
        { id: 'b', start: 50, width: 50, overflow: true, gapAfter: false },
      ]);
    });

    it('draws the item whole while the overrun is too short to count', () => {
      const run = [item('a', 20), itemMs('b', current.estimateMs + 29_000)];
      expect(capacityBarPieces(run, 120, 2, current).map((piece) => piece.item.id)).toEqual(['a', 'b']);
      const counted = [item('a', 20), itemMs('b', current.estimateMs + 30_000)];
      expect(capacityBarPieces(counted, 120, 2, current).map((piece) => piece.item.id)).toEqual(['a', 'b', 'b']);
    });

    it('draws an item without an estimate whole, as it has none to be over', () => {
      const pieces = capacityBarPieces([item('a', 20), item('b', 50)], 100, 2, { id: 'b', estimateMs: undefined });
      expect(summarise(pieces)).toEqual([
        { id: 'a', start: 0, width: 20, overflow: false, gapAfter: true },
        { id: 'b', start: 20, width: 50, overflow: false, gapAfter: true },
      ]);
    });
  });
});
