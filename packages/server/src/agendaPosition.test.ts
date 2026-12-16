import { describe, it, expect } from 'vitest';
import {
  computePastSessions,
  endsSession,
  itemsToCome,
  meetingConcluded,
  meetingNotRunningReason,
  nextAgendaItem,
  passedEntries,
  placeOnceMoved,
  placeWithout,
  sessionOf,
  type AgendaEntry,
  type CurrentContext,
} from '@tcq/shared';

const STARTED = '2026-01-01T10:00:00.000Z';
const PAUSED = '2026-01-01T12:00:00.000Z';

const item = (id: string): AgendaEntry => ({ kind: 'item', id, name: id, presenterIds: [] });
const session = (id: string): AgendaEntry => ({ kind: 'session', id, name: id, capacity: 60 });

/** A morning of 2 items, and an afternoon of 1. */
const morning = [session('morning'), item('a'), item('b')];
const afternoon = [session('afternoon'), item('c')];
const agenda = [...morning, ...afternoon];

const notStarted: CurrentContext = { topicSpeakers: [] };
const concluded: CurrentContext = { topicSpeakers: [], startedAt: STARTED };
const at = (agendaItemId: string): CurrentContext => ({ ...concluded, agendaItemId });
const pausedAfter = (afterId: string | null): CurrentContext => ({ ...concluded, paused: { afterId, since: PAUSED } });

describe('a paused meeting', () => {
  it('is neither running nor concluded', () => {
    expect(meetingNotRunningReason(pausedAfter('b'))).toBe('The meeting is paused.');
    expect(meetingConcluded(pausedAfter('b'))).toBe(false);
    expect(meetingConcluded(concluded)).toBe(true);
  });
});

describe('computePastSessions', () => {
  it.each([
    ['none before the meeting starts', agenda, 0, []],
    ['not the one that the current item is in', agenda, 2, []],
    ['the one before the one that the current item is in', agenda, 4, ['morning']],
    ['the one at whose end the meeting has paused', agenda, 3, ['morning']],
    ['all of them once the meeting has concluded', agenda, agenda.length, ['morning', 'afternoon']],
    [
      'those with no items that the meeting has passed',
      [...morning, session('empty'), ...afternoon],
      5,
      ['morning', 'empty'],
    ],
    ['none of an agenda with none', [item('a'), item('b')], 1, []],
    ['none of an empty agenda', [], 0, []],
  ])('is %s', (_which, entries, passed, past) => {
    expect([...computePastSessions(entries, passed)]).toEqual(past);
  });
});

describe('passedEntries', () => {
  it('counts the entries behind the meeting', () => {
    expect(passedEntries({ agenda, current: notStarted })).toBe(0);
    expect(passedEntries({ agenda, current: at('b') })).toBe(2);
    expect(passedEntries({ agenda, current: pausedAfter('b') })).toBe(3);
    expect(passedEntries({ agenda, current: pausedAfter(null) })).toBe(0);
    expect(passedEntries({ agenda, current: concluded })).toBe(agenda.length);
  });
});

describe('itemsToCome', () => {
  const toCome = (current: CurrentContext) => itemsToCome({ agenda, current }).map(({ id }) => id);

  it('is every item after the meeting’s place in the agenda, in any session', () => {
    expect(toCome(notStarted)).toEqual(['a', 'b', 'c']);
    expect(toCome(at('a'))).toEqual(['b', 'c']);
    expect(toCome(at('b'))).toEqual(['c']);
    expect(toCome(pausedAfter('b'))).toEqual(['c']);
  });

  it('is empty on the last item, and once the meeting has concluded', () => {
    expect(toCome(at('c'))).toEqual([]);
    expect(toCome(concluded)).toEqual([]);
  });
});

describe('nextAgendaItem', () => {
  const nextId = (current: CurrentContext, entries = agenda) => nextAgendaItem({ agenda: entries, current })?.id;

  it('is the first item, before the meeting starts', () => {
    expect(nextId(notStarted)).toBe('a');
  });

  it('is the item after the current one, whichever session it is in', () => {
    expect(nextId(at('a'))).toBe('b');
    expect(nextId(at('b'))).toBe('c');
    expect(nextId(at('c'))).toBeUndefined();
  });

  it('is the first item after the place where the meeting paused', () => {
    expect(nextId(pausedAfter('b'))).toBe('c');
    expect(nextId(pausedAfter(null))).toBe('a');
    expect(nextId(pausedAfter('c'))).toBeUndefined();
  });

  it('is an item added to the session that has ended, if one was', () => {
    expect(nextId(pausedAfter('b'), [...morning, item('late'), ...afternoon])).toBe('late');
  });

  it('is undefined once the meeting has concluded', () => {
    expect(nextId(concluded)).toBeUndefined();
  });
});

describe('sessionOf', () => {
  it('finds the session that an item is in', () => {
    expect(sessionOf(agenda, 'b')?.id).toBe('morning');
    expect(sessionOf(agenda, 'c')?.id).toBe('afternoon');
  });

  it('is a session itself, for its own header', () => {
    expect(sessionOf(agenda, 'afternoon')?.id).toBe('afternoon');
  });

  it('is undefined for an item above the first session, an entry that has gone, and no entry', () => {
    expect(sessionOf([item('first'), ...agenda], 'first')).toBeUndefined();
    expect(sessionOf(agenda, 'gone')).toBeUndefined();
    expect(sessionOf(agenda, null)).toBeUndefined();
  });
});

describe('endsSession', () => {
  const ends = (agendaItemId: string, entries = agenda) => endsSession({ agenda: entries, current: at(agendaItemId) });

  it('is true only on the last item of a session that has items after it', () => {
    expect(ends('a')).toBe(false);
    expect(ends('b')).toBe(true);
    expect(ends('c')).toBe(false);
  });

  it('is false for an item above the first session', () => {
    expect(ends('first', [item('first'), ...agenda])).toBe(false);
  });

  it('looks past sessions without items', () => {
    expect(ends('b', [...morning, session('lunch'), ...afternoon])).toBe(true);
    expect(ends('c', [...agenda, session('evening')])).toBe(false);
  });

  it('is false while no item is current', () => {
    expect(endsSession({ agenda, current: notStarted })).toBe(false);
    expect(endsSession({ agenda, current: pausedAfter('b') })).toBe(false);
    expect(endsSession({ agenda, current: concluded })).toBe(false);
  });
});

describe('placeOnceMoved', () => {
  /** Where the meeting is paused once the entry at `oldIndex` has moved to `newIndex`. */
  const moved = (afterId: string, oldIndex: number, newIndex: number) =>
    placeOnceMoved(agenda, pausedAfter(afterId), oldIndex, newIndex).paused?.afterId;

  it('leaves behind the meeting what is moved to just before the place', () => {
    // To the bottom of the session that has ended.
    expect(moved('b', 1, 2)).toBe('a');
    expect(moved('b', 0, 2)).toBe('morning');
    // Back to where it was.
    expect(moved('b', 2, 2)).toBe('b');
  });

  it('moves the place to the entry before one that leaves it', () => {
    expect(moved('b', 2, 4)).toBe('a');
    expect(moved('b', 2, 0)).toBe('a');
  });

  it('keeps the place as anything else moves', () => {
    expect(moved('b', 1, 0)).toBe('b');
    expect(moved('b', 1, 4)).toBe('b');
    // Still to come, even as the first that is.
    expect(moved('b', 4, 3)).toBe('b');
    expect(moved('b', 4, 0)).toBe('b');
    const running = at('b');
    expect(placeOnceMoved(agenda, running, 1, 2)).toBe(running);
  });
});

describe('placeWithout', () => {
  it('moves the place of a pause to the entry before the one that goes', () => {
    expect(placeWithout(agenda, pausedAfter('b'), 'b')).toEqual(pausedAfter('a'));
    expect(placeWithout(agenda, pausedAfter('morning'), 'morning')).toEqual(pausedAfter(null));
  });

  it('changes nothing for any other entry, or when the meeting isn’t paused', () => {
    const paused = pausedAfter('b');
    expect(placeWithout(agenda, paused, 'a')).toBe(paused);
    expect(placeWithout(agenda, paused, 'c')).toBe(paused);
    const running = at('b');
    expect(placeWithout(agenda, running, 'a')).toBe(running);
  });
});
