import { describe, it, expect } from 'vitest';
import type { AgendaEntry } from '@tcq/shared';
import { agendaItemNumbers } from './agendaNumbers.js';

function item(id: string): AgendaEntry {
  return { kind: 'item', id, name: id, presenterIds: [] };
}

function session(id: string): AgendaEntry {
  return { kind: 'session', id, name: id, capacity: 60 };
}

describe('agendaItemNumbers', () => {
  it('numbers items from 1 in agenda order, skipping sessions', () => {
    const numbers = agendaItemNumbers([session('day-1'), item('a'), item('b'), session('day-2'), item('c')]);

    expect([...numbers]).toEqual([
      ['a', 1],
      ['b', 2],
      ['c', 3],
    ]);
  });

  it('is empty for an empty agenda', () => {
    expect(agendaItemNumbers([]).size).toBe(0);
  });
});
