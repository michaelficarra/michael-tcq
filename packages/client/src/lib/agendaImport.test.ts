import { describe, expect, it } from 'vitest';
import type { AgendaDocumentEntry, AgendaEntry } from '@tcq/shared';
import { alreadyOnAgenda, countEntries, importSummary } from './agendaImport.js';

const topic = (name: string): AgendaDocumentEntry => ({ type: 'topic', name });
const session = (name: string): AgendaDocumentEntry => ({ type: 'session', name, capacity: 60 });

/** An agenda of `entries`, each an item's name, or a session's after "# ". */
function agendaOf(...entries: string[]): AgendaEntry[] {
  return entries.map((entry, i) =>
    entry.startsWith('# ')
      ? { kind: 'session', id: `${i}`, name: entry.slice(2), capacity: 90 }
      : { kind: 'item', id: `${i}`, name: entry, presenterIds: [], durationMs: 5 },
  );
}

describe('alreadyOnAgenda', () => {
  it('finds the entries whose names the agenda has, wherever they are on it', () => {
    const entries = [session('Morning'), topic('Welcome'), topic('Late addition')];
    expect(alreadyOnAgenda(entries, agendaOf('Welcome', '# Morning'))).toEqual([true, true, false]);
    expect(alreadyOnAgenda(entries, [])).toEqual([false, false, false]);
  });

  it.each([
    ['a link added since', '[Iterator join](https://example.com/slides) for Stage 3', 'Iterator join for Stage 3'],
    ['links in parentheses', 'Upsert ([slides](https://example.com/), [#14](https://example.com/14))', 'Upsert'],
    ['a promise of them', 'Decimal update (slides TBA)', 'Decimal update ([slides](https://example.com/))'],
    [
      'links in parentheses that hold others',
      'Phase imports ([slides](https://example.com/), PR [#58](https://example.com/58) (normative))',
      'Phase imports (slides to follow)',
    ],
    [
      'a promise in parentheses that hold others',
      'Phase imports (PRs #58 (normative) and #61 (normative), slides to follow)',
      'Phase imports',
    ],
    ['formatting', '`Math.sumPrecise` for **Stage 4**', 'Math.sumPrecise for Stage 4'],
    ['letter case', 'Secretary’s Report', 'Secretary’s report'],
    ['spacing', ' Secretary’s   report', 'Secretary’s report'],
  ])('looks past %s', (_, imported, existing) => {
    expect(alreadyOnAgenda([topic(imported)], agendaOf(existing))).toEqual([true]);
    expect(alreadyOnAgenda([topic(existing)], agendaOf(imported))).toEqual([true]);
  });

  it('tells an item from a session of the same name', () => {
    expect(alreadyOnAgenda([topic('Lunch'), session('Lunch')], agendaOf('# Lunch'))).toEqual([false, true]);
  });

  it('matches each entry on the agenda with only 1 in the document', () => {
    const breaks = [topic('Break'), topic('Break'), topic('Break')];
    expect(alreadyOnAgenda(breaks, agendaOf('Break', 'Break'))).toEqual([true, true, false]);
  });
});

describe('countEntries', () => {
  it.each([
    [[topic('a')], '1 item'],
    [[topic('a'), topic('b')], '2 items'],
    [[session('a')], '1 session'],
    [[session('a'), topic('b'), session('c')], '1 item and 2 sessions'],
  ])('counts items and sessions apart', (entries, count) => {
    expect(countEntries(entries)).toBe(count);
  });

  it('describes both', () => {
    expect(countEntries([session('a'), topic('b')], 'new')).toBe('1 new item and 1 new session');
  });
});

describe('importSummary', () => {
  const entries = [session('Morning'), topic('a'), topic('b')];

  it.each([
    [
      'none is on the agenda',
      [false, false, false],
      '2 items and 1 session.',
      'Untick any that you don’t want to add.',
    ],
    ['all are', [true, true, true], 'Nothing new.', 'Everything in it is on your agenda already.'],
    ['1 is', [true, false, false], '2 new items.', 'The other one is on your agenda already.'],
    ['2 are', [true, true, false], '1 new item.', 'The other item and 1 session are on your agenda already.'],
  ])('says what is new when %s', (_, already, lead, rest) => {
    expect(importSummary(entries, already)).toEqual({ lead, rest });
  });

  it('counts what is on the agenda already', () => {
    const { rest } = importSummary([...entries, topic('c')], [true, true, true, false]);
    expect(rest).toBe('The other 2 items and 1 session are on your agenda already.');
  });
});
