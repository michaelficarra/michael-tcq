import { describe, it, expect } from 'vitest';
import { MAX_KEPT_CHARACTERS, parsedMarkdown } from './parsedMarkdown.js';

describe('parsedMarkdown', () => {
  it('parses each text once, however often it is shown', () => {
    const name = '**Temporal** for Stage 4';
    const first = parsedMarkdown(name);
    expect(first.source).toBe(name);
    expect(parsedMarkdown('Something else')).not.toBe(first);
    expect(parsedMarkdown(name)).toBe(first);
  });

  it('keeps the parse of a text in a block field apart from that of the same text in an inline one', () => {
    const inline = parsedMarkdown('# Welcome');
    const block = parsedMarkdown('# Welcome', true);
    expect(inline.tree.children).toMatchObject([{ type: 'paragraph' }]);
    expect(block.tree.children).toMatchObject([{ type: 'heading' }]);
    expect(parsedMarkdown('# Welcome')).toBe(inline);
    expect(parsedMarkdown('# Welcome', true)).toBe(block);
  });

  it('keeps only so much, forgetting what was shown the longest ago', () => {
    const [old, inUse] = [parsedMarkdown('An old topic'), parsedMarkdown('A topic still in use')];
    // Nearly as much as is kept.
    parsedMarkdown('a'.repeat(MAX_KEPT_CHARACTERS - 100));
    expect(parsedMarkdown('A topic still in use')).toBe(inUse);

    parsedMarkdown('b'.repeat(80));
    expect(parsedMarkdown('A topic still in use')).toBe(inUse);
    expect(parsedMarkdown('An old topic')).not.toBe(old);
  });
});
