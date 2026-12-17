import { describe, expect, it } from 'vitest';
import { isolate } from '@tcq/shared';

describe('isolate', () => {
  it.each([
    ['Arabic', 'جلسة'],
    ['Hebrew', 'שלום'],
    ['Thaana', 'ދިވެހި'],
    ['Adlam, which is beyond the 16-bit characters', '𞤀𞤣𞤤𞤢𞤥'],
    ['a right-to-left word among left-to-right ones', 'Stage 2 לשלב'],
    ['an override that turns Latin letters around', '\u202Eabc'],
  ])('puts %s between the characters that isolate it', (_, text) => {
    expect(isolate(text)).toBe(`\u2068${text}\u2069`);
  });

  it.each(['', 'Iterator join', 'Réunion nº 2 (été)', '議題 🎉', '2 + 2'])(
    'leaves “%s”, which has nothing to isolate, as it is',
    (text) => {
      expect(isolate(text)).toBe(text);
    },
  );
});
