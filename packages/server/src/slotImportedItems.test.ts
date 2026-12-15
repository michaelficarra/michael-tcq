import { describe, it, expect } from 'vitest';
import type { AgendaDocumentEntry, AgendaEntry } from '@tcq/shared';
import { meetingConcluded, MS_PER_MINUTE, nextAgendaItem, userKey } from '@tcq/shared';
import { MeetingManager } from './meetings.js';
import { githubUser } from './auth/githubUser.js';
import { InMemoryStore } from './test/inMemoryStore.js';
import { buildSessionSlotStates, findSessionSlotForDuration, applyImport } from './slotImportedItems.js';

const testUser = githubUser({ id: 1, login: 'chair', name: 'Chair', organisation: '' });
const CHAIR = userKey(testUser);

function session(id: string, capacity: number): AgendaEntry {
  return { kind: 'session', id, name: id, capacity };
}

/** An agenda item with an exact duration in milliseconds, as stored. */
function itemMs(id: string, durationMs?: number): AgendaEntry {
  return { kind: 'item', id, name: id, presenterIds: [], durationMs };
}

/** An agenda item with a whole-minute estimate. */
function item(id: string, minutes?: number): AgendaEntry {
  return itemMs(id, minutes === undefined ? undefined : minutes * MS_PER_MINUTE);
}

describe('buildSessionSlotStates', () => {
  it('tracks the time used by existing items in a session run', () => {
    const slots = buildSessionSlotStates([session('s1', 60), item('a', 40)]);
    expect(slots).toHaveLength(1);
    expect(slots[0].capacity).toBe(60);
    expect(slots[0].usedMs).toBe(40 * MS_PER_MINUTE);
    expect(slots[0].insertAfterId).toBe('a');
  });
});

describe('findSessionSlotForDuration', () => {
  it('returns the first session with enough remaining capacity', () => {
    const slots = buildSessionSlotStates([session('s1', 30), item('a', 25), session('s2', 60)]);
    expect(findSessionSlotForDuration(slots, 20 * MS_PER_MINUTE)?.sessionId).toBe('s2');
    expect(findSessionSlotForDuration(slots, 5 * MS_PER_MINUTE)?.sessionId).toBe('s1');
  });

  it('measures remaining room against exact realised durations', () => {
    // A completed item that took 20m 10s leaves room for a 10m item in a 30m
    // session: the 30m 10s total displays as 30m, so it does not overflow.
    // Rounding the completed item up to 21m would have denied the slot.
    const slots = buildSessionSlotStates([session('s1', 30), itemMs('a', 20 * MS_PER_MINUTE + 10_000)]);
    expect(findSessionSlotForDuration(slots, 10 * MS_PER_MINUTE)?.sessionId).toBe('s1');
  });

  it('rejects a session the item would overflow by 30s or more', () => {
    const slots = buildSessionSlotStates([session('s1', 30), itemMs('a', 20 * MS_PER_MINUTE + 30_000)]);
    expect(findSessionSlotForDuration(slots, 10 * MS_PER_MINUTE)).toBeNull();
  });
});

describe('applyImport', () => {
  it('slots imported items into sessions without reordering existing entries', () => {
    const manager = new MeetingManager(new InMemoryStore());
    const meeting = manager.create([testUser]);
    manager.addSession(meeting.id, 'Morning', 60);
    manager.addAgendaItem(meeting.id, 'Existing', [testUser], 40);
    manager.addSession(meeting.id, 'Afternoon', 30);

    applyImport(
      manager,
      meeting.id,
      [
        { type: 'topic', name: 'Fits morning', presenters: [], duration: 15 },
        { type: 'topic', name: 'Fits afternoon', presenters: [], duration: 10 },
        { type: 'topic', name: 'Too big for afternoon', presenters: [], duration: 35 },
      ],
      new Map(),
      true,
    );

    const stored = manager.get(meeting.id)!;
    expect(stored.agenda.map((entry) => `${entry.kind}:${entry.name}`)).toEqual([
      'session:Morning',
      'item:Existing',
      'item:Fits morning',
      'session:Afternoon',
      'item:Fits afternoon',
      'item:Too big for afternoon',
    ]);
  });

  it('passes over a session that the current item has filled by running over its estimate', () => {
    const manager = new MeetingManager(new InMemoryStore());
    const meeting = manager.create([testUser]);
    manager.addSession(meeting.id, 'Morning', 60);
    manager.addAgendaItem(meeting.id, 'Overrunning', [testUser], 10);
    manager.addSession(meeting.id, 'Afternoon', 60);
    manager.nextAgendaItem(meeting.id, CHAIR);
    const stored = manager.get(meeting.id)!;
    stored.current.agendaItemStartTime = new Date(Date.now() - 50 * MS_PER_MINUTE).toISOString();

    applyImport(
      manager,
      meeting.id,
      [
        { type: 'topic', name: 'Fits what is left', presenters: [], duration: 5 },
        { type: 'topic', name: 'Would have fitted the estimate', presenters: [], duration: 20 },
      ],
      new Map(),
      true,
    );

    expect(stored.agenda.map((entry) => entry.name)).toEqual([
      'Morning',
      'Overrunning',
      'Fits what is left',
      'Afternoon',
      'Would have fitted the estimate',
    ]);
    // The estimate itself is untouched.
    expect(stored.agenda[1]).toMatchObject({ durationMs: 10 * MS_PER_MINUTE });
  });

  it.each([
    ['in the next one', 3],
    ['paused between the two', 2],
  ])(
    'places nothing in a session that is over, whatever room it had left, while the meeting is %s',
    (_where, steps) => {
      const manager = new MeetingManager(new InMemoryStore());
      const meeting = manager.create([testUser]);
      manager.addSession(meeting.id, 'Morning', 60);
      manager.addAgendaItem(meeting.id, 'Discussed in the morning', [testUser], 10);
      manager.addSession(meeting.id, 'Afternoon', 30);
      manager.addAgendaItem(meeting.id, 'First of the afternoon', [testUser], 10);
      for (let i = 0; i < steps; i++) manager.nextAgendaItem(meeting.id, CHAIR);

      applyImport(
        manager,
        meeting.id,
        [
          { type: 'topic', name: 'Fits either', presenters: [], duration: 15 },
          { type: 'topic', name: 'Would have fitted the morning', presenters: [], duration: 20 },
        ],
        new Map(),
        true,
      );
      expect(manager.get(meeting.id)!.agenda.map((entry) => entry.name)).toEqual([
        'Morning',
        'Discussed in the morning',
        'Afternoon',
        'First of the afternoon',
        'Fits either',
        'Would have fitted the morning',
      ]);
    },
  );

  it('pauses a concluded meeting, whose sessions are all over, before the first item imported', () => {
    const manager = new MeetingManager(new InMemoryStore());
    const meeting = manager.create([testUser]);
    manager.addSession(meeting.id, 'Morning', 60);
    manager.addAgendaItem(meeting.id, 'Discussed in the morning', [testUser], 10);
    manager.addSession(meeting.id, 'Afternoon', 30);
    manager.addAgendaItem(meeting.id, 'Discussed in the afternoon', [testUser], 30);
    // Start, end the morning, resume, and conclude.
    for (let i = 0; i < 4; i++) manager.nextAgendaItem(meeting.id, CHAIR);
    expect(meetingConcluded(meeting.current)).toBe(true);

    const first: AgendaDocumentEntry = {
      type: 'topic',
      name: 'Would have fitted the morning',
      presenters: [],
      duration: 5,
    };
    applyImport(manager, meeting.id, [first, { ...first, name: 'Next' }], new Map(), true);
    const { agenda } = manager.get(meeting.id)!;
    expect(agenda.slice(-2).map((entry) => entry.name)).toEqual(['Would have fitted the morning', 'Next']);
    expect(meeting.current.agendaItemId).toBeUndefined();
    expect(nextAgendaItem(meeting)).toBe(agenda.at(-2));
  });

  it('adds sessions after everything else, along with the items that fit no other', () => {
    const manager = new MeetingManager(new InMemoryStore());
    const meeting = manager.create([testUser]);
    manager.addSession(meeting.id, 'Morning', 60);

    const added = applyImport(
      manager,
      meeting.id,
      [
        { type: 'session', name: 'Evening', capacity: 30 },
        { type: 'topic', name: 'Fits morning', duration: 45 },
        { type: 'topic', name: 'Too big for what is left of it', duration: 30 },
      ],
      new Map(),
      true,
    );

    expect(added).toEqual({ items: 2, sessions: 1 });
    expect(manager.get(meeting.id)!.agenda.map((entry) => entry.name)).toEqual([
      'Morning',
      'Fits morning',
      'Evening',
      'Too big for what is left of it',
    ]);
  });

  it('appends imported items to the tail when slotIntoSessions is false', () => {
    const manager = new MeetingManager(new InMemoryStore());
    const meeting = manager.create([testUser]);
    manager.addSession(meeting.id, 'Morning', 60);
    manager.addAgendaItem(meeting.id, 'Existing', [testUser], 40);
    manager.addSession(meeting.id, 'Afternoon', 30);

    applyImport(
      manager,
      meeting.id,
      [
        { type: 'topic', name: 'Imported first', presenters: [], duration: 15 },
        { type: 'topic', name: 'Imported second', presenters: [], duration: 10 },
      ],
      new Map(),
      false,
    );

    const stored = manager.get(meeting.id)!;
    expect(stored.agenda.map((entry) => `${entry.kind}:${entry.name}`)).toEqual([
      'session:Morning',
      'item:Existing',
      'session:Afternoon',
      'item:Imported first',
      'item:Imported second',
    ]);
  });
});
