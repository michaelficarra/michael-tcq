import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { isEomMarker, sanitiseInlineMarkdown, splitEomMarker, withEomMarker } from '@tcq/shared';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * One corpus case: a queue topic as a participant typed it and, for a
 * marked topic, the topic that should remain once its markers are stripped.
 * Unmarked cases omit `topic`, since they must come back unchanged.
 */
interface CorpusCase {
  note: string;
  input: string;
  topic?: string;
  eom: boolean;
}

/**
 * One queue topic per distinct way of marking a topic EOM, plus near-misses
 * that must not count. Cases are real topics from TC39 meeting logs, with
 * long bodies shortened and names removed but the markers and the spacing
 * around them as written, except those whose notes say "synthetic", which
 * cover forms and edge cases the logs lack.
 */
const corpus: CorpusCase[] = JSON.parse(readFileSync(join(__dirname, 'test/fixtures/eom/corpus.json'), 'utf8'));

describe('splitEomMarker — corpus', () => {
  it.each(corpus)('$note: as typed', ({ input, topic, eom }) => {
    expect(splitEomMarker(input)).toEqual({ topic: eom ? topic : input, eom });
  });

  // The server only ever sees topics after the write-boundary sanitiser has
  // escaped disallowed tags and brackets (`<EOM>` becomes `\<EOM>`), so every
  // case must also hold in that form.
  it.each(corpus)('$note: as stored', ({ input, topic, eom }) => {
    const stored = sanitiseInlineMarkdown(input);
    expect(splitEomMarker(stored)).toEqual({ topic: eom ? sanitiseInlineMarkdown(topic!) : stored, eom });
  });
});

describe('withEomMarker', () => {
  it('appends the standard marker to an EOM topic', () => {
    expect(withEomMarker('+1 for Stage 1', true)).toBe('+1 for Stage 1 (EOM)');
  });

  it('leaves other topics unchanged', () => {
    expect(withEomMarker('+1 for Stage 1', false)).toBe('+1 for Stage 1');
    expect(withEomMarker('+1 for Stage 1', undefined)).toBe('+1 for Stage 1');
  });

  it.each(corpus.filter((c) => c.eom))('$note: round-trips through splitEomMarker', ({ topic }) => {
    expect(splitEomMarker(withEomMarker(topic!, true))).toEqual({ topic, eom: true });
  });
});

describe('isEomMarker', () => {
  it.each(['(EOM)', '(eom)', '(end of message)', '[End of Message]', '</end>', '<EOM />', 'EOM', '/eom'])(
    'accepts %s',
    (text) => {
      expect(isEomMarker(text)).toBe(true);
    },
  );

  // Authors Restore Queue must still find in trailing parentheses, and text with more than a marker.
  it.each(['(bob)', '(google:110169484476)', '(end of the queue)', '(MF)', '+1 (EOM)'])('rejects %s', (text) => {
    expect(isEomMarker(text)).toBe(false);
  });
});
