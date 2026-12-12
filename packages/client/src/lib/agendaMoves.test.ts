import { describe, it, expect } from 'vitest';
import type { AgendaEntry } from '@tcq/shared';
import { agendaGroupEnds, agendaGroups, agendaMoves } from './agendaMoves.js';
import { agendaItemNumbers } from './agendaNumbers.js';
import { computeContainment } from './containment.js';

const item = (id: string): AgendaEntry => ({ kind: 'item', id, name: `Item ${id}`, presenterIds: [] });
const session = (id: string): AgendaEntry => ({ kind: 'session', id, name: `Session ${id}`, capacity: 60 });

/** The groups of `agenda`, by item id. */
const groupsOf = (agenda: AgendaEntry[]) => agendaGroups(agenda, computeContainment(agenda).runItems);

describe('agendaMoves', () => {
  const agenda = [session('s'), item('a'), item('b')];

  it('offers the start and the place after every other entry', () => {
    expect(agendaMoves(agenda, agendaItemNumbers(agenda), 'b')).toEqual({
      name: 'Item b',
      current: 'a',
      places: [
        { id: '', label: 'At the start' },
        { id: 's', label: 'After session Session s' },
        { id: 'a', label: 'After 1. Item a' },
      ],
    });
  });

  it('starts the first entry at the start', () => {
    expect(agendaMoves(agenda, agendaItemNumbers(agenda), 's')?.current).toBe('');
  });

  it('gives nothing for an entry that has gone', () => {
    expect(agendaMoves(agenda, agendaItemNumbers(agenda), 'gone')).toBeNull();
  });
});

describe('agendaGroups', () => {
  it('groups the items under a session header, and the rest with the whole agenda', () => {
    const agenda = [item('x'), session('s'), item('a'), item('b'), session('empty'), session('t'), item('c')];
    const groups = groupsOf(agenda);
    expect(groups.get('a')).toEqual({ name: 'the session', afterId: 's', firstId: 'a', lastId: 'b' });
    expect(groups.get('b')).toBe(groups.get('a'));
    expect(groups.get('c')).toEqual({ name: 'the session', afterId: 't', firstId: 'c', lastId: 'c' });
    expect(groups.get('x')).toEqual({ name: 'the agenda', afterId: null, firstId: 'x', lastId: 'c' });
    // A session's header moves without its items, so it has no group to move within.
    expect(groups.has('s')).toBe(false);
  });

  it('treats an agenda without sessions as 1 group', () => {
    const groups = groupsOf([item('a'), item('b')]);
    expect(groups.get('a')).toEqual({ name: 'the agenda', afterId: null, firstId: 'a', lastId: 'b' });
  });
});

describe('agendaGroupEnds', () => {
  it('says when the item is already at an end of its group', () => {
    const groups = groupsOf([session('s'), item('a'), item('b'), item('c')]);
    const ends = (id: string) => agendaGroupEnds(groups.get(id)!, id);
    expect(ends('a')).toEqual({
      group: 'the session',
      blocked: { top: 'The item is already at the top of the session', bottom: null },
    });
    expect(ends('b')).toEqual({ group: 'the session', blocked: { top: null, bottom: null } });
    expect(ends('c')).toEqual({
      group: 'the session',
      blocked: { top: null, bottom: 'The item is already at the bottom of the session' },
    });
  });
});
