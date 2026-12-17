import { describe, it, expect } from 'vitest';
import type { AgendaEntry, CurrentContext } from '@tcq/shared';
import { agendaGroupEnds, agendaGroups, agendaMoves } from './agendaMoves.js';
import { computeContainment } from './containment.js';

const item = (id: string): AgendaEntry => ({ kind: 'item', id, name: `Item ${id}`, presenterIds: [] });
const session = (id: string): AgendaEntry => ({ kind: 'session', id, name: `Session ${id}`, capacity: 60 });

/** The groups of `agenda`, by item id. */
const groupsOf = (agenda: AgendaEntry[]) => agendaGroups(agenda, computeContainment(agenda).runItems);

/** How `id` can be moved around `agenda` while the meeting stands at `current`, by default not started. */
const movesIn = (agenda: AgendaEntry[], id: string, current: Partial<CurrentContext> = {}) =>
  agendaMoves({ agenda, current: { topicSpeakers: [], ...current } }, id);

describe('agendaMoves', () => {
  const agenda = [session('s'), item('a'), item('b')];

  it('offers the start and the place after every other entry', () => {
    expect(movesIn(agenda, 'b')).toEqual({
      name: 'Item b',
      current: 'a',
      places: [
        { id: '', label: 'At the start' },
        { id: 's', label: 'After the session “Session s”' },
        { id: 'a', label: 'After “Item a”' },
      ],
    });
  });

  it('isolates a right-to-left name, including one that is shortened', () => {
    const named = (id: string, name: string): AgendaEntry => ({ ...item(id), name });
    const places = movesIn([named('a', 'اقتراح 2'), named('b', 'ا'.repeat(100)), item('c')], 'c')?.places;
    expect(places?.[1].label).toBe('After “\u2068اقتراح 2\u2069”');
    expect(places?.[2].label).toBe(`After “\u2068${'ا'.repeat(79)}…\u2069”`);
  });

  it('starts the first entry at the start', () => {
    expect(movesIn(agenda, 's')?.current).toBe('');
  });

  it('gives nothing for an entry that has gone', () => {
    expect(movesIn(agenda, 'gone')).toBeNull();
  });

  describe('making an item next', () => {
    const agenda = [
      session('s'),
      item('a'),
      item('b'),
      item('c'),
      session('empty'),
      session('t'),
      item('d'),
      item('e'),
    ];
    const startedAt = '2026-12-14T09:00:00.000Z';
    const during = (agendaItemId: string) => ({ startedAt, agendaItemId });
    const pausedAfter = (afterId: string | null) => ({ startedAt, paused: { afterId, since: startedAt } });

    it('puts it just after the current item', () => {
      expect(movesIn(agenda, 'c', during('a'))?.next).toEqual({
        placeId: 'a',
        label: 'After “Item a”, which is current',
      });
    });

    it('brings the next session’s first item into a session that is about to end', () => {
      expect(movesIn(agenda, 'd', during('c'))?.next?.placeId).toBe('c');
    });

    it('puts it where the meeting resumes, past sessions without items', () => {
      expect(movesIn(agenda, 'e', pausedAfter('c'))?.next).toEqual({
        placeId: 't',
        label: 'After the session “Session t”, when the meeting resumes',
      });
    });

    it('puts it at the start if the meeting resumes there', () => {
      expect(movesIn([item('a'), item('b')], 'b', pausedAfter(null))?.next).toEqual({
        placeId: '',
        label: 'At the start, when the meeting resumes',
      });
    });

    it.each([
      ['an item that is next already', 'b', during('a')],
      ['the item that the meeting resumes with', 'd', pausedAfter('c')],
      ['the current item', 'a', during('a')],
      ['a finished item', 'a', during('b')],
      ['a finished item, while paused', 'a', pausedAfter('c')],
      ['a session', 't', during('a')],
      ['an item of a meeting that hasn’t started', 'c', {}],
      ['an item of a meeting that has concluded', 'c', { startedAt }],
    ])('isn’t for %s', (_, id, current) => {
      expect(movesIn(agenda, id, current)).not.toBeNull();
      expect(movesIn(agenda, id, current)?.next).toBeUndefined();
    });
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
      blocked: { top: 'The item is already at the top of the session.', bottom: null },
    });
    expect(ends('b')).toEqual({ group: 'the session', blocked: { top: null, bottom: null } });
    expect(ends('c')).toEqual({
      group: 'the session',
      blocked: { top: null, bottom: 'The item is already at the bottom of the session.' },
    });
  });
});
