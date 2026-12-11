import { describe, it, expect } from 'vitest';
import type { AgendaEntry, MeetingState } from '@tcq/shared';
import { currentAgenda } from './currentAgenda.js';

function item(id: string): AgendaEntry {
  return { kind: 'item', id, name: id, presenterIds: [] };
}

function session(id: string): AgendaEntry {
  return { kind: 'session', id, name: id, capacity: 60 };
}

const STARTED = '2026-01-01T00:00:00.000Z';

/** The ids listed for `agenda` while `agendaItemId` is current in a started meeting. */
function idsAt(agenda: AgendaEntry[], agendaItemId: string): string[] | undefined {
  return currentAgenda({ agenda, current: { topicSpeakers: [], startedAt: STARTED, agendaItemId } })?.map((e) => e.id);
}

const notStarted: MeetingState['current'] = { topicSpeakers: [] };

describe('currentAgenda', () => {
  const sessions = [session('day-1'), item('a'), item('b'), session('day-2'), item('c'), item('d'), session('day-3')];

  it('starts at the current session, keeping its finished items and everything after', () => {
    expect(idsAt(sessions, 'd')).toEqual(['day-2', 'c', 'd', 'day-3']);
  });

  it('starts at the first session while that is the current one', () => {
    expect(idsAt(sessions, 'a')).toEqual(sessions.map((e) => e.id));
  });

  it('starts at the top while the current item comes before any session', () => {
    expect(idsAt([item('a'), item('b'), session('day-1'), item('c')], 'b')).toEqual(['a', 'b', 'day-1', 'c']);
  });

  it('is the whole agenda when it has no sessions', () => {
    expect(idsAt([item('a'), item('b'), item('c')], 'c')).toEqual(['a', 'b', 'c']);
  });

  it('is the whole agenda before the meeting starts', () => {
    expect(currentAgenda({ agenda: sessions, current: notStarted })).toBe(sessions);
  });

  it('is nothing while the agenda has no items, even if it has sessions', () => {
    expect(currentAgenda({ agenda: [], current: notStarted })).toBeNull();
    expect(currentAgenda({ agenda: [session('day-1')], current: notStarted })).toBeNull();
  });

  it('is nothing once the meeting has concluded', () => {
    expect(currentAgenda({ agenda: sessions, current: { topicSpeakers: [], startedAt: STARTED } })).toBeNull();
  });
});
