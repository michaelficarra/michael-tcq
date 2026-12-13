import { describe, it, expect } from 'vitest';
import { unmoved } from './unmoved.js';

/** The letters of `before` that moved or went on the way to `after`. */
function moved(before: string, after: string): string {
  const kept = unmoved([...before], [...after]);
  return [...before].filter((letter) => !kept.has(letter)).join('');
}

describe('unmoved', () => {
  it('leaves out only the item that moved, in either direction', () => {
    expect(moved('abcdef', 'eabcdf')).toBe('e');
    expect(moved('abcdef', 'acdefb')).toBe('b');
  });

  it('leaves out what has gone, and ignores what is new', () => {
    expect(moved('abcd', 'xacyd')).toBe('b');
    expect(moved('abcd', '')).toBe('abcd');
    expect(moved('', 'abcd')).toBe('');
  });

  it('keeps the most that it can when several items move', () => {
    expect(moved('abcdefgh', 'ghabcdef')).toBe('gh');
    expect(moved('abcdefgh', 'cabhdefg')).toBe('ch');
  });
});
