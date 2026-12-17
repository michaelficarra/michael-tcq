import { describe, it, expect } from 'vitest';
import { loadAgendaJson, parseAgendaDocument } from './parseAgendaImport.js';

describe('parseAgendaDocument', () => {
  it('parses a flat top-level array of sessions and topics', () => {
    const result = parseAgendaDocument([
      { type: 'session', name: 'Morning', capacity: 60 },
      { type: 'topic', name: 'Welcome', presenters: ['Alice'], duration: 5 },
      { type: 'topic', name: 'Updates', duration: 15 },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entries).toEqual([
      { type: 'session', name: 'Morning', capacity: 60 },
      { type: 'topic', name: 'Welcome', presenters: ['Alice'], duration: 5 },
      { type: 'topic', name: 'Updates', duration: 15 },
    ]);
  });

  it('keeps sessions and topics in document order', () => {
    const result = parseAgendaDocument([
      { type: 'session', name: 'Block A', capacity: 30 },
      { type: 'topic', name: 'First', presenters: ['Bob'], duration: 10 },
      { type: 'topic', name: 'Second', duration: 20 },
      { type: 'session', name: 'Block B', capacity: 45 },
      { type: 'topic', name: 'After session', duration: 5 },
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entries).toEqual([
      { type: 'session', name: 'Block A', capacity: 30 },
      { type: 'topic', name: 'First', presenters: ['Bob'], duration: 10 },
      { type: 'topic', name: 'Second', duration: 20 },
      { type: 'session', name: 'Block B', capacity: 45 },
      { type: 'topic', name: 'After session', duration: 5 },
    ]);
  });

  it('isolates a right-to-left name in saying what is wrong with its entry', () => {
    const result = parseAgendaDocument([{ type: 'topic', name: 'اقتراح 2', duration: 0 }]);
    expect(result).toEqual({ ok: false, error: expect.stringMatching(/^Entry 1 \(“\u2068اقتراح 2\u2069”\): /) });
  });

  it('rejects a session without a capacity', () => {
    const result = parseAgendaDocument([{ type: 'session', name: 'No capacity' }]);
    expect(result.ok).toBe(false);
  });

  it('accepts a fractional topic duration, as exported for a completed item', () => {
    const result = parseAgendaDocument([{ type: 'topic', name: 'Done', duration: 640_001 / 60_000 }]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entries).toEqual([{ type: 'topic', name: 'Done', duration: 640_001 / 60_000 }]);
  });

  it('rejects a topic duration that is zero or negative', () => {
    expect(parseAgendaDocument([{ type: 'topic', name: 'Zero', duration: 0 }]).ok).toBe(false);
    expect(parseAgendaDocument([{ type: 'topic', name: 'Negative', duration: -5 }]).ok).toBe(false);
  });

  it('rejects a fractional session capacity', () => {
    const result = parseAgendaDocument([{ type: 'session', name: 'Morning', capacity: 60.5 }]);
    expect(result.ok).toBe(false);
  });

  it('rejects the legacy object wrapper (top-level array only)', () => {
    const result = parseAgendaDocument({ entries: [{ type: 'topic', name: 'Standalone' }] });
    expect(result.ok).toBe(false);
  });

  it('rejects nested session topics (flat entries only)', () => {
    const result = parseAgendaDocument([
      { type: 'session', name: 'Block A', topics: [{ type: 'topic', name: 'First' }] },
    ]);
    expect(result.ok).toBe(false);
  });

  it('rejects the timebox alias on a session', () => {
    const result = parseAgendaDocument([{ type: 'session', name: 'Morning', timebox: 60 }]);
    expect(result.ok).toBe(false);
  });

  it('rejects the timebox alias on a topic', () => {
    const result = parseAgendaDocument([{ type: 'topic', name: 'Item', timebox: 12 }]);
    expect(result.ok).toBe(false);
  });

  it('rejects the singular presenter alias on a topic', () => {
    const result = parseAgendaDocument([{ type: 'topic', name: 'Item', presenter: 'Alice' }]);
    expect(result.ok).toBe(false);
  });

  it('rejects unknown fields', () => {
    const result = parseAgendaDocument([{ type: 'topic', name: 'Item', extra: true }]);
    expect(result.ok).toBe(false);
  });

  it.each([
    [{ type: 'session', name: 'Morning' }, '(“Morning”): Session capacity must be a positive whole number of minutes.'],
    [
      { type: 'session', name: 'Morning', capacity: 60.5 },
      '(“Morning”): Session capacity must be a positive whole number of minutes.',
    ],
    [{ type: 'session', capacity: 60 }, ': Session name is required.'],
    [{ type: 'topic', duration: 5 }, ': Topic name is required.'],
    [{ type: 'topic', name: ' ' }, ': Topic name is required.'],
    [{ type: 'topic', name: 'Welcome', duration: 0 }, '(“Welcome”): Duration must be a positive number of minutes.'],
    [{ type: 'topic', name: 'Welcome', presenters: 'Alice' }, '(“Welcome”): Presenters must be a list of names.'],
    [{ type: 'topic', name: 'Welcome', presenters: [''] }, '(“Welcome”): Presenters must be a list of names.'],
    [{ type: 'topic', name: 'Welcome', presenter: 'Alice' }, '(“Welcome”): “presenter” isn’t a field of a topic.'],
    [
      { type: 'session', name: 'Morning', capacity: 60, timebox: 60, topics: [] },
      '(“Morning”): “timebox” isn’t a field of a session.',
    ],
    [{ name: 'Welcome' }, '(“Welcome”): Type must be “session” or “topic”.'],
    [
      { type: 'topic', name: 'A'.repeat(60), duration: -5 },
      `(“${'A'.repeat(40)}…”): Duration must be a positive number of minutes.`,
    ],
    ['Welcome', ': Type must be “session” or “topic”.'],
  ])('says which entry is wrong, and how: %j', (entry, error) => {
    const result = parseAgendaDocument([{ type: 'topic', name: 'Fine' }, entry]);
    expect(result).toEqual({ ok: false, error: `Entry 2${error.startsWith(':') ? '' : ' '}${error}` });
  });

  it('rejects a document that isn’t a list of entries', () => {
    expect(parseAgendaDocument({ type: 'topic', name: 'Fine' })).toEqual({
      ok: false,
      error: 'An agenda must be a list of entries.',
    });
  });

  it('rejects an empty document', () => {
    expect(parseAgendaDocument([])).toEqual({ ok: false, error: 'At least 1 entry is required.' });
  });
});

describe('loadAgendaJson', () => {
  it('loads a JSON array from source text', () => {
    const result = loadAgendaJson(`[
      { "type": "topic", "name": "From file", "duration": 10 }
    ]`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.entries).toEqual([{ type: 'topic', name: 'From file', duration: 10 }]);
  });

  it('rejects invalid JSON', () => {
    const result = loadAgendaJson(`export default [{ type: 'topic', name: 'Item' }];`);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/^Couldn’t read the file as JSON:/);
  });

  it('rejects empty source', () => {
    expect(loadAgendaJson('   ')).toEqual({ ok: false, error: 'Couldn’t import the file, as it’s empty.' });
  });
});
