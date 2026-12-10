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
    itemEnd: p.itemEnd,
  }));
}

describe('capacityBarPieces', () => {
  it('draws a run that fits against the session capacity, one piece per item', () => {
    const pieces = capacityBarPieces([item('a', 5), item('b', 15), item('c', 30)], 90, 3);
    expect(summarise(pieces)).toEqual([
      { id: 'a', start: 0, width: 5.56, overflow: false, itemEnd: true },
      { id: 'b', start: 5.56, width: 16.67, overflow: false, itemEnd: true },
      { id: 'c', start: 22.22, width: 33.33, overflow: false, itemEnd: true },
    ]);
  });

  it('fills what the fitting items leave of the capacity with the start of the first item that overflows', () => {
    // 45 + 60 + 45 + 45 minutes in a 120-minute session: the first two fit,
    // and the third, from 105 to 150, overflows. Its first 15 minutes end
    // the bar, and the fourth item isn't drawn.
    const pieces = capacityBarPieces([item('a', 45), item('b', 60), item('c', 45), item('d', 45)], 120, 2);
    expect(summarise(pieces)).toEqual([
      { id: 'a', start: 0, width: 37.5, overflow: false, itemEnd: true },
      { id: 'b', start: 37.5, width: 50, overflow: false, itemEnd: true },
      { id: 'c', start: 87.5, width: 12.5, overflow: true, itemEnd: false },
    ]);
  });

  it('draws no overflow when the fitting items fill the capacity exactly', () => {
    const pieces = capacityBarPieces([item('a', 15), item('b', 15), item('c', 10)], 30, 2);
    expect(summarise(pieces)).toEqual([
      { id: 'a', start: 0, width: 50, overflow: false, itemEnd: true },
      { id: 'b', start: 50, width: 50, overflow: false, itemEnd: true },
    ]);
  });

  it('fills the whole bar with the overflow when the first item alone exceeds the capacity', () => {
    const pieces = capacityBarPieces([item('a', 40), item('b', 5)], 30, 0);
    expect(summarise(pieces)).toEqual([{ id: 'a', start: 0, width: 100, overflow: true, itemEnd: false }]);
  });

  it('draws nothing for items without a duration', () => {
    const pieces = capacityBarPieces([item('a'), item('b', 30), itemMs('c', 0)], 60, 3);
    expect(summarise(pieces)).toEqual([{ id: 'b', start: 0, width: 50, overflow: false, itemEnd: true }]);
  });

  it('clips a fitting item that is over by less than the display rounding, leaving no room for overflow', () => {
    // 30m 20s still displays as fitting a 30-minute capacity, so the next
    // item is the first to overflow, and it starts past the end of the bar.
    const pieces = capacityBarPieces([itemMs('a', 30 * MS_PER_MINUTE + 20_000), item('b', 10)], 30, 1);
    expect(summarise(pieces)).toEqual([{ id: 'a', start: 0, width: 100, overflow: false, itemEnd: false }]);
  });

  it('draws nothing for an empty run', () => {
    expect(capacityBarPieces([], 60, 0)).toEqual([]);
  });
});
