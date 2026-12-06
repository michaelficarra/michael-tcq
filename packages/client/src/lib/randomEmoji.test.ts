import { afterEach, describe, it, expect, vi } from 'vitest';
import emojiData from 'emoji-picker-element-data/en/emojibase/data.json';
import { RANDOM_EMOJI_EXCLUSIONS, RANDOM_EMOJI_POOL, randomEmoji } from './randomEmoji.js';

describe('RANDOM_EMOJI_POOL', () => {
  const pool = new Set(RANDOM_EMOJI_POOL);

  it('includes emoji from every group but components and flags', () => {
    // One emoji per Emojibase group, in group order, each without a skin tone.
    for (const emoji of ['😀', '🦷', '🐢', '🍕', '🏠', '⚽', '📝', '♻️']) {
      expect(pool, emoji).toContain(emoji);
    }
  });

  it('leaves out flags', () => {
    expect(pool).not.toContain('🏁');
    expect(pool).not.toContain('🇨🇦');
  });

  it('leaves out components', () => {
    expect(pool).not.toContain('🏻');
    expect(pool).not.toContain('🦰');
  });

  it('leaves out emoji that take a skin tone', () => {
    expect(pool).not.toContain('👍');
    expect(pool).not.toContain('🧑‍🦰');
  });

  it('leaves out families', () => {
    expect(pool).not.toContain('👪');
    expect(pool).not.toContain('👨‍👩‍👦');
  });

  it('includes emoji from the latest Emoji version', () => {
    const latest = Math.max(...emojiData.map((entry) => entry.version));
    const latestEmoji = emojiData.filter((entry) => entry.version === latest).map((entry) => entry.emoji);
    expect(RANDOM_EMOJI_POOL.some((emoji) => latestEmoji.includes(emoji))).toBe(true);
  });

  it('leaves out emoji that could offend or read as a statement about a group', () => {
    // One from each category of RANDOM_EMOJI_EXCLUSIONS, in the same order.
    for (const emoji of ['✝️', '⚧️', '🗽', '🍆', '💩', '💣', '🍺']) {
      expect(pool, emoji).not.toContain(emoji);
    }
  });
});

describe('RANDOM_EMOJI_EXCLUSIONS', () => {
  // An entry that differs from the dataset's spelling, such as by a missing
  // variation selector, would silently exclude nothing.
  it('spells every emoji as the dataset does', () => {
    const dataset = new Set(emojiData.map((entry) => entry.emoji));
    expect([...RANDOM_EMOJI_EXCLUSIONS].filter((emoji) => !dataset.has(emoji))).toEqual([]);
  });
});

describe('randomEmoji', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('skips emoji that are already in use', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect(randomEmoji(new Set())).toBe(RANDOM_EMOJI_POOL[0]);
    expect(randomEmoji(new Set([RANDOM_EMOJI_POOL[0]]))).toBe(RANDOM_EMOJI_POOL[1]);
  });

  it('repeats an emoji once every emoji in the pool is in use', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    expect(randomEmoji(new Set(RANDOM_EMOJI_POOL))).toBe(RANDOM_EMOJI_POOL[0]);
  });
});
