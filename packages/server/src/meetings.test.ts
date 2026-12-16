import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { AgendaEntry, AgendaItem, LogEntry, MeetingState } from '@tcq/shared';
import {
  isAgendaItem,
  MS_PER_MINUTE,
  userKey,
  MAX_AGENDA_ENTRIES,
  MAX_AGENDA_ITEM_NAME_LENGTH,
  MAX_QUEUE_ENTRIES,
  MAX_QUEUE_ENTRIES_PER_USER,
  MAX_POINTS_OF_ORDER,
  MAX_SUPPORTERS,
} from '@tcq/shared';
import {
  MeetingManager,
  ensureUser,
  MAX_LOG_BYTES,
  MAX_LOG_ENTRIES,
  MAX_MEETING_USERS,
  MEETING_SIZE_BUDGET_BYTES,
} from './meetings.js';
import { githubUser } from './auth/githubUser.js';
import type { SessionUser } from './session.js';
import { InMemoryStore } from './test/inMemoryStore.js';

/** Narrow an entry we expect to be an agenda item — fails the test if it's not. */
function asItem(entry: AgendaEntry | undefined): AgendaItem {
  if (!entry || !isAgendaItem(entry)) throw new Error('expected an AgendaItem');
  return entry;
}

const testUser = githubUser({ id: 1, login: 'alice', name: 'Alice', organisation: 'Test Org' });
const CHAIR = userKey(testUser);

const otherUser = githubUser({ id: 2, login: 'bob', name: 'Bob', organisation: 'Other Org' });

describe('MeetingManager', () => {
  let manager: MeetingManager;

  beforeEach(() => {
    manager = new MeetingManager(new InMemoryStore());
  });

  it('creates a meeting with a valid ID and empty state', () => {
    const meeting = manager.create([testUser]);

    expect(meeting.id).toMatch(/^[a-z]+(-[a-z]+)+$/);
    expect(meeting.chairIds).toEqual([userKey(testUser)]);
    expect(meeting.users[userKey(testUser)]).toEqual(testUser);
    expect(meeting.agenda).toEqual([]);
    expect(meeting.queue.orderedIds).toEqual([]);
    expect(meeting.current.agendaItemId).toBeUndefined();
    expect(meeting.current.speaker).toBeUndefined();
    expect(meeting.poll).toBeUndefined();
    // Without a title of its own, a meeting is titled with its ID.
    expect(meeting.title).toBe(meeting.id);
  });

  it('creates a meeting with a title when one is given', () => {
    expect(manager.create([testUser], 'TC39 plenary').title).toBe('TC39 plenary');
  });

  it('titles a meeting with its ID when the title given at creation is empty', () => {
    const meeting = manager.create([testUser], '');
    expect(meeting.title).toBe(meeting.id);
  });

  it('get returns the created meeting', () => {
    const meeting = manager.create([testUser]);
    const retrieved = manager.get(meeting.id);
    expect(retrieved).toBe(meeting); // same reference (in-memory)
  });

  it('get returns undefined for unknown ID', () => {
    expect(manager.get('no-such-meeting')).toBeUndefined();
  });

  it('has returns true for existing meeting, false otherwise', () => {
    const meeting = manager.create([testUser]);
    expect(manager.has(meeting.id)).toBe(true);
    expect(manager.has('no-such-meeting')).toBe(false);
  });

  it('remove deletes a meeting', async () => {
    const meeting = manager.create([testUser]);
    await manager.remove(meeting.id);
    expect(manager.has(meeting.id)).toBe(false);
  });

  describe('softDelete / restore', () => {
    it('softDelete stamps deletedAt and persists, leaving the meeting in memory', async () => {
      const store = new InMemoryStore();
      const mgr = new MeetingManager(store);
      const meeting = mgr.create([testUser]);

      const ok = await mgr.softDelete(meeting.id);
      expect(ok).toBe(true);
      // In-memory record retains the meeting (admins still see it),
      // flagged with an ISO timestamp.
      expect(mgr.has(meeting.id)).toBe(true);
      expect(mgr.isDeleted(meeting.id)).toBe(true);
      expect(mgr.get(meeting.id)!.deletedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      // Persistence side-effect: softDelete syncs immediately, so the
      // store-side copy reflects the flag without waiting for the
      // 30-second periodic sweep.
      const stored = await store.load(meeting.id);
      expect(stored?.deletedAt).toBe(mgr.get(meeting.id)!.deletedAt);
    });

    it('softDelete is a no-op on an already-deleted meeting (does not refresh deletedAt)', async () => {
      const meeting = manager.create([testUser]);
      expect(await manager.softDelete(meeting.id)).toBe(true);
      const firstStamp = manager.get(meeting.id)!.deletedAt;
      // Wait long enough that a refreshed timestamp would visibly
      // differ — confirms the second call short-circuits.
      await new Promise((r) => setTimeout(r, 5));
      expect(await manager.softDelete(meeting.id)).toBe(false);
      expect(manager.get(meeting.id)!.deletedAt).toBe(firstStamp);
    });

    it('softDelete returns false for a non-existent meeting', async () => {
      expect(await manager.softDelete('no-such-meeting')).toBe(false);
    });

    it('undelete clears deletedAt', async () => {
      const meeting = manager.create([testUser]);
      await manager.softDelete(meeting.id);
      const ok = await manager.undelete(meeting.id);
      expect(ok).toBe(true);
      expect(manager.isDeleted(meeting.id)).toBe(false);
      expect(manager.get(meeting.id)!.deletedAt).toBeUndefined();
    });

    it('leaves the meeting as it was when the change can’t be saved, to be tried again', async () => {
      const store = new InMemoryStore();
      const mgr = new MeetingManager(store);
      const { id } = mgr.create([testUser]);
      const save = vi.spyOn(store, 'save');
      const failing = async (change: () => Promise<boolean>) => {
        save.mockRejectedValueOnce(new Error('the store is unavailable'));
        await expect(change()).rejects.toThrow('the store is unavailable');
      };

      await failing(() => mgr.softDelete(id));
      expect(mgr.isDeleted(id)).toBe(false);
      expect(await mgr.softDelete(id)).toBe(true);

      await failing(() => mgr.undelete(id));
      expect(mgr.isDeleted(id)).toBe(true);
      expect(await mgr.undelete(id)).toBe(true);
      expect((await store.load(id))?.deletedAt).toBeUndefined();
    });

    it('undelete returns false for a live (never-deleted) meeting', async () => {
      const meeting = manager.create([testUser]);
      expect(await manager.undelete(meeting.id)).toBe(false);
    });

    it('undelete returns false for a non-existent meeting', async () => {
      expect(await manager.undelete('no-such-meeting')).toBe(false);
    });
  });

  it('isChair returns true for chairs, false for others', () => {
    const meeting = manager.create([testUser]);
    expect(manager.isChair(meeting.id, testUser)).toBe(true);
    expect(manager.isChair(meeting.id, otherUser)).toBe(false);
  });

  it('isChair returns false for non-existent meeting', () => {
    expect(manager.isChair('no-such-meeting', testUser)).toBe(false);
  });

  it('sync writes dirty meetings to the store', async () => {
    const store = new InMemoryStore();
    const mgr = new MeetingManager(store);
    const meeting = mgr.create([testUser]);

    // Meeting is dirty after creation
    await mgr.sync();

    // Should now be in the store
    const loaded = await store.load(meeting.id);
    expect(loaded).toBeDefined();
    expect(loaded!.id).toBe(meeting.id);
  });

  describe('getPersistenceHealth', () => {
    it('reports zero state on a fresh manager', () => {
      const health = manager.getPersistenceHealth();
      expect(health).toEqual({
        lastSyncSucceededAt: null,
        lastSyncFailedAt: null,
        lastSyncError: null,
        dirtyCount: 0,
      });
    });

    it('reflects the current dirty backlog', () => {
      manager.create([testUser]);
      manager.create([otherUser]);
      expect(manager.getPersistenceHealth().dirtyCount).toBe(2);
    });

    it('records lastSyncSucceededAt after a successful periodic sweep', async () => {
      const mgr = new MeetingManager(new InMemoryStore());
      mgr.create([testUser]);
      const stop = mgr.startPeriodicSync(20);
      // Wait for the first interval to fire and the sync to complete.
      await new Promise((r) => setTimeout(r, 80));
      stop();
      const health = mgr.getPersistenceHealth();
      expect(health.lastSyncSucceededAt).not.toBeNull();
      expect(health.lastSyncFailedAt).toBeNull();
      expect(health.dirtyCount).toBe(0);
    });

    it('does not update lastSyncSucceededAt when the periodic sweep has nothing to do', async () => {
      // No-op sweeps must not bump "Last success" — the field should
      // mean "bytes hit the store recently", not "the timer is alive".
      const mgr = new MeetingManager(new InMemoryStore());
      const stop = mgr.startPeriodicSync(20);
      // Wait long enough for several intervals to fire on an idle manager.
      await new Promise((r) => setTimeout(r, 80));
      stop();
      const health = mgr.getPersistenceHealth();
      expect(health.lastSyncSucceededAt).toBeNull();
      expect(health.lastSyncFailedAt).toBeNull();
      expect(health.dirtyCount).toBe(0);
    });

    it('records lastSyncFailedAt and the error message when the store throws', async () => {
      class FailingStore extends InMemoryStore {
        async save(): Promise<void> {
          throw new Error('firestore unreachable');
        }
      }
      const mgr = new MeetingManager(new FailingStore());
      mgr.create([testUser]);
      const stop = mgr.startPeriodicSync(20);
      await new Promise((r) => setTimeout(r, 80));
      stop();
      const health = mgr.getPersistenceHealth();
      expect(health.lastSyncFailedAt).not.toBeNull();
      expect(health.lastSyncError).toBe('firestore unreachable');
      // Dirty backlog should still hold the unsynced meeting.
      expect(health.dirtyCount).toBeGreaterThan(0);
    });
  });

  it('restore recovers meetings from the store', async () => {
    const store = new InMemoryStore();

    // Save a meeting directly to the store
    const testUserKey = userKey(testUser);
    await store.save({
      id: 'test-meeting',
      title: 'test-meeting',
      createdAt: new Date().toISOString(),
      participantIds: [],
      users: { [testUserKey]: testUser },
      chairIds: [testUserKey],
      agenda: [],
      queue: { entries: {}, orderedIds: [], closed: false },
      current: { topicSpeakers: [] },
      operational: {
        lastConnectionTime: new Date().toISOString(),
        lastActivityTime: new Date().toISOString(),
        maxConcurrent: 0,
        version: 0,
      },
    });

    // Create a new manager and restore from the store
    const mgr = new MeetingManager(store);
    await mgr.restore();

    expect(mgr.has('test-meeting')).toBe(true);
    expect(mgr.get('test-meeting')?.chairIds).toEqual([testUserKey]);
  });

  describe('restore, when something in the store can’t be read', () => {
    it('restores the other meetings, leaving the one it can’t as it was stored', async () => {
      const store = new InMemoryStore();
      const good = manager.create([testUser]);
      await store.save(good);
      const damaged = { id: 'damaged', users: {} } as MeetingState;
      await store.save(damaged);

      const mgr = new MeetingManager(store);
      await mgr.restore();
      expect(mgr.listAll().map((m) => m.id)).toEqual([good.id]);

      await mgr.sync();
      expect(await store.load('damaged')).toEqual(damaged);
    });

    it('fails when it can’t read the meetings at all', async () => {
      const store = new InMemoryStore();
      vi.spyOn(store, 'loadAll').mockRejectedValue(new Error('Firestore is unavailable'));
      await expect(new MeetingManager(store).restore()).rejects.toThrow('Firestore is unavailable');
    });
  });

  it('restore leaves startedAt undefined for meetings that never started', async () => {
    const store = new InMemoryStore();
    const testUserKey = userKey(testUser);

    // No log entries — the meeting was never advanced.
    await store.save({
      id: 'never-started',
      title: 'never-started',
      createdAt: new Date().toISOString(),
      participantIds: [],
      users: { [testUserKey]: testUser },
      chairIds: [testUserKey],
      agenda: [],
      queue: { entries: {}, orderedIds: [], closed: false },
      current: { topicSpeakers: [] },
      operational: {
        lastConnectionTime: new Date().toISOString(),
        lastActivityTime: new Date().toISOString(),
        maxConcurrent: 0,
        version: 0,
      },
    });

    const mgr = new MeetingManager(store);
    await mgr.restore();

    expect(mgr.get('never-started')?.current.startedAt).toBeUndefined();
  });

  it('restore titles a meeting persisted before titles existed with its ID', async () => {
    const store = new InMemoryStore();
    const testUserKey = userKey(testUser);
    await store.save({
      id: 'untitled-meeting',
      createdAt: new Date().toISOString(),
      participantIds: [],
      users: { [testUserKey]: testUser },
      chairIds: [testUserKey],
      agenda: [],
      queue: { entries: {}, orderedIds: [], closed: false },
      current: { topicSpeakers: [] },
      operational: {
        lastConnectionTime: new Date().toISOString(),
        lastActivityTime: new Date().toISOString(),
        maxConcurrent: 0,
        version: 0,
      },
    } as Omit<MeetingState, 'title'> as MeetingState);

    const mgr = new MeetingManager(store);
    await mgr.restore();

    expect(mgr.get('untitled-meeting')?.title).toBe('untitled-meeting');
  });

  it('restore converts legacy whole-minute item durations to milliseconds', async () => {
    const store = new InMemoryStore();
    const testUserKey = userKey(testUser);

    // Persist a meeting from before agenda items stored `durationMs`: its
    // items carry the legacy `duration` field, in whole minutes.
    const legacyAgenda = [
      { kind: 'item', id: 'estimated', name: 'Estimated', presenterIds: [], duration: 15 },
      { kind: 'item', id: 'unestimated', name: 'Unestimated', presenterIds: [] },
      { kind: 'session', id: 'session', name: 'Session', capacity: 60 },
    ] as unknown as AgendaEntry[];
    await store.save({
      id: 'legacy-durations',
      title: 'legacy-durations',
      createdAt: new Date().toISOString(),
      participantIds: [],
      users: { [testUserKey]: testUser },
      chairIds: [testUserKey],
      agenda: legacyAgenda,
      queue: { entries: {}, orderedIds: [], closed: false },
      current: { topicSpeakers: [] },
      operational: {
        lastConnectionTime: new Date().toISOString(),
        lastActivityTime: new Date().toISOString(),
        maxConcurrent: 0,
        version: 0,
      },
    });

    const mgr = new MeetingManager(store);
    await mgr.restore();

    const agenda = mgr.get('legacy-durations')!.agenda;
    expect(agenda[0]).toEqual({
      kind: 'item',
      id: 'estimated',
      name: 'Estimated',
      presenterIds: [],
      durationMs: 15 * MS_PER_MINUTE,
    });
    expect(asItem(agenda[1]).durationMs).toBeUndefined();
    expect(agenda[1]).not.toHaveProperty('duration');
    expect(agenda[2]).toEqual({ kind: 'session', id: 'session', name: 'Session', capacity: 60 });
    // Marked dirty so the next sync writes the upgraded shape back.
    expect(mgr.getPersistenceHealth().dirtyCount).toBe(1);
  });

  // -- Session users in meeting state --

  describe('session users', () => {
    /** What the OAuth callback stores on the session: a profile, plus a server-only flag. */
    const signedIn: SessionUser = { ...testUser, isAdmin: true };

    it('are recorded in a new meeting as plain profiles', () => {
      const meeting = manager.create([signedIn]);
      expect(meeting.users[userKey(testUser)]).toStrictEqual(testUser);
    });

    it('are recorded in an existing meeting as plain profiles', () => {
      const meeting = manager.create([otherUser]);
      ensureUser(meeting, signedIn);
      expect(meeting.users[userKey(testUser)]).toStrictEqual(testUser);
    });

    it('restore strips server-only fields saved with a meeting, and writes the result back', async () => {
      const store = new InMemoryStore();
      const meeting = manager.create([otherUser]);
      // As saved before session users were reduced to their profiles.
      meeting.users[userKey(testUser)] = signedIn;
      await store.save(meeting);

      const mgr = new MeetingManager(store);
      await mgr.restore();
      expect(mgr.get(meeting.id)!.users[userKey(testUser)]).toStrictEqual(testUser);

      await mgr.sync();
      expect(JSON.stringify(await store.load(meeting.id))).not.toContain('secret-token');
    });

    it('restore leaves a meeting holding only plain profiles unchanged', async () => {
      const store = new InMemoryStore();
      await store.save(manager.create([testUser]));
      const mgr = new MeetingManager(store);
      await mgr.restore();
      expect(mgr.getPersistenceHealth().dirtyCount).toBe(0);
    });
  });

  // -- Unfinished entries --

  // Nobody is connected to a server that has only just started.
  it('restore marks the authors of unfinished entries and points of order as disconnected, until they are back', async () => {
    const store = new InMemoryStore();
    const meeting = manager.create([testUser]);
    manager.addAgendaItem(meeting.id, 'Item', []);
    manager.nextAgendaItem(meeting.id, userKey(testUser));
    const called = manager.addQueueEntry(meeting.id, 'question', 'Clarifying Question', testUser, true)!;
    manager.nextSpeaker(meeting.id, userKey(testUser));
    const unfinished = manager.addQueueEntry(meeting.id, 'topic', 'New Topic', testUser, true)!;
    const saved = manager.addQueueEntry(meeting.id, 'topic', 'Saved', testUser)!;
    const point = manager.raisePointOfOrder(meeting.id, testUser)!;
    await store.save(meeting);

    const mgr = new MeetingManager(store);
    await mgr.restore();
    const { queue, current, pointsOfOrder } = mgr.get(meeting.id)!;
    expect(current.speaker).toMatchObject({ id: called.id, pending: true, disconnected: true });
    expect(pointsOfOrder).toEqual([{ ...point, disconnected: true }]);
    expect(queue.entries[unfinished.id]).toMatchObject({ pending: true, disconnected: true });
    expect(queue.entries[saved.id]).not.toHaveProperty('disconnected');

    expect(mgr.setAuthorConnected(meeting.id, userKey(testUser), true)).toEqual({
      queued: [unfinished],
      called: true,
      pointOfOrder: point,
    });
    expect(current.speaker).not.toHaveProperty('disconnected');
    expect(pointsOfOrder).toEqual([point]);
  });

  // -- Activity and expiry --

  describe('activity and expiry', () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

    /**
     * A persisted meeting document. `operational` may omit
     * `lastActivityTime` to model a meeting saved before the field existed.
     */
    function storedMeeting(
      id: string,
      createdAt: string,
      operational: Partial<MeetingState['operational']>,
    ): MeetingState {
      const key = userKey(testUser);
      return {
        id,
        title: id,
        createdAt,
        participantIds: [],
        users: { [key]: testUser },
        chairIds: [key],
        agenda: [],
        queue: { entries: {}, orderedIds: [], closed: false },
        current: { topicSpeakers: [] },
        operational: { lastConnectionTime: '', maxConcurrent: 0, version: 0, ...operational },
      } as MeetingState;
    }

    /** Persist `meeting` to a fresh store and restore a new manager from it. */
    async function restoreWith(meeting: MeetingState): Promise<{ mgr: MeetingManager; store: InMemoryStore }> {
      const store = new InMemoryStore();
      await store.save(meeting);
      const mgr = new MeetingManager(store);
      await mgr.restore();
      return { mgr, store };
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it('create stamps lastActivityTime with the creation time', () => {
      const meeting = manager.create([testUser]);
      expect(meeting.operational.lastActivityTime).toBe(meeting.createdAt);
    });

    it('recordActivity stamps the current time and marks the meeting dirty', async () => {
      vi.useFakeTimers({ now: new Date('2026-03-01T00:00:00.000Z') });
      const meeting = manager.create([testUser]);
      await manager.sync();

      vi.setSystemTime(new Date('2026-03-02T00:00:00.000Z'));
      manager.recordActivity(meeting.id);

      expect(meeting.operational.lastActivityTime).toBe('2026-03-02T00:00:00.000Z');
      expect(manager.getPersistenceHealth().dirtyCount).toBe(1);
    });

    it('restore removes a meeting with no activity in 90 days, however recently anyone connected', async () => {
      const { mgr, store } = await restoreWith(
        storedMeeting('stale', daysAgo(200), { lastActivityTime: daysAgo(91), lastConnectionTime: daysAgo(1) }),
      );
      expect(mgr.has('stale')).toBe(false);
      expect(await store.load('stale')).toBeNull();
    });

    it('restore keeps a meeting with recent activity, however long since anyone connected', async () => {
      const { mgr } = await restoreWith(
        storedMeeting('active', daysAgo(200), { lastActivityTime: daysAgo(1), lastConnectionTime: daysAgo(100) }),
      );
      expect(mgr.has('active')).toBe(true);
    });

    it('restore backfills lastActivityTime from lastConnectionTime for meetings saved before it existed', async () => {
      const connected = daysAgo(10);
      const { mgr } = await restoreWith(storedMeeting('legacy', daysAgo(200), { lastConnectionTime: connected }));
      expect(mgr.get('legacy')!.operational.lastActivityTime).toBe(connected);
    });

    it('restore backfills lastActivityTime from createdAt when nobody ever connected', async () => {
      const createdAt = daysAgo(10);
      const { mgr } = await restoreWith(storedMeeting('legacy', createdAt, { lastConnectionTime: '' }));
      expect(mgr.get('legacy')!.operational.lastActivityTime).toBe(createdAt);
    });

    it('restore removes a meeting saved before lastActivityTime existed whose last connection is over 90 days old', async () => {
      const { mgr } = await restoreWith(storedMeeting('legacy', daysAgo(200), { lastConnectionTime: daysAgo(91) }));
      expect(mgr.has('legacy')).toBe(false);
    });

    it('the expiry sweep removes a meeting with no activity in 90 days, however recently anyone connected', async () => {
      vi.useFakeTimers();
      const stale = manager.create([testUser]);
      stale.operational.lastActivityTime = daysAgo(91);
      stale.operational.lastConnectionTime = new Date().toISOString();
      const fresh = manager.create([testUser]);

      const stop = manager.startExpirySweep(1000);
      try {
        await vi.advanceTimersByTimeAsync(1000);
      } finally {
        stop();
      }

      expect(manager.has(stale.id)).toBe(false);
      expect(manager.has(fresh.id)).toBe(true);
    });
  });

  // -- Agenda mutations --

  describe('addAgendaItem', () => {
    it('adds an item to the agenda', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Item One', [testUser], 20);

      expect(item).not.toBeNull();
      expect(item!.name).toBe('Item One');
      expect(meeting.users[item!.presenterIds[0]]).toEqual(testUser);
      expect(item!.durationMs).toBe(20 * MS_PER_MINUTE);
      expect(meeting.agenda).toHaveLength(1);
      expect(meeting.agenda[0].id).toBe(item!.id);
    });

    it('adds items in order', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'First', [testUser]);
      manager.addAgendaItem(meeting.id, 'Second', [testUser]);

      expect(meeting.agenda[0].name).toBe('First');
      expect(meeting.agenda[1].name).toBe('Second');
    });

    it('returns null for non-existent meeting', () => {
      const item = manager.addAgendaItem('no-such-meeting', 'Item', [testUser]);
      expect(item).toBeNull();
    });

    it('assigns a unique ID to each item', () => {
      const meeting = manager.create([testUser]);
      const item1 = manager.addAgendaItem(meeting.id, 'A', [testUser]);
      const item2 = manager.addAgendaItem(meeting.id, 'B', [testUser]);
      expect(item1!.id).not.toBe(item2!.id);
    });

    it('allows omitting duration', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'No duration', [testUser]);
      expect(item!.durationMs).toBeUndefined();
    });

    it('stores multiple presenters in order', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Joint', [testUser, otherUser]);
      expect(item!.presenterIds).toEqual([userKey(testUser), userKey(otherUser)]);
    });

    it('dedupes repeated presenters, preserving first-occurrence order', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Dup', [testUser, otherUser, testUser]);
      expect(item!.presenterIds).toEqual([userKey(testUser), userKey(otherUser)]);
    });

    it('creates an item with no presenters', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'No presenter', []);
      expect(item).not.toBeNull();
      expect(item!.presenterIds).toEqual([]);
      expect(meeting.agenda).toHaveLength(1);
    });

    it('starts nothing before the meeting has started', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'First', [testUser]);

      expect(meeting.current).toEqual({ topicSpeakers: [] });
    });

    it('inserts at the start when afterId is null', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'First', [testUser]);
      manager.addAgendaItem(meeting.id, 'Inserted', [testUser], undefined, null);

      expect(meeting.agenda.map((e) => e.name)).toEqual(['Inserted', 'First']);
    });

    it('inserts just after the entry afterId names', () => {
      const meeting = manager.create([testUser]);
      const first = manager.addAgendaItem(meeting.id, 'First', [testUser])!;
      manager.addAgendaItem(meeting.id, 'Second', [testUser]);
      manager.addAgendaItem(meeting.id, 'Inserted', [testUser], undefined, first.id);

      expect(meeting.agenda.map((e) => e.name)).toEqual(['First', 'Inserted', 'Second']);
    });

    it('refuses an afterId that names no entry, leaving the agenda and users unchanged', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'First', [testUser]);
      const usersBefore = { ...meeting.users };

      const item = manager.addAgendaItem(meeting.id, 'Orphan', [otherUser], undefined, 'no-such-entry');

      expect(item).toBeNull();
      expect(meeting.agenda.map((e) => e.name)).toEqual(['First']);
      expect(meeting.users).toEqual(usersBefore);
    });
  });

  describe('editAgendaItem', () => {
    it('updates the name', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Old name', [testUser])!;

      const result = manager.editAgendaItem(meeting.id, item.id, { name: 'New name' });
      expect(result).toBe(true);
      expect(meeting.agenda[0].name).toBe('New name');
    });

    it('updates the presenters', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Item', [testUser])!;

      manager.editAgendaItem(meeting.id, item.id, { presenters: [otherUser] });
      expect(meeting.users[asItem(meeting.agenda[0]).presenterIds[0]]).toEqual(otherUser);
    });

    it('replaces a single presenter with multiple', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Item', [testUser])!;

      manager.editAgendaItem(meeting.id, item.id, { presenters: [testUser, otherUser] });
      expect(asItem(meeting.agenda[0]).presenterIds).toEqual([userKey(testUser), userKey(otherUser)]);
    });

    it('clears the presenters when set to []', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Item', [testUser])!;

      const result = manager.editAgendaItem(meeting.id, item.id, { presenters: [] });
      expect(result).toBe(true);
      expect(asItem(meeting.agenda[0]).presenterIds).toEqual([]);
    });

    it('updates the duration', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Item', [testUser], 10)!;

      manager.editAgendaItem(meeting.id, item.id, { durationMinutes: 30 });
      expect(asItem(meeting.agenda[0]).durationMs).toBe(30 * MS_PER_MINUTE);
    });

    it('clears the duration when set to null', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Item', [testUser], 10)!;

      manager.editAgendaItem(meeting.id, item.id, { durationMinutes: null });
      expect(asItem(meeting.agenda[0]).durationMs).toBeUndefined();
    });

    it('leaves unchanged fields alone', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Keep me', [testUser], 15)!;

      manager.editAgendaItem(meeting.id, item.id, { name: 'Changed' });
      expect(meeting.agenda[0].name).toBe('Changed');
      expect(meeting.users[asItem(meeting.agenda[0]).presenterIds[0]]).toEqual(testUser);
      expect(asItem(meeting.agenda[0]).durationMs).toBe(15 * MS_PER_MINUTE);
    });

    it('reflects edits to the current agenda item via the agenda array', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'Current', [testUser]);
      manager.nextAgendaItem(meeting.id, CHAIR);

      const itemId = meeting.current.agendaItemId!;
      manager.editAgendaItem(meeting.id, itemId, { name: 'Updated' });
      const currentItem = meeting.agenda.find((i) => i.id === meeting.current.agendaItemId);
      expect(currentItem!.name).toBe('Updated');
    });

    it('returns false for non-existent item', () => {
      const meeting = manager.create([testUser]);
      expect(manager.editAgendaItem(meeting.id, 'no-such-id', { name: 'X' })).toBe(false);
    });

    it('returns false for non-existent meeting', () => {
      expect(manager.editAgendaItem('no-such-meeting', 'any', { name: 'X' })).toBe(false);
    });
  });

  describe('deleteAgendaItem', () => {
    it('removes an item from the agenda', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'To delete', [testUser])!;

      const deleted = manager.deleteAgendaItem(meeting.id, item.id);
      expect(deleted).toBe(true);
      expect(meeting.agenda).toHaveLength(0);
    });

    it('returns false for non-existent item', () => {
      const meeting = manager.create([testUser]);
      expect(manager.deleteAgendaItem(meeting.id, 'no-such-id')).toBe(false);
    });

    it('returns false for non-existent meeting', () => {
      expect(manager.deleteAgendaItem('no-such-meeting', 'any-id')).toBe(false);
    });

    it('refuses to delete the current agenda item', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'First', [testUser]);
      manager.addAgendaItem(meeting.id, 'Second', [testUser]);
      manager.nextAgendaItem(meeting.id, CHAIR);
      const currentId = meeting.current.agendaItemId;
      expect(currentId).toBeDefined();

      const deleted = manager.deleteAgendaItem(meeting.id, currentId!);
      expect(deleted).toBe(false);
      expect(meeting.current.agendaItemId).toBe(currentId);
      expect(meeting.agenda).toHaveLength(2);
    });

    it('preserves other items when deleting one', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'Keep', [testUser]);
      const toDelete = manager.addAgendaItem(meeting.id, 'Delete', [testUser])!;
      manager.addAgendaItem(meeting.id, 'Also keep', [testUser]);

      manager.deleteAgendaItem(meeting.id, toDelete.id);
      expect(meeting.agenda).toHaveLength(2);
      expect(meeting.agenda[0].name).toBe('Keep');
      expect(meeting.agenda[1].name).toBe('Also keep');
    });
  });

  describe('reorderAgendaItem', () => {
    it('moves an item to the beginning when afterId is null', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'A', [testUser]);
      manager.addAgendaItem(meeting.id, 'B', [testUser]);
      const c = manager.addAgendaItem(meeting.id, 'C', [testUser])!;

      // Move C to the beginning
      const result = manager.reorderAgendaItem(meeting.id, c.id, null);
      expect(result).toBe(true);
      expect(meeting.agenda.map((i) => i.name)).toEqual(['C', 'A', 'B']);
    });

    it('moves an item after another item', () => {
      const meeting = manager.create([testUser]);
      const a = manager.addAgendaItem(meeting.id, 'A', [testUser])!;
      manager.addAgendaItem(meeting.id, 'B', [testUser]);
      const c = manager.addAgendaItem(meeting.id, 'C', [testUser])!;

      // Move A to after C (i.e. to the end)
      const result = manager.reorderAgendaItem(meeting.id, a.id, c.id);
      expect(result).toBe(true);
      expect(meeting.agenda.map((i) => i.name)).toEqual(['B', 'C', 'A']);
    });

    it('moves an item to the middle', () => {
      const meeting = manager.create([testUser]);
      const a = manager.addAgendaItem(meeting.id, 'A', [testUser])!;
      manager.addAgendaItem(meeting.id, 'B', [testUser]);
      const c = manager.addAgendaItem(meeting.id, 'C', [testUser])!;

      // Move C after A (between A and B)
      const result = manager.reorderAgendaItem(meeting.id, c.id, a.id);
      expect(result).toBe(true);
      expect(meeting.agenda.map((i) => i.name)).toEqual(['A', 'C', 'B']);
    });

    it('returns false for non-existent item', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'A', [testUser]);
      expect(manager.reorderAgendaItem(meeting.id, 'no-such-id', null)).toBe(false);
    });

    it('returns false for non-existent afterId', () => {
      const meeting = manager.create([testUser]);
      const a = manager.addAgendaItem(meeting.id, 'A', [testUser])!;
      expect(manager.reorderAgendaItem(meeting.id, a.id, 'no-such-id')).toBe(false);
      // Item should be back in its original position
      expect(meeting.agenda[0].id).toBe(a.id);
    });

    it('returns false for non-existent meeting', () => {
      expect(manager.reorderAgendaItem('no-such-meeting', 'any', null)).toBe(false);
    });
  });

  // -- Meeting flow --

  describe('nextAgendaItem', () => {
    it('starts the meeting by setting the first agenda item', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'First', [testUser]);
      manager.addAgendaItem(meeting.id, 'Second', [testUser]);

      const result = manager.nextAgendaItem(meeting.id, CHAIR);
      expect(result.kind).toBe('advanced');
      expect(result.kind === 'advanced' && result.item.name).toBe('First');
      expect(meeting.agenda.find((i) => i.id === meeting.current.agendaItemId)?.name).toBe('First');
    });

    it('sets the first presenter as the current speaker', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'Proposal', [otherUser]);

      manager.nextAgendaItem(meeting.id, CHAIR);

      expect(meeting.current.speaker).toBeDefined();
      const speaker = meeting.current.speaker!;
      expect(meeting.users[speaker.userId].accountId).toBe(otherUser.accountId);
      expect(speaker.topic).toBe('Introducing: Proposal');
      expect(speaker.type).toBe('topic');
      expect(speaker.source).toBe('agenda');
    });

    it('picks the first presenter from a multi-presenter item as the current speaker', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'Joint', [otherUser, testUser]);

      manager.nextAgendaItem(meeting.id, CHAIR);

      const speaker = meeting.current.speaker!;
      expect(meeting.users[speaker.userId].accountId).toBe(otherUser.accountId);
    });

    it('advances to the next agenda item', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'First', [testUser]);
      manager.addAgendaItem(meeting.id, 'Second', [otherUser]);

      // Start meeting (first item)
      manager.nextAgendaItem(meeting.id, CHAIR);
      expect(meeting.agenda.find((i) => i.id === meeting.current.agendaItemId)?.name).toBe('First');

      // Advance to second item
      const result = manager.nextAgendaItem(meeting.id, CHAIR);
      expect(result.kind === 'advanced' && result.item.name).toBe('Second');
      expect(meeting.agenda.find((i) => i.id === meeting.current.agendaItemId)?.name).toBe('Second');
      const speaker = meeting.current.speaker!;
      expect(meeting.users[speaker.userId].accountId).toBe(otherUser.accountId);
    });

    it('leaves the floor open when the item has no presenters', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Open floor', [])!;

      const result = manager.nextAgendaItem(meeting.id, CHAIR);
      expect(result.kind === 'advanced' && result.item.id).toBe(item.id);
      expect(meeting.current.agendaItemId).toBe(item.id);
      expect(meeting.current.agendaItemStartTime).toBeDefined();
      expect(meeting.current.speaker).toBeUndefined();
      expect(meeting.current.topicSpeakers).toEqual([]);
      expect(meeting.current.topic).toBeUndefined();
      expect(meeting.queue.orderedIds).toHaveLength(0);
      expect(meeting.queue.closed).toBe(false);
    });

    it('transitions to past-final when advancing past the last item', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'Only item', [testUser]);

      manager.nextAgendaItem(meeting.id, CHAIR); // first
      const result = manager.nextAgendaItem(meeting.id, CHAIR); // past the end
      expect(result).toMatchObject({ kind: 'concluded', finished: { name: 'Only item' } });
      // Past-final shape: no current item, but startedAt persists so
      // the UI can distinguish concluded from pre-start. Queue is
      // wiped and reopened.
      expect(meeting.current.agendaItemId).toBeUndefined();
      expect(meeting.current.agendaItemStartTime).toBeUndefined();
      expect(meeting.current.speaker).toBeUndefined();
      expect(meeting.current.topic).toBeUndefined();
      expect(meeting.current.topicSpeakers).toEqual([]);
      expect(meeting.current.startedAt).toBeDefined();
      expect(meeting.queue.orderedIds).toHaveLength(0);
      expect(meeting.queue.closed).toBe(false);
    });

    it('leaves a concluded meeting as it is', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'Only item', [testUser]);
      manager.nextAgendaItem(meeting.id, CHAIR); // start
      manager.nextAgendaItem(meeting.id, CHAIR); // conclude

      expect(manager.nextAgendaItem(meeting.id, CHAIR)).toEqual({ kind: 'none' });
      expect(meeting.current.agendaItemId).toBeUndefined();
    });

    it('returns none for an empty agenda', () => {
      const meeting = manager.create([testUser]);
      expect(manager.nextAgendaItem(meeting.id, CHAIR)).toEqual({ kind: 'none' });
    });

    it('returns none for non-existent meeting', () => {
      expect(manager.nextAgendaItem('no-such-meeting', CHAIR)).toEqual({ kind: 'none' });
    });

    it('stamps startedAt on the first advance and leaves it untouched on later advances', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'First', [testUser]);
      manager.addAgendaItem(meeting.id, 'Second', [testUser]);

      expect(meeting.current.startedAt).toBeUndefined();
      manager.nextAgendaItem(meeting.id, CHAIR);
      const firstStartedAt = meeting.current.startedAt;
      expect(firstStartedAt).toBeDefined();

      manager.nextAgendaItem(meeting.id, CHAIR);
      // Same timestamp — `startedAt` is set once and never overwritten.
      expect(meeting.current.startedAt).toBe(firstStartedAt);
    });

    it('preserves startedAt across the past-final transition', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'Only', [testUser]);

      manager.nextAgendaItem(meeting.id, CHAIR);
      const startedAt = meeting.current.startedAt;
      manager.nextAgendaItem(meeting.id, CHAIR); // concludes
      expect(meeting.current.startedAt).toBe(startedAt);
    });

    it('clears the queue and current topic when advancing', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'First', [testUser]);
      manager.addAgendaItem(meeting.id, 'Second', [testUser]);

      // Start, then simulate some queue state
      manager.nextAgendaItem(meeting.id, CHAIR);
      const otherKey = ensureUser(meeting, otherUser);
      const q1Entry = { id: 'q1', type: 'topic' as const, topic: 'old topic', userId: otherKey };
      meeting.queue.entries['q1'] = q1Entry;
      meeting.queue.orderedIds = ['q1'];
      meeting.current.topic = {
        speakerId: 'q1',
        userId: otherKey,
        topic: 'old topic',
        startTime: new Date().toISOString(),
      };

      // Advance — queue and topic should be cleared
      manager.nextAgendaItem(meeting.id, CHAIR);
      expect(meeting.queue.orderedIds).toHaveLength(0);
      expect(meeting.current.topic).toBeUndefined();
    });

    it.each([
      ['advancing to another item', ['First', 'Second'], 'advanced'],
      ['concluding the meeting', ['First'], 'concluded'],
    ])('closes a running poll when %s, logging it under the item it was about', (_step, names, kind) => {
      const meeting = manager.create([testUser]);
      for (const name of names) manager.addAgendaItem(meeting.id, name, [testUser]);
      manager.nextAgendaItem(meeting.id, CHAIR);
      // Someone else starts the poll, so that the entry shows who closed it.
      const starter = ensureUser(meeting, otherUser);
      manager.startPoll(
        meeting.id,
        [
          { emoji: '👍', label: 'Yes' },
          { emoji: '👎', label: 'No' },
        ],
        starter,
        'Stage 3?',
        true,
      );
      manager.setReaction(meeting.id, meeting.poll!.options[0].id, testUser, true);

      const result = manager.nextAgendaItem(meeting.id, CHAIR);
      expect(result.kind).toBe(kind);
      expect(meeting.poll).toBeUndefined();

      // Anything logged before the item's end is the item's.
      const logged = 'logged' in result ? result.logged : [];
      const types = logged.map((entry) => entry.type);
      expect(types.indexOf('poll-ran')).toBeGreaterThanOrEqual(0);
      expect(types.indexOf('poll-ran')).toBeLessThan(types.indexOf('agenda-item-finished'));
      expect(types.filter((type) => type === 'poll-ran')).toHaveLength(1);
      expect(logged.find((entry) => entry.type === 'poll-ran')).toMatchObject({
        topic: 'Stage 3?',
        startChairId: starter,
        endChairId: CHAIR,
        totalVoters: 1,
        results: [
          { label: 'Yes', count: 1 },
          { label: 'No', count: 0 },
        ],
      });
      // They end together.
      const [ran, finished] = ['poll-ran', 'agenda-item-finished'].map((type) => logged.find((e) => e.type === type)!);
      expect(Date.parse(ran.timestamp) + ('duration' in ran ? ran.duration : NaN)).toBe(Date.parse(finished.timestamp));
    });
  });

  // -- Queue mutations --

  describe('editConclusion', () => {
    let meeting: MeetingState;
    const finishedIds = () =>
      manager.getLog(meeting.id).flatMap((entry) => (entry.type === 'agenda-item-finished' ? [entry.id] : []));
    const conclusions = () => meeting.agenda.map((entry) => asItem(entry).conclusion);
    const edit = (finishedId: string, conclusion: string, latestId = finishedId) =>
      manager.editConclusion(meeting.id, { finishedId, latestId, conclusion }, CHAIR);

    // A meeting on the second of its 3 items.
    beforeEach(() => {
      meeting = manager.create([testUser]);
      for (const name of ['First', 'Second', 'Third']) manager.addAgendaItem(meeting.id, name, []);
      manager.nextAgendaItem(meeting.id, CHAIR);
      manager.nextAgendaItem(meeting.id, CHAIR, 'Freeze in June');
    });

    it('adds the correction to the log, leaves what it corrects there, and changes the agenda item', () => {
      const before = structuredClone(manager.getLog(meeting.id));
      const [first] = finishedIds();
      const result = edit(first, 'Freeze in July');

      const entry = {
        id: expect.any(String),
        type: 'conclusion-edited',
        timestamp: expect.any(String),
        chairId: CHAIR,
        finishedId: first,
        conclusion: 'Freeze in July',
      };
      expect(result).toEqual({ ok: true, item: meeting.agenda[0], logged: [entry] });
      expect(manager.getLog(meeting.id)).toEqual([...before, entry]);
      expect(conclusions()).toEqual(['Freeze in July', undefined, undefined]);
    });

    it('adds a conclusion to an item that finished without one', () => {
      manager.nextAgendaItem(meeting.id, CHAIR);
      expect(edit(finishedIds()[1], 'Stage 3')).toMatchObject({ ok: true, item: { name: 'Second' } });
      expect(conclusions()).toEqual(['Freeze in June', 'Stage 3', undefined]);
    });

    it('removes a conclusion that is emptied, and can put one back', () => {
      const [first] = finishedIds();
      edit(first, '');
      const removal = manager.getLog(meeting.id).at(-1)!;
      expect(removal).toMatchObject({ type: 'conclusion-edited', finishedId: first });
      expect(removal).not.toHaveProperty('conclusion');
      expect(asItem(meeting.agenda[0])).not.toHaveProperty('conclusion');

      expect(edit(first, 'Freeze in July', removal.id)).toMatchObject({ ok: true });
      expect(conclusions()[0]).toBe('Freeze in July');
    });

    it('follows on only from the latest version', () => {
      const [first] = finishedIds();
      edit(first, 'Freeze in July');
      const correction = manager.getLog(meeting.id).at(-1)!;
      const log = [...manager.getLog(meeting.id)];
      expect(edit(first, 'Freeze in August')).toEqual({
        ok: false,
        error: expect.stringMatching(/just changed the conclusion/),
      });
      expect(manager.getLog(meeting.id)).toEqual(log);
      expect(conclusions()[0]).toBe('Freeze in July');

      expect(edit(first, 'Freeze in August', correction.id)).toMatchObject({ ok: true });
      expect(conclusions()[0]).toBe('Freeze in August');
    });

    // A chair whose connection dropped as they saved may well save again.
    it('accepts the text that is already there, whichever version it follows, and logs nothing', () => {
      const [first] = finishedIds();
      edit(first, 'Freeze in July');
      const log = [...manager.getLog(meeting.id)];
      expect(edit(first, 'Freeze in July')).toEqual({ ok: true, item: undefined, logged: [] });
      expect(manager.getLog(meeting.id)).toEqual(log);
    });

    it('refuses an entry that doesn’t end an agenda item', () => {
      const other = manager.getLog(meeting.id).find((entry) => entry.type === 'agenda-item-started')!;
      for (const id of [other.id, 'no-such-entry']) {
        expect(edit(id, 'Stage 4')).toEqual({ ok: false, error: expect.stringMatching(/isn’t in the Log/) });
      }
      expect(
        manager.editConclusion('no-such-meeting', { finishedId: 'a', latestId: 'a', conclusion: '' }, CHAIR),
      ).toEqual({ ok: false, error: expect.any(String) });
    });

    it('changes the agenda only for the last time that an item finished', () => {
      // Back to the first item, after the second.
      manager.reorderAgendaItem(meeting.id, meeting.agenda[0].id, meeting.agenda[1].id);
      manager.nextAgendaItem(meeting.id, CHAIR);
      const [firstTime] = finishedIds();
      const item = asItem(meeting.agenda[1]);
      expect(meeting.current.agendaItemId).toBe(item.id);

      // While it is current again, its only conclusion is still the one from before.
      edit(firstTime, 'Freeze in July');
      expect(item.conclusion).toBe('Freeze in July');

      manager.nextAgendaItem(meeting.id, CHAIR, 'No freeze after all');
      const correction = manager
        .getLog(meeting.id)
        .filter((entry) => entry.type === 'conclusion-edited')
        .at(-1)!;
      expect(edit(firstTime, 'Freeze in August', correction.id)).toMatchObject({
        ok: true,
        item: undefined,
        logged: [{ conclusion: 'Freeze in August' }],
      });
      expect(item.conclusion).toBe('No freeze after all');

      edit(finishedIds().at(-1)!, 'No freeze this year');
      expect(item.conclusion).toBe('No freeze this year');
    });

    it('changes only the log for an item that has left the agenda, or that the log doesn’t identify', () => {
      const [first] = finishedIds();
      const started = manager.getLog(meeting.id).find((entry) => entry.type === 'agenda-item-started')!;
      delete (started as { itemId?: string }).itemId;
      expect(edit(first, 'Freeze in July')).toMatchObject({ ok: true, item: undefined, logged: [{}] });
      expect(conclusions()[0]).toBe('Freeze in June');

      manager.nextAgendaItem(meeting.id, CHAIR, 'Stage 3');
      manager.deleteAgendaItem(meeting.id, meeting.agenda[1].id);
      expect(edit(finishedIds()[1], 'Stage 4')).toMatchObject({ ok: true, item: undefined, logged: [{}] });
    });

    it('is refused, changing nothing, once the log is full', () => {
      const entry = { type: 'meeting-started' as const, timestamp: new Date().toISOString(), chairId: CHAIR };
      while (manager.appendLog(meeting.id, entry));
      expect(edit(finishedIds()[0], 'Freeze in July')).toEqual({
        ok: false,
        error: expect.stringMatching(/Log is full/),
      });
      expect(conclusions()[0]).toBe('Freeze in June');
    });
  });

  describe('addQueueEntry', () => {
    it('adds an entry to an empty queue', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'My topic', otherUser);

      expect(entry).not.toBeNull();
      expect(entry!.type).toBe('topic');
      expect(entry!.topic).toBe('My topic');
      expect(meeting.users[entry!.userId]).toEqual(otherUser);
      expect(meeting.queue.orderedIds).toHaveLength(1);
    });

    it('inserts entries in priority order (question first)', () => {
      const meeting = manager.create([testUser]);

      manager.addQueueEntry(meeting.id, 'topic', 'Low priority', otherUser);
      manager.addQueueEntry(meeting.id, 'question', 'High priority', testUser);

      expect(meeting.queue.entries[meeting.queue.orderedIds[0]].type).toBe('question');
      expect(meeting.queue.entries[meeting.queue.orderedIds[1]].type).toBe('topic');
    });

    it('maintains FIFO within the same type', () => {
      const meeting = manager.create([testUser]);

      manager.addQueueEntry(meeting.id, 'topic', 'First topic', testUser);
      manager.addQueueEntry(meeting.id, 'topic', 'Second topic', otherUser);

      expect(meeting.queue.entries[meeting.queue.orderedIds[0]].topic).toBe('First topic');
      expect(meeting.queue.entries[meeting.queue.orderedIds[1]].topic).toBe('Second topic');
    });

    it('respects full priority ordering', () => {
      const meeting = manager.create([testUser]);

      // Add in reverse priority order
      manager.addQueueEntry(meeting.id, 'topic', 'C', testUser);
      manager.addQueueEntry(meeting.id, 'reply', 'B', testUser);
      manager.addQueueEntry(meeting.id, 'question', 'A', testUser);

      const types = meeting.queue.orderedIds.map((id) => meeting.queue.entries[id].type);
      expect(types).toEqual(['question', 'reply', 'topic']);
    });

    it('inserts between existing types correctly', () => {
      const meeting = manager.create([testUser]);

      manager.addQueueEntry(meeting.id, 'question', 'First', testUser);
      manager.addQueueEntry(meeting.id, 'topic', 'Last', testUser);
      // A reply goes between a question and a topic
      manager.addQueueEntry(meeting.id, 'reply', 'Middle', otherUser);

      const types = meeting.queue.orderedIds.map((id) => meeting.queue.entries[id].type);
      expect(types).toEqual(['question', 'reply', 'topic']);
    });

    it('returns null for non-existent meeting', () => {
      expect(manager.addQueueEntry('no-such-meeting', 'topic', 'X', testUser)).toBeNull();
    });

    // Topics reach the manager already sanitised, so a typed `<EOM>` arrives
    // escaped as `\<EOM>`.
    it('strips a trailing EOM marker and flags the entry', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', '+1 for Stage 1 \\<EOM>', otherUser)!;

      expect(entry.topic).toBe('+1 for Stage 1');
      expect(entry.eom).toBe(true);
    });

    it('strips an <end> wrapper and flags the entry', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', '\\<end> +1 support \\</end>', otherUser)!;

      expect(entry.topic).toBe('+1 support');
      expect(entry.eom).toBe(true);
    });

    it('omits the EOM flag from unmarked entries', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Is EOM a good convention?', otherUser)!;

      expect(entry.topic).toBe('Is EOM a good convention?');
      expect(entry).not.toHaveProperty('eom');
    });
  });

  describe('editQueueEntry', () => {
    it('updates the topic', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Old topic', testUser)!;

      const result = manager.editQueueEntry(meeting.id, entry.id, { topic: 'New Topic' });
      expect(result).toBe(true);
      expect(meeting.queue.entries[meeting.queue.orderedIds[0]].topic).toBe('New Topic');
    });

    it('updates the type', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'My topic', testUser)!;

      manager.editQueueEntry(meeting.id, entry.id, { type: 'question' });
      expect(meeting.queue.entries[meeting.queue.orderedIds[0]].type).toBe('question');
    });

    it('moves a promoted entry up to the end of its new group', () => {
      const meeting = manager.create([testUser]);
      const q = manager.addQueueEntry(meeting.id, 'question', 'Q', testUser)!;
      const r = manager.addQueueEntry(meeting.id, 'reply', 'R', testUser)!;
      const t1 = manager.addQueueEntry(meeting.id, 'topic', 'T1', testUser)!;
      const t2 = manager.addQueueEntry(meeting.id, 'topic', 'T2', testUser)!;

      manager.editQueueEntry(meeting.id, t2.id, { type: 'question' });
      expect(meeting.queue.orderedIds).toEqual([q.id, t2.id, r.id, t1.id]);
      expect(meeting.queue.entries[t2.id].type).toBe('question');
    });

    it('moves a demoted entry down to the start of its new group', () => {
      const meeting = manager.create([testUser]);
      const q1 = manager.addQueueEntry(meeting.id, 'question', 'Q1', testUser)!;
      const q2 = manager.addQueueEntry(meeting.id, 'question', 'Q2', testUser)!;
      const r = manager.addQueueEntry(meeting.id, 'reply', 'R', testUser)!;
      const t = manager.addQueueEntry(meeting.id, 'topic', 'T', testUser)!;

      manager.editQueueEntry(meeting.id, q1.id, { type: 'topic' });
      expect(meeting.queue.orderedIds).toEqual([q2.id, r.id, q1.id, t.id]);
    });

    it('leaves unchanged fields alone', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Keep me', testUser)!;

      manager.editQueueEntry(meeting.id, entry.id, { type: 'question' });
      expect(meeting.queue.entries[meeting.queue.orderedIds[0]].topic).toBe('Keep me');
      expect(meeting.queue.entries[meeting.queue.orderedIds[0]].type).toBe('question');
    });

    it('flags the entry when the new topic ends in an EOM marker', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support', testUser)!;

      manager.editQueueEntry(meeting.id, entry.id, { topic: 'Support (EOM)' });
      expect(entry.topic).toBe('Support');
      expect(entry.eom).toBe(true);
    });

    it('clears the EOM flag when the new topic has no marker', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', testUser)!;

      manager.editQueueEntry(meeting.id, entry.id, { topic: 'Support, and I want to explain why' });
      expect(entry.topic).toBe('Support, and I want to explain why');
      expect(entry).not.toHaveProperty('eom');
    });

    it('keeps the EOM flag when only the type changes', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', testUser)!;

      manager.editQueueEntry(meeting.id, entry.id, { type: 'question' });
      expect(entry.eom).toBe(true);
    });

    it("drops the entry's +1s when its topic text changes", () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', testUser)!;
      manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, true);

      manager.editQueueEntry(meeting.id, entry.id, { topic: 'Strong support (EOM)' });
      expect(entry).not.toHaveProperty('supporters');
    });

    it("keeps the entry's +1s when its topic is saved unchanged", () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', testUser)!;
      manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, true);

      // The inline editor shows an EOM entry's topic followed by " (EOM)",
      // so saving without changes sends this back.
      manager.editQueueEntry(meeting.id, entry.id, { topic: 'Support (EOM)' });
      expect(entry.supporters).toEqual([userKey(otherUser)]);
    });

    it("keeps the entry's +1s when only the type changes", () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', testUser)!;
      manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, true);

      manager.editQueueEntry(meeting.id, entry.id, { type: 'question' });
      expect(entry.supporters).toEqual([userKey(otherUser)]);
    });

    it("drops the entry's +1s when the edit removes its EOM marker", () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', testUser)!;
      manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, true);

      manager.editQueueEntry(meeting.id, entry.id, { topic: 'Support' });
      expect(entry).not.toHaveProperty('eom');
      expect(entry).not.toHaveProperty('supporters');
    });

    it('returns false for non-existent entry', () => {
      const meeting = manager.create([testUser]);
      expect(manager.editQueueEntry(meeting.id, 'no-such-id', { topic: 'X' })).toBe(false);
    });

    it('returns false for non-existent meeting', () => {
      expect(manager.editQueueEntry('no-such-meeting', 'any', { topic: 'X' })).toBe(false);
    });
  });

  describe('queue entry IDs that name something every object inherits', () => {
    // Queue entries are held in a plain object, keyed by ID, and a client can
    // send any ID it likes.
    const inherited = Object.getOwnPropertyNames(Object.prototype);

    // Undo the damage when a test here fails, as it would reach every other test.
    afterEach(() => {
      for (const shared of [Object.prototype, Object] as unknown as Record<string, unknown>[]) {
        for (const field of ['topic', 'type', 'eom', 'supporters']) delete shared[field];
      }
    });

    it.each(inherited)('finds no entry called %s', (id) => {
      const meeting = manager.create([testUser]);
      manager.addQueueEntry(meeting.id, 'topic', 'An ordinary entry', testUser);

      expect(manager.getQueueEntry(meeting.id, id)).toBeUndefined();
      expect(manager.editQueueEntry(meeting.id, id, { topic: 'Planted (EOM)', type: 'question' })).toBe(false);
      expect(manager.setQueueEntrySupport(meeting.id, id, otherUser, true)).toBeNull();
      expect(manager.removeQueueEntry(meeting.id, id)).toBe(false);
      expect(manager.reorderQueueEntry(meeting.id, id, null, 'topic')).toBe(false);

      // Nothing was written to what all objects share.
      expect({}).not.toHaveProperty('topic');
      expect({}).not.toHaveProperty('eom');
    });
  });

  describe('setQueueEntrySupport', () => {
    const carol = githubUser({ id: 3, login: 'carol', name: 'Carol' });

    it("adds a +1 to an EOM entry and records the supporter's user", () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', testUser)!;

      expect(manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, true)).toEqual([userKey(otherUser)]);
      expect(entry.supporters).toEqual([userKey(otherUser)]);
      expect(meeting.users[userKey(otherUser)].handle).toBe('bob');
    });

    it('keeps +1s in the order they were given', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', testUser)!;

      manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, true);
      manager.setQueueEntrySupport(meeting.id, entry.id, carol, true);
      expect(entry.supporters).toEqual([userKey(otherUser), userKey(carol)]);
    });

    it("returns null and changes nothing when the user has already +1'd the entry", () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', testUser)!;
      manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, true);

      expect(manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, true)).toBeNull();
      expect(entry.supporters).toEqual([userKey(otherUser)]);
    });

    it('withdraws a +1, dropping the list once it is empty', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', testUser)!;
      manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, true);
      manager.setQueueEntrySupport(meeting.id, entry.id, carol, true);

      expect(manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, false)).toEqual([userKey(carol)]);
      expect(manager.setQueueEntrySupport(meeting.id, entry.id, carol, false)).toEqual([]);
      expect(entry).not.toHaveProperty('supporters');
    });

    it('returns null when withdrawing a +1 the user never gave', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Support (EOM)', testUser)!;

      expect(manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, false)).toBeNull();
      expect(entry).not.toHaveProperty('supporters');
    });

    it("refuses a +1 on an entry that isn't EOM", () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Something to say', testUser)!;

      expect(manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, true)).toBeNull();
      expect(entry).not.toHaveProperty('supporters');
    });

    it('returns null for a non-existent entry or meeting', () => {
      const meeting = manager.create([testUser]);
      expect(manager.setQueueEntrySupport(meeting.id, 'no-such-id', otherUser, true)).toBeNull();
      expect(manager.setQueueEntrySupport('no-such-meeting', 'any', otherUser, true)).toBeNull();
    });
  });

  describe('removeQueueEntry', () => {
    it('removes an entry from the queue', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Remove me', testUser)!;

      expect(manager.removeQueueEntry(meeting.id, entry.id)).toBe(true);
      expect(meeting.queue.orderedIds).toHaveLength(0);
    });

    it('preserves other entries when removing one', () => {
      const meeting = manager.create([testUser]);
      manager.addQueueEntry(meeting.id, 'topic', 'Keep', testUser);
      const toRemove = manager.addQueueEntry(meeting.id, 'topic', 'Remove', otherUser)!;
      manager.addQueueEntry(meeting.id, 'topic', 'Also keep', testUser);

      manager.removeQueueEntry(meeting.id, toRemove.id);
      expect(meeting.queue.orderedIds).toHaveLength(2);
      expect(meeting.queue.entries[meeting.queue.orderedIds[0]].topic).toBe('Keep');
      expect(meeting.queue.entries[meeting.queue.orderedIds[1]].topic).toBe('Also keep');
    });

    it('returns false for non-existent entry', () => {
      const meeting = manager.create([testUser]);
      expect(manager.removeQueueEntry(meeting.id, 'no-such-id')).toBe(false);
    });

    it('returns false for non-existent meeting', () => {
      expect(manager.removeQueueEntry('no-such-meeting', 'any')).toBe(false);
    });
  });

  describe('abandonEntry', () => {
    it('removes an entry that has yet to be written, but leaves one with a saved topic', () => {
      const meeting = manager.create([testUser]);
      const unwritten = manager.addQueueEntry(meeting.id, 'topic', 'New Topic', testUser, true)!;
      const saved = manager.addQueueEntry(meeting.id, 'topic', 'New Topic', testUser, true)!;
      manager.editQueueEntry(meeting.id, saved.id, { topic: 'Saved' });
      expect(manager.abandonEntry(meeting.id, unwritten.id)).toBe('removed');
      expect(manager.abandonEntry(meeting.id, saved.id)).toBeNull();
      expect(meeting.queue.orderedIds).toEqual([saved.id]);
    });

    it('lets a called entry go on with the default topic, but leaves one with a saved topic as it is', () => {
      const meeting = manager.create([testUser]);
      const unwritten = manager.addQueueEntry(meeting.id, 'topic', 'New Topic', testUser, true)!;
      const saved = manager.addQueueEntry(meeting.id, 'topic', 'Saved', testUser)!;
      manager.nextSpeaker(meeting.id, userKey(testUser));
      expect(meeting.current.speaker).toMatchObject({ id: unwritten.id, pending: true });
      expect(manager.abandonEntry(meeting.id, unwritten.id)).toBe('called');
      expect(meeting.current.speaker).not.toHaveProperty('pending');
      manager.nextSpeaker(meeting.id, userKey(testUser));
      expect(manager.abandonEntry(meeting.id, saved.id)).toBeNull();
      expect(meeting.current.speaker).toMatchObject({ id: saved.id, topic: 'Saved' });
    });
  });

  describe('getQueueEntry', () => {
    it('finds an entry by ID', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', 'Find me', testUser)!;

      expect(manager.getQueueEntry(meeting.id, entry.id)).toBe(entry);
    });

    it('returns undefined for non-existent entry', () => {
      const meeting = manager.create([testUser]);
      expect(manager.getQueueEntry(meeting.id, 'no-such-id')).toBeUndefined();
    });
  });

  describe('nextSpeaker', () => {
    it('pops the first entry and makes them the current speaker', () => {
      const meeting = manager.create([testUser]);
      manager.addQueueEntry(meeting.id, 'topic', 'First', testUser);
      manager.addQueueEntry(meeting.id, 'topic', 'Second', otherUser);

      const speaker = manager.nextSpeaker(meeting.id, CHAIR).speaker;

      expect(speaker).not.toBeNull();
      expect(speaker!.topic).toBe('First');
      expect(meeting.current.speaker?.topic).toBe('First');
      expect(meeting.queue.orderedIds).toHaveLength(1);
      expect(meeting.queue.entries[meeting.queue.orderedIds[0]].topic).toBe('Second');
    });

    it('sets currentTopic when the entry type is "topic"', () => {
      const meeting = manager.create([testUser]);
      manager.addQueueEntry(meeting.id, 'topic', 'New discussion', testUser);

      manager.nextSpeaker(meeting.id, CHAIR);

      expect(meeting.current.topic?.topic).toBe('New discussion');
    });

    it('carries the EOM flag to the current speaker and topic', () => {
      const meeting = manager.create([testUser]);
      manager.addQueueEntry(meeting.id, 'topic', '+1 for Stage 1 (EOM)', testUser);

      const speaker = manager.nextSpeaker(meeting.id, CHAIR).speaker;

      expect(speaker).toMatchObject({ topic: '+1 for Stage 1', eom: true });
      expect(meeting.current.topic).toMatchObject({ topic: '+1 for Stage 1', eom: true });
    });

    it("carries the entry's +1s to the current speaker and topic", () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'topic', '+1 for Stage 1 (EOM)', testUser)!;
      manager.setQueueEntrySupport(meeting.id, entry.id, otherUser, true);

      const speaker = manager.nextSpeaker(meeting.id, CHAIR).speaker;

      expect(speaker!.supporters).toEqual([userKey(otherUser)]);
      expect(meeting.current.topic!.supporters).toEqual([userKey(otherUser)]);
    });

    it('omits +1s from the current speaker and topic of an entry without any', () => {
      const meeting = manager.create([testUser]);
      manager.addQueueEntry(meeting.id, 'topic', '+1 for Stage 1 (EOM)', testUser);

      manager.nextSpeaker(meeting.id, CHAIR);

      expect(meeting.current.speaker).not.toHaveProperty('supporters');
      expect(meeting.current.topic).not.toHaveProperty('supporters');
    });

    it('omits the EOM flag from the current speaker and topic of an unmarked entry', () => {
      const meeting = manager.create([testUser]);
      manager.addQueueEntry(meeting.id, 'topic', 'New discussion', testUser);

      manager.nextSpeaker(meeting.id, CHAIR);

      expect(meeting.current.speaker).not.toHaveProperty('eom');
      expect(meeting.current.topic).not.toHaveProperty('eom');
    });

    it('does not change currentTopic for non-topic types', () => {
      const meeting = manager.create([testUser]);

      // Set an existing topic directly on current
      const testUserKey = ensureUser(meeting, testUser);
      meeting.current.topic = {
        speakerId: 'previous-speaker',
        userId: testUserKey,
        topic: 'Previous topic',
        startTime: new Date().toISOString(),
      };

      manager.addQueueEntry(meeting.id, 'question', 'A question', otherUser);
      manager.nextSpeaker(meeting.id, CHAIR);

      // currentTopic should remain unchanged
      expect(meeting.current.topic?.topic).toBe('Previous topic');
    });

    it('clears the current speaker when queue is empty', () => {
      const meeting = manager.create([testUser]);
      const testUserKey = ensureUser(meeting, testUser);
      meeting.current.speaker = {
        id: 'old',
        type: 'topic',
        topic: 'Done',
        userId: testUserKey,
        source: 'queue',
        startTime: new Date().toISOString(),
      };

      const result = manager.nextSpeaker(meeting.id, CHAIR).speaker;

      expect(result).toBeNull();
      expect(meeting.current.speaker).toBeUndefined();
    });

    it('changes nothing for a non-existent meeting', () => {
      expect(manager.nextSpeaker('no-such-meeting', CHAIR)).toEqual({ speaker: null, logged: [] });
    });
  });

  describe('undoNextSpeaker', () => {
    afterEach(() => void vi.useRealTimers());

    it('logs how long each turn lasted, counting nobody’s speaking time twice', () => {
      vi.useFakeTimers();
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'Item', [testUser]);
      manager.nextAgendaItem(meeting.id, CHAIR);
      manager.addQueueEntry(meeting.id, 'topic', 'Called too early', otherUser);
      const startTime = meeting.current.speaker!.startTime;

      vi.advanceTimersByTime(60_000);
      const { speaker } = manager.nextSpeaker(meeting.id, CHAIR);
      vi.advanceTimersByTime(3_000);
      expect(manager.undoNextSpeaker(meeting.id, speaker!.id, CHAIR)).toMatchObject({ ok: true });
      // The timer on the floor reads as if it had never stopped.
      expect(meeting.current.speaker).toMatchObject({ userId: userKey(testUser), startTime });
      vi.advanceTimersByTime(30_000);
      manager.nextSpeaker(meeting.id, CHAIR);

      const turns = manager.getLog(meeting.id).flatMap((e) => (e.type === 'topic-discussed' ? e.speakers : []));
      expect(turns.map((turn) => [turn.userId, turn.duration])).toEqual([
        [userKey(testUser), 60_000],
        [userKey(otherUser), 3_000],
        [userKey(testUser), 30_000],
      ]);
    });
  });

  describe('reorderQueueEntry', () => {
    it('moves an entry to the beginning when afterId is null', () => {
      const meeting = manager.create([testUser]);
      manager.addQueueEntry(meeting.id, 'topic', 'A', testUser);
      manager.addQueueEntry(meeting.id, 'topic', 'B', testUser);
      const c = manager.addQueueEntry(meeting.id, 'topic', 'C', testUser)!;

      // Move C to the beginning
      const result = manager.reorderQueueEntry(meeting.id, c.id, null, 'topic');
      expect(result).toBe(true);
      expect(meeting.queue.orderedIds.map((id) => meeting.queue.entries[id].topic)).toEqual(['C', 'A', 'B']);
    });

    it('moves an entry after another entry', () => {
      const meeting = manager.create([testUser]);
      const a = manager.addQueueEntry(meeting.id, 'topic', 'A', testUser)!;
      manager.addQueueEntry(meeting.id, 'topic', 'B', testUser);
      const c = manager.addQueueEntry(meeting.id, 'topic', 'C', testUser)!;

      // Move A to after C (to the end)
      const result = manager.reorderQueueEntry(meeting.id, a.id, c.id, 'topic');
      expect(result).toBe(true);
      expect(meeting.queue.orderedIds.map((id) => meeting.queue.entries[id].topic)).toEqual(['B', 'C', 'A']);
    });

    // -- The type the entry takes --

    it('gives the entry the type it is dropped as, which can differ at the same place', () => {
      // [R, T1, T2]: T2 moved to just after R can end the Replies or start
      // the New Topics, depending on which side of the header it was dropped.
      for (const type of ['reply', 'topic'] as const) {
        const meeting = manager.create([testUser]);
        const r = manager.addQueueEntry(meeting.id, 'reply', 'R', testUser)!;
        const t1 = manager.addQueueEntry(meeting.id, 'topic', 'T1', testUser)!;
        const t2 = manager.addQueueEntry(meeting.id, 'topic', 'T2', testUser)!;

        expect(manager.reorderQueueEntry(meeting.id, t2.id, r.id, type)).toBe(true);
        expect(meeting.queue.orderedIds).toEqual([r.id, t2.id, t1.id]);
        expect(meeting.queue.entries[t2.id].type).toBe(type);
      }
    });

    it("refuses a type that doesn't fit where the entry lands, leaving the queue as it was", () => {
      const meeting = manager.create([testUser]);
      const q = manager.addQueueEntry(meeting.id, 'question', 'Q', testUser)!;
      const t = manager.addQueueEntry(meeting.id, 'topic', 'T', testUser)!;

      // A New Topic can't go above a Clarifying Question.
      expect(manager.reorderQueueEntry(meeting.id, t.id, null, 'topic')).toBe(false);
      expect(meeting.queue.orderedIds).toEqual([q.id, t.id]);
      expect(meeting.queue.entries[t.id].type).toBe('topic');
    });

    it('keeps original type when entry is alone in the queue', () => {
      const meeting = manager.create([testUser]);
      const entry = manager.addQueueEntry(meeting.id, 'question', 'Solo', testUser)!;

      // Moving the only entry to the beginning is a no-op but should succeed
      const result = manager.reorderQueueEntry(meeting.id, entry.id, null, 'question');
      expect(result).toBe(true);
      expect(meeting.queue.entries[meeting.queue.orderedIds[0]].type).toBe('question');
    });

    it('returns false for non-existent entry', () => {
      const meeting = manager.create([testUser]);
      manager.addQueueEntry(meeting.id, 'topic', 'A', testUser);
      expect(manager.reorderQueueEntry(meeting.id, 'no-such-id', null, 'topic')).toBe(false);
    });

    it('returns false for non-existent afterId', () => {
      const meeting = manager.create([testUser]);
      const a = manager.addQueueEntry(meeting.id, 'topic', 'A', testUser)!;
      expect(manager.reorderQueueEntry(meeting.id, a.id, 'no-such-id', 'topic')).toBe(false);
      // Entry should be back in its original position
      expect(meeting.queue.orderedIds[0]).toBe(a.id);
    });

    it('returns false for non-existent meeting', () => {
      expect(manager.reorderQueueEntry('no-such-meeting', 'any', null, 'topic')).toBe(false);
    });
  });

  // -- Poll mutations --

  /** Helper: options for poll tests. */
  const samplePollOptions = [
    { emoji: '❤️', label: 'Love' },
    { emoji: '👍', label: 'Like' },
    { emoji: '👀', label: 'Watching' },
  ];

  describe('startPoll', () => {
    it('enables poll with custom options', () => {
      const meeting = manager.create([testUser]);

      const result = manager.startPoll(meeting.id, samplePollOptions, CHAIR, undefined, true);
      expect(result).toBe(true);
      expect(meeting.poll).toBeDefined();
      expect(meeting.poll!.options).toHaveLength(3);
      expect(meeting.poll!.options[0].emoji).toBe('❤️');
      expect(meeting.poll!.options[0].label).toBe('Love');
      // Each option gets a unique ID
      expect(meeting.poll!.options[0].id).toBeDefined();
      expect(meeting.poll!.options[0].id).not.toBe(meeting.poll!.options[1].id);
    });

    it('leaves a running poll and its reactions alone', () => {
      const meeting = manager.create([testUser]);
      manager.startPoll(meeting.id, samplePollOptions, CHAIR, 'Running', true);
      meeting.poll!.reactions = [{ optionId: meeting.poll!.options[0].id, userId: CHAIR }];
      const running = structuredClone(meeting.poll);

      expect(manager.startPoll(meeting.id, samplePollOptions, CHAIR, 'Another', true)).toBe(false);
      expect(meeting.poll).toEqual(running);
    });

    it('returns false for non-existent meeting', () => {
      expect(manager.startPoll('no-such-meeting', samplePollOptions, CHAIR, undefined, true)).toBe(false);
    });
  });

  describe('stopPoll', () => {
    it('disables poll by clearing meeting.poll', () => {
      const meeting = manager.create([testUser]);
      manager.startPoll(meeting.id, samplePollOptions, CHAIR, undefined, true);
      meeting.poll!.reactions = [{ optionId: meeting.poll!.options[0].id, userId: CHAIR }];

      const logged = manager.stopPoll(meeting.id, CHAIR);
      expect(logged).toMatchObject([{ type: 'poll-ran', totalVoters: 1 }]);
      expect(manager.getLog(meeting.id)).toEqual(logged);
      expect(meeting.poll).toBeUndefined();
    });

    it.each([true, false])('logs whether each voter could choose several options (%s)', (multiSelect) => {
      const meeting = manager.create([testUser]);
      manager.startPoll(meeting.id, samplePollOptions, CHAIR, undefined, multiSelect);
      expect(manager.stopPoll(meeting.id, CHAIR)).toMatchObject([{ type: 'poll-ran', multiSelect }]);
    });

    it('logs nothing when there is no poll to stop', () => {
      const meeting = manager.create([testUser]);
      expect(manager.stopPoll(meeting.id, CHAIR)).toEqual([]);
      expect(manager.getLog(meeting.id)).toEqual([]);
      expect(manager.stopPoll('no-such-meeting', CHAIR)).toEqual([]);
    });
  });

  describe('startPoll with requesterId', () => {
    it('stamps requesterId only when provided', () => {
      const meeting = manager.create([testUser]);
      manager.startPoll(meeting.id, samplePollOptions, CHAIR, undefined, true);
      expect('requesterId' in meeting.poll!).toBe(false);
      manager.stopPoll(meeting.id, CHAIR);

      const requester = { ...testUser, accountId: '77', handle: 'asker', name: 'Asker' };
      manager.startPoll(meeting.id, samplePollOptions, CHAIR, 'q', true, userKey(requester));
      expect(meeting.poll!.requesterId).toBe(userKey(requester));
    });
  });

  describe('requestPoll / removePollRequest', () => {
    const asker = { ...testUser, accountId: '77', handle: 'asker', name: 'Asker' };
    const other = { ...testUser, accountId: '78', handle: 'other', name: 'Other' };

    it('records a request with fresh option ids', () => {
      const meeting = manager.create([testUser]);
      const req = manager.requestPoll(meeting.id, samplePollOptions, asker, 'Ship it?', false)!;

      expect(req).toBeDefined();
      expect(meeting.pollRequests).toEqual([req]);
      expect(req.requesterId).toBe(userKey(asker));
      expect(req.topic).toBe('Ship it?');
      expect(req.multiSelect).toBe(false);
      expect(req.options).toHaveLength(3);
      expect(new Set(req.options.map((o) => o.id)).size).toBe(3);
      expect(req.requestedAt).toMatch(/^\d{4}-/);
      // No topic → key omitted (keeps the persisted shape tidy).
      const bare = manager.requestPoll(meeting.id, samplePollOptions, other, undefined, true)!;
      expect('topic' in bare).toBe(false);
      // Poll is not started by a request.
      expect(meeting.poll).toBeUndefined();
    });

    it('keeps one request per user, appending the replacement at the end', () => {
      const meeting = manager.create([testUser]);
      const a1 = manager.requestPoll(meeting.id, samplePollOptions, asker, 'a1', true)!;
      const o1 = manager.requestPoll(meeting.id, samplePollOptions, other, 'o1', true)!;
      const a2 = manager.requestPoll(meeting.id, samplePollOptions, asker, 'a2', true)!;

      expect(meeting.pollRequests!.map((r) => r.id)).toEqual([o1.id, a2.id]);
      expect(meeting.pollRequests!.find((r) => r.id === a1.id)).toBeUndefined();
    });

    it('removePollRequest returns the removed request and drops the key when empty', () => {
      const meeting = manager.create([testUser]);
      const r1 = manager.requestPoll(meeting.id, samplePollOptions, asker, undefined, true)!;
      const r2 = manager.requestPoll(meeting.id, samplePollOptions, other, undefined, true)!;

      expect(manager.removePollRequest(meeting.id, r1.id)).toEqual(r1);
      expect(meeting.pollRequests).toEqual([r2]);
      expect(manager.removePollRequest(meeting.id, r1.id)).toBeNull(); // already gone
      expect(manager.removePollRequest(meeting.id, r2.id)).toEqual(r2);
      expect('pollRequests' in meeting).toBe(false);
      expect(manager.removePollRequest('no-such-meeting', r2.id)).toBeNull();
    });

    it('getPollRequest finds a pending request by id', () => {
      const meeting = manager.create([testUser]);
      const r1 = manager.requestPoll(meeting.id, samplePollOptions, asker, undefined, true)!;
      expect(manager.getPollRequest(meeting.id, r1.id)).toEqual(r1);
      expect(manager.getPollRequest(meeting.id, 'nope')).toBeUndefined();
    });

    it('nextAgendaItem clears pending requests on advance and on conclude', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'First', []);
      manager.addAgendaItem(meeting.id, 'Second', []);
      manager.nextAgendaItem(meeting.id, CHAIR);

      manager.requestPoll(meeting.id, samplePollOptions, asker, undefined, true);
      expect(manager.nextAgendaItem(meeting.id, CHAIR).kind).toBe('advanced');
      expect('pollRequests' in meeting).toBe(false);

      manager.requestPoll(meeting.id, samplePollOptions, asker, undefined, true);
      expect(manager.nextAgendaItem(meeting.id, CHAIR).kind).toBe('concluded');
      expect('pollRequests' in meeting).toBe(false);
    });

    it('returns null for a non-existent meeting', () => {
      expect(manager.requestPoll('no-such-meeting', samplePollOptions, asker, undefined, true)).toBeNull();
    });
  });

  describe('points of order', () => {
    const raiser = githubUser({ id: 77, login: 'raiser', name: 'Raiser', organisation: '' });
    const other = githubUser({ id: 78, login: 'other', name: 'Other', organisation: '' });

    it('puts each after those already up, and records its raiser', () => {
      const meeting = manager.create([testUser]);
      const first = manager.raisePointOfOrder(meeting.id, raiser, 'No sound')!;
      const second = manager.raisePointOfOrder(meeting.id, testUser, 'No video')!;

      expect(meeting.pointsOfOrder).toEqual([first, second]);
      expect(first).toEqual({
        id: expect.any(String),
        userId: userKey(raiser),
        reason: 'No sound',
        raisedAt: expect.stringMatching(/^\d{4}-/),
      });
      expect(meeting.users[userKey(raiser)].handle).toBe('raiser');
      // Never anything to do with the queue.
      expect(meeting.queue.orderedIds).toEqual([]);
    });

    it('is pending, under the default reason, until it is given one', () => {
      const meeting = manager.create([testUser]);
      const { id } = manager.raisePointOfOrder(meeting.id, raiser)!;
      expect(manager.getPointOfOrder(meeting.id, id)).toMatchObject({ reason: 'Point of Order', pending: true });

      manager.editPointOfOrder(meeting.id, id, 'No sound');
      expect(manager.getPointOfOrder(meeting.id, id)).toMatchObject({ reason: 'No sound' });
      expect(manager.getPointOfOrder(meeting.id, id)).not.toHaveProperty('pending');
    });

    it('drops an EOM marker, which means nothing on one', () => {
      const meeting = manager.create([testUser]);
      const { id, reason } = manager.raisePointOfOrder(meeting.id, raiser, 'No sound (EOM)')!;
      expect(reason).toBe('No sound');
      manager.editPointOfOrder(meeting.id, id, 'Still no sound <EOM>');
      expect(manager.getPointOfOrder(meeting.id, id)!.reason).toBe('Still no sound');
      expect(manager.getPointOfOrder(meeting.id, id)).not.toHaveProperty('eom');
    });

    it('keeps its +1s when saved as it was, and drops them once it is reworded', () => {
      const meeting = manager.create([testUser]);
      const { id } = manager.raisePointOfOrder(meeting.id, raiser, 'No sound')!;
      expect(manager.setPointOfOrderSupport(meeting.id, id, other, true)).toEqual([userKey(other)]);
      expect(manager.setPointOfOrderSupport(meeting.id, id, testUser, true)).toEqual([
        userKey(other),
        userKey(testUser),
      ]);
      expect(meeting.users[userKey(other)].handle).toBe('other');
      // Already as asked.
      expect(manager.setPointOfOrderSupport(meeting.id, id, testUser, true)).toBeNull();

      manager.editPointOfOrder(meeting.id, id, 'No sound');
      expect(manager.getPointOfOrder(meeting.id, id)!.supporters).toHaveLength(2);
      manager.editPointOfOrder(meeting.id, id, 'No sound at all');
      expect(manager.getPointOfOrder(meeting.id, id)).not.toHaveProperty('supporters');
    });

    it('holds no empty list of +1s once the last is withdrawn', () => {
      const meeting = manager.create([testUser]);
      const { id } = manager.raisePointOfOrder(meeting.id, raiser, 'No sound')!;
      manager.setPointOfOrderSupport(meeting.id, id, other, true);
      expect(manager.setPointOfOrderSupport(meeting.id, id, other, false)).toEqual([]);
      expect(manager.getPointOfOrder(meeting.id, id)).not.toHaveProperty('supporters');
      expect(manager.setPointOfOrderSupport(meeting.id, id, other, false)).toBeNull();
    });

    it('drops the key with the last of them', () => {
      const meeting = manager.create([testUser]);
      const first = manager.raisePointOfOrder(meeting.id, raiser, 'No sound')!;
      const second = manager.raisePointOfOrder(meeting.id, other, 'No video')!;

      expect(manager.removePointOfOrder(meeting.id, first.id)).toBe(true);
      expect(meeting.pointsOfOrder).toEqual([second]);
      expect(manager.removePointOfOrder(meeting.id, first.id)).toBe(false);
      expect(manager.removePointOfOrder(meeting.id, second.id)).toBe(true);
      expect(meeting).not.toHaveProperty('pointsOfOrder');
    });

    it('does nothing for a meeting or a point of order that isn’t there', () => {
      const meeting = manager.create([testUser]);
      expect(manager.raisePointOfOrder('no-such-meeting', raiser)).toBeNull();
      expect(manager.getPointOfOrder(meeting.id, 'nope')).toBeUndefined();
      expect(manager.editPointOfOrder(meeting.id, 'nope', 'No sound')).toBeNull();
      expect(manager.setPointOfOrderSupport(meeting.id, 'nope', other, true)).toBeNull();
      expect(manager.removePointOfOrder(meeting.id, 'nope')).toBe(false);
    });
  });

  // A Point of Order used to be a type of queue entry.
  describe('restoring a meeting saved while points of order were queued', () => {
    const raiser = githubUser({ id: 77, login: 'raiser', name: 'Raiser', organisation: '' });
    const other = githubUser({ id: 78, login: 'other', name: 'Other', organisation: '' });
    const RAISER = userKey(raiser);
    const OTHER = userKey(other);
    const calledAt = new Date(Date.now() - 60_000).toISOString();

    /**
     * A meeting under way, as it would have been saved with `entries` queued,
     * `speaker` on the floor, and `pointsOfOrder` already up.
     */
    async function restoreWith(entries: object[], speaker?: object, pointsOfOrder?: object[]) {
      const store = new InMemoryStore();
      const before = manager.create([testUser, raiser, other]);
      manager.addAgendaItem(before.id, 'Item', []);
      manager.nextAgendaItem(before.id, CHAIR);
      const ids = entries.map((_, index) => `e${index}`);
      await store.save({
        ...before,
        queue: {
          entries: Object.fromEntries(entries.map((entry, index) => [ids[index], { id: ids[index], ...entry }])),
          orderedIds: ids,
          closed: false,
        },
        current: { ...before.current, ...(speaker && { speaker }) },
        ...(pointsOfOrder && { pointsOfOrder }),
      } as unknown as MeetingState);
      const mgr = new MeetingManager(store);
      await mgr.restore();
      return { meeting: mgr.get(before.id)!, store, mgr };
    }

    it('takes them out of the queue, keeping their +1s, and leaves the rest of it as it was', async () => {
      const { meeting, mgr, store } = await restoreWith([
        { type: 'point-of-order', topic: 'No sound', userId: RAISER, eom: true, supporters: [OTHER] },
        { type: 'point-of-order', topic: 'Point of Order', userId: OTHER, pending: true },
        { type: 'topic', topic: 'A topic', userId: OTHER },
      ]);

      expect(meeting.pointsOfOrder).toEqual([
        { id: 'e0', userId: RAISER, reason: 'No sound', raisedAt: expect.any(String), supporters: [OTHER] },
        // Still being written, by somebody who has yet to connect again.
        {
          ...{ id: 'e1', userId: OTHER, reason: 'Point of Order', raisedAt: expect.any(String) },
          ...{ pending: true, disconnected: true },
        },
      ]);
      expect(meeting.queue.orderedIds).toEqual(['e2']);
      expect(Object.keys(meeting.queue.entries)).toEqual(['e2']);

      // Saved as it now is.
      await mgr.flush();
      const [saved] = await store.loadAll();
      expect(saved.pointsOfOrder).toEqual(meeting.pointsOfOrder);
      expect(saved.queue.orderedIds).toEqual(['e2']);
    });

    it('keeps one that had been called first in line, and leaves nobody with the floor', async () => {
      const { meeting } = await restoreWith([{ type: 'point-of-order', topic: 'No video', userId: OTHER }], {
        id: 'called',
        type: 'point-of-order',
        topic: 'No sound',
        userId: RAISER,
        source: 'queue',
        startTime: calledAt,
      });
      expect(meeting.pointsOfOrder).toEqual([
        { id: 'called', userId: RAISER, reason: 'No sound', raisedAt: calledAt },
        { id: 'e0', userId: OTHER, reason: 'No video', raisedAt: expect.any(String) },
      ]);
      expect(meeting.current).not.toHaveProperty('speaker');
      expect(meeting.current.agendaItemId).toBeDefined();
    });

    it('keeps only the first of each person’s, as nobody may have more', async () => {
      const { meeting } = await restoreWith([
        { type: 'point-of-order', topic: 'No sound', userId: RAISER },
        { type: 'point-of-order', topic: 'Still no sound', userId: RAISER },
      ]);
      expect(meeting.pointsOfOrder?.map((p) => p.reason)).toEqual(['No sound']);
      expect(meeting.queue.orderedIds).toEqual([]);
    });

    // As once the server has been rolled back to a version that queued them, which
    // saves what it doesn't know of as it was, and then brought forward again.
    it('adds them to those already up, whose raisers may have no more', async () => {
      const up = { id: 'up', userId: RAISER, reason: 'No sound', raisedAt: calledAt, supporters: [OTHER] };
      const { meeting } = await restoreWith(
        [
          { type: 'point-of-order', topic: 'Still no sound', userId: RAISER },
          { type: 'point-of-order', topic: 'No video', userId: OTHER },
        ],
        undefined,
        [up],
      );
      expect(meeting.pointsOfOrder).toEqual([
        up,
        { id: 'e1', userId: OTHER, reason: 'No video', raisedAt: expect.any(String) },
      ]);
      expect(meeting.queue.orderedIds).toEqual([]);
    });

    it('changes nothing in a meeting without any', async () => {
      const { meeting } = await restoreWith([{ type: 'topic', topic: 'A topic', userId: OTHER }], {
        ...{ id: 'called', type: 'topic', topic: 'Called', userId: RAISER, source: 'queue', startTime: calledAt },
      });
      expect(meeting).not.toHaveProperty('pointsOfOrder');
      expect(meeting.queue.orderedIds).toEqual(['e0']);
      expect(meeting.current.speaker?.id).toBe('called');
    });
  });

  describe('setReaction', () => {
    it('adds a reaction when the user has not reacted to this option', () => {
      const meeting = manager.create([testUser]);
      manager.startPoll(meeting.id, samplePollOptions, CHAIR, undefined, true);
      const optionId = meeting.poll!.options[0].id;

      const result = manager.setReaction(meeting.id, optionId, testUser, true);
      expect(result).toBe(true);
      expect(meeting.poll!.reactions).toHaveLength(1);
      expect(meeting.poll!.reactions[0].optionId).toBe(optionId);
      expect(meeting.users[meeting.poll!.reactions[0].userId].handle).toBe('alice');
    });

    it('withdraws a reaction, and says whether anything changed', () => {
      const meeting = manager.create([testUser]);
      manager.startPoll(meeting.id, samplePollOptions, CHAIR, undefined, true);
      const optionId = meeting.poll!.options[0].id;

      expect(manager.setReaction(meeting.id, optionId, testUser, false)).toBe(false);
      expect(manager.setReaction(meeting.id, optionId, testUser, true)).toBe(true);
      expect(manager.setReaction(meeting.id, optionId, testUser, true)).toBe(false);
      expect(meeting.poll!.reactions).toHaveLength(1);
      expect(manager.setReaction(meeting.id, optionId, testUser, false)).toBe(true);
      expect(meeting.poll!.reactions).toHaveLength(0);
    });

    it('allows multiple different options from the same user in multi-select mode', () => {
      const meeting = manager.create([testUser]);
      manager.startPoll(meeting.id, samplePollOptions, CHAIR, undefined, true);

      manager.setReaction(meeting.id, meeting.poll!.options[0].id, testUser, true);
      manager.setReaction(meeting.id, meeting.poll!.options[1].id, testUser, true);
      expect(meeting.poll!.reactions).toHaveLength(2);
    });

    it('allows different users to react to the same option', () => {
      const meeting = manager.create([testUser]);
      manager.startPoll(meeting.id, samplePollOptions, CHAIR, undefined, true);
      const optionId = meeting.poll!.options[0].id;

      manager.setReaction(meeting.id, optionId, testUser, true);
      manager.setReaction(meeting.id, optionId, otherUser, true);
      expect(meeting.poll!.reactions).toHaveLength(2);
    });

    it('returns false when poll is not active', () => {
      const meeting = manager.create([testUser]);
      expect(manager.setReaction(meeting.id, 'any-id', testUser, true)).toBe(false);
    });

    it('returns false for an invalid option ID', () => {
      const meeting = manager.create([testUser]);
      manager.startPoll(meeting.id, samplePollOptions, CHAIR, undefined, true);
      expect(manager.setReaction(meeting.id, 'invalid-option', testUser, true)).toBe(false);
    });

    it('returns false for non-existent meeting', () => {
      expect(manager.setReaction('no-such-meeting', 'any', testUser, true)).toBe(false);
    });

    it('in single-select mode, removes previous reaction when selecting a new option', () => {
      const meeting = manager.create([testUser]);
      manager.startPoll(
        meeting.id,
        [
          { emoji: '👍', label: 'Yes' },
          { emoji: '👎', label: 'No' },
        ],
        CHAIR,
        undefined,
        false,
      );

      const opt1 = meeting.poll!.options[0].id;
      const opt2 = meeting.poll!.options[1].id;

      manager.setReaction(meeting.id, opt1, testUser, true);
      expect(meeting.poll!.reactions).toHaveLength(1);
      expect(meeting.poll!.reactions[0].optionId).toBe(opt1);

      // Select a different option — should replace, not add
      manager.setReaction(meeting.id, opt2, testUser, true);
      expect(meeting.poll!.reactions).toHaveLength(1);
      expect(meeting.poll!.reactions[0].optionId).toBe(opt2);
    });

    it('in multi-select mode, allows multiple reactions from the same user', () => {
      const meeting = manager.create([testUser]);
      manager.startPoll(
        meeting.id,
        [
          { emoji: '👍', label: 'Yes' },
          { emoji: '👎', label: 'No' },
        ],
        CHAIR,
        undefined,
        true,
      );

      manager.setReaction(meeting.id, meeting.poll!.options[0].id, testUser, true);
      manager.setReaction(meeting.id, meeting.poll!.options[1].id, testUser, true);
      expect(meeting.poll!.reactions).toHaveLength(2);
    });
  });

  // -- Sessions --

  describe('addSession', () => {
    it('appends a session entry with kind session and a unique id', () => {
      const meeting = manager.create([testUser]);
      const first = manager.addSession(meeting.id, 'Morning', 90)!;
      const second = manager.addSession(meeting.id, 'Afternoon', 60)!;

      expect(meeting.agenda).toHaveLength(2);
      expect(meeting.agenda[0]).toMatchObject({ kind: 'session', name: 'Morning', capacity: 90 });
      expect(meeting.agenda[1]).toMatchObject({ kind: 'session', name: 'Afternoon', capacity: 60 });
      expect(first.id).not.toBe(second.id);
    });

    it('returns null for non-existent meeting', () => {
      expect(manager.addSession('no-such-meeting', 'x', 10)).toBeNull();
    });

    it('inserts at the start when afterId is null, and after the entry afterId names otherwise', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Item', [testUser])!;
      manager.addAgendaItem(meeting.id, 'Last', [testUser]);

      manager.addSession(meeting.id, 'Morning', 90, null);
      manager.addSession(meeting.id, 'Afternoon', 60, item.id);

      expect(meeting.agenda.map((e) => e.name)).toEqual(['Morning', 'Item', 'Afternoon', 'Last']);
    });

    it('refuses an afterId that names no entry', () => {
      const meeting = manager.create([testUser]);

      expect(manager.addSession(meeting.id, 'Morning', 90, 'no-such-entry')).toBeNull();
      expect(meeting.agenda).toHaveLength(0);
    });
  });

  describe('editSession', () => {
    it('updates name and capacity', () => {
      const meeting = manager.create([testUser]);
      const session = manager.addSession(meeting.id, 'Old', 30)!;

      const ok = manager.editSession(meeting.id, session.id, { name: 'New', capacity: 60 });
      expect(ok).toBe(true);
      const updated = meeting.agenda[0];
      expect(updated).toMatchObject({ kind: 'session', name: 'New', capacity: 60 });
    });

    it('does not match an agenda item id', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Item', [testUser])!;

      // Even though ids are in the same space, editSession refuses
      // to touch an agenda item.
      const ok = manager.editSession(meeting.id, item.id, { name: 'hijacked' });
      expect(ok).toBe(false);
      expect(asItem(meeting.agenda[0]).name).toBe('Item');
    });
  });

  describe('deleteSession', () => {
    it('removes the session but leaves adjacent items intact', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'Before', [testUser]);
      const session = manager.addSession(meeting.id, 'Block', 30)!;
      manager.addAgendaItem(meeting.id, 'After', [testUser]);

      expect(meeting.agenda).toHaveLength(3);
      const ok = manager.deleteSession(meeting.id, session.id);
      expect(ok).toBe(true);
      expect(meeting.agenda).toHaveLength(2);
      expect(asItem(meeting.agenda[0]).name).toBe('Before');
      expect(asItem(meeting.agenda[1]).name).toBe('After');
    });

    it('does not match an agenda item id', () => {
      const meeting = manager.create([testUser]);
      const item = manager.addAgendaItem(meeting.id, 'Item', [testUser])!;
      expect(manager.deleteSession(meeting.id, item.id)).toBe(false);
      expect(meeting.agenda).toHaveLength(1);
    });
  });

  describe('deleteAgendaItem (with sessions interleaved)', () => {
    it('does not delete a session when passed a session id', () => {
      const meeting = manager.create([testUser]);
      const session = manager.addSession(meeting.id, 'Block', 30)!;
      expect(manager.deleteAgendaItem(meeting.id, session.id)).toBe(false);
      expect(meeting.agenda).toHaveLength(1);
    });
  });

  describe('reorderAgendaItem (sessions)', () => {
    it('moves a session entry via the shared reorder protocol', () => {
      const meeting = manager.create([testUser]);
      const a = manager.addAgendaItem(meeting.id, 'A', [testUser])!;
      const session = manager.addSession(meeting.id, 'Block', 30)!;
      const b = manager.addAgendaItem(meeting.id, 'B', [testUser])!;

      // Move session to the beginning
      expect(manager.reorderAgendaItem(meeting.id, session.id, null)).toBe(true);
      expect(meeting.agenda.map((e) => e.id)).toEqual([session.id, a.id, b.id]);
    });
  });

  // -- Pausing between sessions --

  describe('a pause between sessions', () => {
    const START = new Date('2026-01-01T11:00:00.000Z');
    const LUNCH = new Date('2026-01-01T12:00:00.000Z');
    const RETURN = new Date('2026-01-01T13:00:00.000Z');

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(START);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A meeting on the last item of its morning, with an afternoon of 2 items to come. */
    function beforeLunch(mgr = manager) {
      const meeting = mgr.create([testUser]);
      const morning = mgr.addSession(meeting.id, 'Morning', 60)!;
      const a = mgr.addAgendaItem(meeting.id, 'A', [testUser])!;
      const b = mgr.addAgendaItem(meeting.id, 'B', [testUser])!;
      const afternoon = mgr.addSession(meeting.id, 'Afternoon', 60)!;
      const c = mgr.addAgendaItem(meeting.id, 'C', [otherUser])!;
      const d = mgr.addAgendaItem(meeting.id, 'D', [testUser])!;
      mgr.nextAgendaItem(meeting.id, CHAIR);
      mgr.nextAgendaItem(meeting.id, CHAIR);
      expect(meeting.current.agendaItemId).toBe(b.id);
      return { meeting, morning, a, b, afternoon, c, d };
    }

    /** The same meeting, paused for lunch. */
    function atLunch(mgr = manager) {
      const before = beforeLunch(mgr);
      vi.setSystemTime(LUNCH);
      expect(mgr.nextAgendaItem(before.meeting.id, CHAIR).kind).toBe('paused');
      return before;
    }

    /** Resume the meeting, returning the name of the item that starts. */
    function resume(meeting: MeetingState): string {
      vi.setSystemTime(RETURN);
      const result = manager.nextAgendaItem(meeting.id, CHAIR);
      if (result.kind !== 'advanced') throw new Error(`expected an item to start, but got "${result.kind}"`);
      return result.item.name;
    }

    it('begins when a session’s last item ends, with nobody speaking and nothing queued', () => {
      const { meeting, b } = beforeLunch();
      manager.addQueueEntry(meeting.id, 'topic', 'Too late', otherUser);
      manager.setQueueClosed(meeting.id, true);
      manager.startPoll(meeting.id, [{ emoji: '👍', label: 'Yes' }], CHAIR, undefined, true);
      vi.setSystemTime(LUNCH);

      const result = manager.nextAgendaItem(meeting.id, CHAIR, 'Agreed');
      expect(result).toMatchObject({
        kind: 'paused',
        finished: { id: b.id, conclusion: 'Agreed', durationMs: 3_600_000 },
      });
      expect(meeting.current).toEqual({
        topicSpeakers: [],
        startedAt: START.toISOString(),
        paused: { afterId: b.id, since: LUNCH.toISOString() },
      });
      expect(meeting.queue).toEqual({ entries: {}, orderedIds: [], closed: false });
      expect(meeting.poll).toBeUndefined();
    });

    it('ends with the next session’s first item starting afresh', () => {
      const { meeting, c } = atLunch();

      expect(resume(meeting)).toBe('C');
      expect(meeting.current).toMatchObject({
        agendaItemId: c.id,
        agendaItemStartTime: RETURN.toISOString(),
        startedAt: START.toISOString(),
        speaker: { userId: userKey(otherUser), startTime: RETURN.toISOString() },
      });
      expect(meeting.current.paused).toBeUndefined();
      // Their last item still concludes it.
      expect(manager.nextAgendaItem(meeting.id, CHAIR).kind).toBe('advanced');
      expect(manager.nextAgendaItem(meeting.id, CHAIR).kind).toBe('concluded');
    });

    it('is not logged', () => {
      const { meeting, b, c } = atLunch();
      resume(meeting);
      expect(manager.getLog(meeting.id).slice(-3)).toMatchObject([
        { type: 'topic-discussed' },
        { type: 'agenda-item-finished', itemName: b.name, timestamp: LUNCH.toISOString() },
        { type: 'agenda-item-started', itemName: c.name, timestamp: RETURN.toISOString() },
      ]);
    });

    it('does not come after an item above the first session, or on an agenda without sessions', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'A', [testUser]);
      manager.addAgendaItem(meeting.id, 'B', [testUser]);
      manager.addSession(meeting.id, 'Morning', 60);
      manager.addAgendaItem(meeting.id, 'C', [testUser]);

      const kinds = Array.from({ length: 4 }, () => manager.nextAgendaItem(meeting.id, CHAIR).kind);
      expect(kinds).toEqual(['advanced', 'advanced', 'advanced', 'concluded']);
    });

    it('rules out undoing the last Next speaker', () => {
      const { meeting } = beforeLunch();
      manager.addQueueEntry(meeting.id, 'topic', 'Mine', otherUser);
      manager.nextSpeaker(meeting.id, CHAIR);
      manager.nextAgendaItem(meeting.id, CHAIR);
      expect(manager.undoNextSpeaker(meeting.id, null, CHAIR).ok).toBe(false);
      expect(meeting.current.paused).toBeDefined();
    });

    it('starts no item that is added during it, and resumes with whichever comes next', () => {
      const { meeting, b } = atLunch();
      manager.addAgendaItem(meeting.id, 'Last', [testUser]);
      expect(meeting.current.agendaItemId).toBeUndefined();
      manager.addAgendaItem(meeting.id, 'More of the morning', [testUser], undefined, b.id);
      expect(meeting.current.agendaItemId).toBeUndefined();

      expect(resume(meeting)).toBe('More of the morning');
    });

    it('resumes after the same place once the item it stopped at is put off until later', () => {
      const { meeting, b, c } = atLunch();
      manager.reorderAgendaItem(meeting.id, b.id, c.id);
      expect(resume(meeting)).toBe('C');
      manager.nextAgendaItem(meeting.id, CHAIR);
      expect(meeting.current.agendaItemId).toBe(b.id);
    });

    it('resumes after the same place once that item is moved among those that have finished', () => {
      const { meeting, morning, b } = atLunch();
      manager.reorderAgendaItem(meeting.id, b.id, morning.id);
      expect(resume(meeting)).toBe('C');
    });

    it('doesn’t resume with a finished item that is moved to the end of the session that has ended', () => {
      const { meeting, a, b } = atLunch();
      manager.reorderAgendaItem(meeting.id, a.id, b.id);
      expect(resume(meeting)).toBe('C');
    });

    it('resumes after the same place once that item is moved to where it already is', () => {
      const { meeting, a, b } = atLunch();
      manager.reorderAgendaItem(meeting.id, b.id, a.id);
      expect(meeting.current.paused?.afterId).toBe(b.id);
      expect(resume(meeting)).toBe('C');
    });

    it('leaves the place alone when a move of that item is refused', () => {
      const { meeting, b } = atLunch();
      expect(manager.reorderAgendaItem(meeting.id, b.id, 'no-such-id')).toBe(false);
      expect(meeting.current.paused?.afterId).toBe(b.id);
    });

    it('resumes after the same place once everything before it is deleted', () => {
      const { meeting, morning, a, b } = atLunch();
      manager.deleteAgendaItem(meeting.id, b.id);
      manager.deleteAgendaItem(meeting.id, a.id);
      expect(meeting.current.paused?.afterId).toBe(morning.id);
      manager.deleteSession(meeting.id, morning.id);
      expect(meeting.current.paused?.afterId).toBeNull();
      expect(resume(meeting)).toBe('C');
    });

    it('can end with the meeting concluding, if nothing is left to resume with', () => {
      const { meeting, c, d } = atLunch();
      manager.deleteAgendaItem(meeting.id, c.id);
      manager.deleteAgendaItem(meeting.id, d.id);
      expect(meeting.current.paused).toBeDefined();

      const result = manager.nextAgendaItem(meeting.id, CHAIR);
      expect(result).toEqual({ kind: 'concluded', finished: undefined, logged: [] });
      expect(meeting.current).toEqual({ topicSpeakers: [], startedAt: START.toISOString() });
    });

    it('drops the requests for a poll about the item that ended', () => {
      const { meeting } = beforeLunch();
      manager.requestPoll(meeting.id, samplePollOptions, otherUser, undefined, true);
      manager.nextAgendaItem(meeting.id, CHAIR);
      expect(meeting.current.paused).toBeDefined();
      expect(meeting).not.toHaveProperty('pollRequests');
    });

    it('survives a restart', async () => {
      const store = new InMemoryStore();
      const before = new MeetingManager(store);
      const { meeting } = atLunch(before);
      await before.syncOne(meeting.id);

      const after = new MeetingManager(store);
      await after.restore();
      expect(after.get(meeting.id)).toEqual(meeting);
    });

    // An older server keeps the pause as it found it, whatever it does to the agenda.
    it.each<[string, (agenda: AgendaEntry[]) => AgendaEntry[], string]>([
      ['deletes the item it paused after', ([morning, a, , ...rest]) => [morning, a, ...rest], 'A'],
      ['puts that item off until last', ([morning, a, b, ...rest]) => [morning, a, ...rest, b], 'A'],
      ['deletes everything before its place', ([, , , ...rest]) => rest, 'top'],
      ['deletes the item that comes next', ([morning, a, b, afternoon, , d]) => [morning, a, b, afternoon, d], 'B'],
      ['deletes the entry that comes next', ([morning, a, b, , ...rest]) => [morning, a, b, ...rest], 'B'],
    ])('keeps its place if a server from before meetings could pause %s', async (_, change, place) => {
      const store = new InMemoryStore();
      const before = new MeetingManager(store);
      const { meeting } = atLunch(before);
      await before.syncOne(meeting.id);
      const saved = (await store.load(meeting.id))!;
      await store.save({ ...saved, agenda: change(saved.agenda) });

      const after = new MeetingManager(store);
      await after.restore();
      const restored = after.get(meeting.id)!;
      const afterId = restored.agenda.find(({ name }) => name === place)?.id ?? null;
      expect(restored.current.paused).toEqual({ ...meeting.current.paused, afterId });
    });

    it('keeps its place at the end of the agenda in the same way', async () => {
      const store = new InMemoryStore();
      const before = new MeetingManager(store);
      const { meeting, a, b, c, d, afternoon } = atLunch(before);
      for (const { id } of [c, d]) before.deleteAgendaItem(meeting.id, id);
      before.deleteSession(meeting.id, afternoon.id);
      await before.syncOne(meeting.id);
      const saved = (await store.load(meeting.id))!;
      await store.save({ ...saved, agenda: saved.agenda.filter(({ id }) => id !== b.id) });

      const after = new MeetingManager(store);
      await after.restore();
      expect(after.get(meeting.id)!.current.paused?.afterId).toBe(a.id);
    });
  });

  describe('adding to a concluded meeting', () => {
    const START = new Date('2026-01-01T11:00:00.000Z');
    const END = new Date('2026-01-01T17:00:00.000Z');
    const NEXT_DAY = new Date('2026-01-02T09:00:00.000Z');

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(START);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A meeting whose 2 items, both in 1 session, finished the day before. */
    function dayAfter() {
      const meeting = manager.create([testUser]);
      const session = manager.addSession(meeting.id, 'Closing', 60)!;
      const a = manager.addAgendaItem(meeting.id, 'A', [testUser])!;
      const b = manager.addAgendaItem(meeting.id, 'B', [testUser])!;
      manager.nextAgendaItem(meeting.id, CHAIR);
      manager.nextAgendaItem(meeting.id, CHAIR);
      vi.setSystemTime(END);
      expect(manager.nextAgendaItem(meeting.id, CHAIR).kind).toBe('concluded');
      vi.setSystemTime(NEXT_DAY);
      return { meeting, session, a, b, concluded: meeting.current };
    }

    it('pauses it, from when its last item ended, rather than starting the new item', () => {
      const { meeting, b } = dayAfter();
      const logged = [...manager.getLog(meeting.id)];

      manager.addAgendaItem(meeting.id, 'One more thing', [otherUser]);
      expect(meeting.current).toEqual({
        topicSpeakers: [],
        startedAt: START.toISOString(),
        paused: { afterId: b.id, since: END.toISOString() },
      });
      expect(meeting.queue).toEqual({ entries: {}, orderedIds: [], closed: false });
      expect(manager.getLog(meeting.id)).toEqual(logged);
    });

    it('lets a chair add several items before it resumes with the first, which is then logged', () => {
      const { meeting, b } = dayAfter();
      manager.addAgendaItem(meeting.id, 'Second', [testUser]);
      manager.addAgendaItem(meeting.id, 'Third', [testUser]);
      const first = manager.addAgendaItem(meeting.id, 'First', [otherUser], undefined, b.id)!;

      expect(manager.nextAgendaItem(meeting.id, CHAIR)).toMatchObject({
        kind: 'advanced',
        item: { id: first.id },
        finished: undefined,
        logged: [{ type: 'agenda-item-started', itemId: first.id, timestamp: NEXT_DAY.toISOString(), chairId: CHAIR }],
      });
      expect(meeting.current).toMatchObject({
        agendaItemId: first.id,
        agendaItemStartTime: NEXT_DAY.toISOString(),
        startedAt: START.toISOString(),
        speaker: { userId: userKey(otherUser) },
      });
      expect(meeting.current.paused).toBeUndefined();
    });

    it('leaves sessions without items that follow the last one still to come', () => {
      const { meeting, b } = dayAfter();
      manager.addSession(meeting.id, 'Overtime', 30);
      manager.addSession(meeting.id, 'More overtime', 30);
      manager.addAgendaItem(meeting.id, 'One more thing', [testUser]);
      expect(meeting.current.paused?.afterId).toBe(b.id);
    });

    it('does so for an item added before such a session', () => {
      const { meeting, b } = dayAfter();
      manager.addSession(meeting.id, 'Overtime', 30);
      const item = manager.addAgendaItem(meeting.id, 'One more thing', [testUser], undefined, b.id)!;
      expect(meeting.current.paused?.afterId).toBe(b.id);
      expect(manager.nextAgendaItem(meeting.id, CHAIR)).toMatchObject({ kind: 'advanced', item: { id: item.id } });
    });

    it('pauses it at the top of an agenda whose items have all been deleted', () => {
      const { meeting, a, b } = dayAfter();
      manager.deleteAgendaItem(meeting.id, a.id);
      manager.deleteAgendaItem(meeting.id, b.id);
      manager.addAgendaItem(meeting.id, 'One more thing', [testUser]);
      expect(meeting.current.paused).toEqual({ afterId: null, since: END.toISOString() });
    });

    it('can be taken back, after which the meeting can conclude again', () => {
      const { meeting, concluded } = dayAfter();
      const item = manager.addAgendaItem(meeting.id, 'One more thing', [testUser])!;
      manager.deleteAgendaItem(meeting.id, item.id);
      expect(meeting.current.paused).toBeDefined();

      expect(manager.nextAgendaItem(meeting.id, CHAIR)).toMatchObject({ kind: 'concluded', logged: [] });
      expect(meeting.current).toEqual(concluded);
    });

    it('leaves it concluded if the item goes before one that has finished', () => {
      // That one, already discussed, would otherwise be to come again.
      const { meeting, a, concluded } = dayAfter();
      manager.addAgendaItem(meeting.id, 'Too late', [testUser], undefined, a.id);
      expect(meeting.current).toEqual(concluded);
    });

    it('leaves it concluded if all that is added is a session', () => {
      const { meeting, concluded } = dayAfter();
      manager.addSession(meeting.id, 'Overtime', 30);
      expect(meeting.current).toEqual(concluded);
    });

    it('survives a restart', async () => {
      const store = new InMemoryStore();
      manager = new MeetingManager(store);
      const { meeting } = dayAfter();
      manager.addAgendaItem(meeting.id, 'One more thing', [testUser]);
      await manager.syncOne(meeting.id);

      const after = new MeetingManager(store);
      await after.restore();
      expect(after.get(meeting.id)).toEqual(meeting);
    });
  });

  describe('carrying an item over', () => {
    const START = new Date('2026-01-01T11:00:00.000Z');
    const supporter = githubUser({ id: 3, login: 'carol', name: 'Carol', organisation: '' });

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(START);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A meeting on the first of 2 items in its morning, with 1 in the afternoon, and entries of every kind queued. */
    function withQueue() {
      const meeting = manager.create([testUser]);
      manager.addSession(meeting.id, 'Morning', 60);
      const a = manager.addAgendaItem(meeting.id, '*A*', [otherUser, testUser], 30)!;
      const b = manager.addAgendaItem(meeting.id, 'B', [testUser])!;
      const afternoon = manager.addSession(meeting.id, 'Afternoon', 60)!;
      const c = manager.addAgendaItem(meeting.id, 'C', [testUser])!;
      manager.nextAgendaItem(meeting.id, CHAIR);
      manager.addQueueEntry(meeting.id, 'topic', 'A topic', testUser);
      const agreed = manager.addQueueEntry(meeting.id, 'topic', 'Agreed (EOM)', otherUser)!;
      manager.setQueueEntrySupport(meeting.id, agreed.id, supporter, true);
      manager.addQueueEntry(meeting.id, 'question', 'Being written', otherUser, true);
      return { meeting, a, b, afternoon, c };
    }

    /** What `withQueue` queues, as it is saved. */
    const SAVED = [
      { type: 'question', topic: 'Being written', userId: userKey(otherUser) },
      { type: 'topic', topic: 'A topic', userId: CHAIR },
      { type: 'topic', topic: 'Agreed', userId: userKey(otherUser), eom: true, supporters: [userKey(supporter)] },
    ];

    const names = (meeting: MeetingState) => meeting.agenda.map((entry) => entry.name);

    /** The queue in order, without what each entry is given as it joins. */
    const queued = ({ queue }: MeetingState) =>
      queue.orderedIds.map((id) => {
        const { id: entryId, ...entry } = queue.entries[id];
        expect(entryId).toBe(id);
        return entry;
      });

    it('adds a continuation where asked, with the item’s presenters and its queue', () => {
      const { meeting, a, b } = withQueue();
      const result = manager.nextAgendaItem(meeting.id, CHAIR, 'Out of time', { afterId: b.id, duration: 15 });

      expect(result).toMatchObject({ kind: 'advanced', item: { id: b.id }, finished: { id: a.id } });
      expect(names(meeting)).toEqual(['Morning', '*A*', 'B', 'Continuation: *A*', 'Afternoon', 'C']);
      const continuation = asItem(meeting.agenda[3]);
      expect(result).toMatchObject({ continuation });
      expect(continuation).toEqual({
        kind: 'item',
        id: expect.any(String),
        name: 'Continuation: *A*',
        presenterIds: [userKey(otherUser), CHAIR],
        durationMs: 15 * MS_PER_MINUTE,
        savedQueue: SAVED,
      });
      // The next item starts with a queue of its own, and the log has what was left.
      expect(meeting.queue.orderedIds).toEqual([]);
      expect(manager.getLog(meeting.id).find((entry) => entry.type === 'agenda-item-finished')).toMatchObject({
        conclusion: 'Out of time',
        remainingQueue:
          'Clarifying Question: Being written (bob)\nNew Topic: A topic (alice)\nNew Topic: Agreed (EOM) (bob)',
      });
    });

    it('restores the queue once, when the continuation is reached', () => {
      const { meeting, b } = withQueue();
      manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: b.id });
      const continuation = asItem(meeting.agenda[3]);

      expect(manager.nextAgendaItem(meeting.id, CHAIR)).toMatchObject({ kind: 'advanced', item: continuation });
      expect(queued(meeting)).toEqual(SAVED);
      expect(meeting.queue.closed).toBe(false);
      expect(continuation).not.toHaveProperty('savedQueue');
    });

    it('keeps the queue through a pause, when the item was the last of its session', () => {
      const { meeting, b, c } = withQueue();
      manager.nextAgendaItem(meeting.id, CHAIR);
      manager.addQueueEntry(meeting.id, 'topic', 'About B', otherUser);

      expect(manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: c.id }).kind).toBe('paused');
      expect(meeting.current.paused?.afterId).toBe(b.id);
      expect(manager.nextAgendaItem(meeting.id, CHAIR)).toMatchObject({ item: { id: c.id } });
      expect(meeting.queue.orderedIds).toEqual([]);
      expect(manager.nextAgendaItem(meeting.id, CHAIR)).toMatchObject({ item: { name: 'Continuation: B' } });
      expect(queued(meeting)).toEqual([{ type: 'topic', topic: 'About B', userId: userKey(otherUser) }]);
    });

    it('concludes the session rather than the meeting, when the last item goes on in an empty one after it', () => {
      const meeting = manager.create([testUser]);
      manager.addSession(meeting.id, 'Day', 60);
      manager.addAgendaItem(meeting.id, 'A', []);
      const overflow = manager.addSession(meeting.id, 'Overflow', 60)!;
      manager.nextAgendaItem(meeting.id, CHAIR);

      expect(manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: overflow.id }).kind).toBe('paused');
      expect(manager.nextAgendaItem(meeting.id, CHAIR)).toMatchObject({ item: { name: 'Continuation: A' } });
    });

    it('adds no second prefix, no estimate unless given one, and no saved queue when nothing was queued', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'Continuation: A', [], 30);
      const b = manager.addAgendaItem(meeting.id, 'B', [])!;
      manager.nextAgendaItem(meeting.id, CHAIR);
      manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: b.id });

      expect(names(meeting)).toEqual(['Continuation: A', 'B', 'Continuation: A']);
      expect(asItem(meeting.agenda[2])).not.toHaveProperty('savedQueue');
      expect(asItem(meeting.agenda[2]).durationMs).toBeUndefined();
    });

    it('is refused where the meeting wouldn’t reach it, as what it was to follow has just moved up', () => {
      const { meeting, a, c } = withQueue();
      manager.reorderAgendaItem(meeting.id, c.id, null);
      expect(manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: c.id })).toEqual({
        kind: 'refused',
        error: expect.stringContaining('agenda just changed'),
      });
      expect(meeting.current.agendaItemId).toBe(a.id);

      expect(manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: a.id }).kind).toBe('advanced');
    });

    it('is refused whole, without advancing, when there is nowhere to put the continuation', () => {
      const { meeting, b } = withQueue();
      const refused = (afterId: string) => {
        const before = structuredClone(meeting);
        const result = manager.nextAgendaItem(meeting.id, CHAIR, 'Out of time', { afterId });
        expect(meeting).toEqual(before);
        return result;
      };
      expect(refused('gone')).toEqual({ kind: 'refused', error: expect.stringContaining('agenda just changed') });

      while (meeting.agenda.length < MAX_AGENDA_ENTRIES) manager.addSession(meeting.id, 'Another', 10);
      expect(refused(b.id)).toEqual({
        kind: 'refused',
        error: `The agenda can have at most ${MAX_AGENDA_ENTRIES} entries.`,
      });
      // The meeting can always move on without one.
      expect(manager.nextAgendaItem(meeting.id, CHAIR).kind).toBe('advanced');
    });

    it('is refused whole when the prefix would make the name too long', () => {
      const { meeting, a, b } = withQueue();
      const longest = 'a'.repeat(MAX_AGENDA_ITEM_NAME_LENGTH - 'Continuation: '.length);
      a.name = `${longest}a`;
      expect(manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: b.id })).toEqual({
        kind: 'refused',
        error: expect.stringContaining('too long'),
      });
      expect(meeting.current.agendaItemId).toBe(a.id);
      a.name = longest;
      expect(manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: b.id }).kind).toBe('advanced');
    });

    it('starts the item chosen to come next, once it is just after the one that ended', () => {
      const { meeting, a, c } = withQueue();
      const result = manager.nextAgendaItem(meeting.id, CHAIR, 'Agreed', undefined, c.id);
      expect(result).toMatchObject({ kind: 'advanced', item: { id: c.id }, finished: { id: a.id } });
      expect(names(meeting)).toEqual(['Morning', '*A*', 'C', 'B', 'Afternoon']);
      expect(meeting.current.agendaItemId).toBe(c.id);
    });

    it('prolongs a session that was about to end, rather than pausing, with an item chosen to come next', () => {
      const { meeting, c } = withQueue();
      manager.nextAgendaItem(meeting.id, CHAIR);
      expect(manager.nextAgendaItem(meeting.id, CHAIR, undefined, undefined, c.id)).toMatchObject({
        kind: 'advanced',
        item: { id: c.id },
      });
      expect(names(meeting)).toEqual(['Morning', '*A*', 'B', 'C', 'Afternoon']);
      expect(meeting.current.paused).toBeUndefined();
    });

    it('puts a continuation after the item chosen to come next, when that is what it was to follow', () => {
      const { meeting, b, c } = withQueue();
      manager.nextAgendaItem(meeting.id, CHAIR);
      manager.addQueueEntry(meeting.id, 'topic', 'About B', otherUser);
      expect(manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: c.id }, c.id)).toMatchObject({
        kind: 'advanced',
        item: { id: c.id },
        finished: { id: b.id },
      });
      expect(names(meeting)).toEqual(['Morning', '*A*', 'B', 'C', 'Continuation: B', 'Afternoon']);
      expect(asItem(meeting.agenda[4]).savedQueue).toHaveLength(1);
    });

    it('is refused whole when the item chosen to come next isn’t to come, or the continuation can’t be added', () => {
      const { meeting, a, b, afternoon, c } = withQueue();
      manager.nextAgendaItem(meeting.id, CHAIR);
      const refused = (nextItemId: string, continuation?: { afterId: string }) => {
        const before = structuredClone(meeting);
        const result = manager.nextAgendaItem(meeting.id, CHAIR, 'Agreed', continuation, nextItemId);
        expect(meeting).toEqual(before);
        expect(result).toEqual({ kind: 'refused', error: expect.stringContaining('agenda just changed') });
      };
      // One that has finished, the current one, a session, and one since deleted.
      for (const id of [a.id, b.id, afternoon.id, 'gone']) refused(id);
      refused(c.id, { afterId: 'gone' });
      refused('gone', { afterId: c.id });
    });

    it('keeps a saved queue with its item as the agenda is edited around it', () => {
      const { meeting, b, c } = withQueue();
      manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: b.id });
      const { id } = meeting.agenda[3];
      manager.editAgendaItem(meeting.id, id, { name: 'Renamed', durationMinutes: 5 });
      manager.reorderAgendaItem(meeting.id, id, c.id);
      expect(asItem(meeting.agenda.at(-1))).toMatchObject({ id, name: 'Renamed', savedQueue: SAVED });
    });

    it('counts the +1s in saved queues towards the limit', () => {
      const { meeting, b } = withQueue();
      manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: b.id });
      expect(manager.capacityError(meeting.id, { supporters: MAX_SUPPORTERS - 1 })).toBeNull();
      expect(manager.capacityError(meeting.id, { supporters: MAX_SUPPORTERS })).toMatch(/at most/);
    });

    describe('setSavedQueue', () => {
      it('saves a queue with any item, in the order it will be restored in', () => {
        const { meeting, c } = withQueue();
        const item = manager.setSavedQueue(meeting.id, c.id, [
          { type: 'topic', topic: 'Later', user: testUser },
          { type: 'topic', topic: 'Agreed (EOM)', user: otherUser },
          { type: 'question', topic: 'First', user: supporter },
        ]);
        expect(item).toBe(c);
        expect(c.savedQueue).toEqual([
          { type: 'question', topic: 'First', userId: userKey(supporter) },
          { type: 'topic', topic: 'Later', userId: CHAIR },
          { type: 'topic', topic: 'Agreed', userId: userKey(otherUser), eom: true },
        ]);

        manager.nextAgendaItem(meeting.id, CHAIR);
        manager.nextAgendaItem(meeting.id, CHAIR);
        const saved = c.savedQueue;
        manager.nextAgendaItem(meeting.id, CHAIR);
        expect(meeting.current.agendaItemId).toBe(c.id);
        expect(queued(meeting)).toEqual(saved);
      });

      it('keeps the +1s of entries that stay the same, and drops those of reworded ones', () => {
        const { meeting, b } = withQueue();
        manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: b.id });
        const continuation = asItem(meeting.agenda[3]);
        const agreed = { type: 'topic', topic: 'Agreed (EOM)', user: otherUser } as const;

        manager.setSavedQueue(meeting.id, continuation.id, [agreed]);
        expect(continuation.savedQueue).toEqual([SAVED[2]]);

        // Repeating an entry doesn't repeat its +1s.
        manager.setSavedQueue(meeting.id, continuation.id, [agreed, agreed]);
        expect(continuation.savedQueue!.map((entry) => entry.supporters?.length)).toEqual([1, undefined]);

        manager.setSavedQueue(meeting.id, continuation.id, [{ ...agreed, topic: 'Strongly agreed (EOM)' }]);
        expect(continuation.savedQueue![0]).not.toHaveProperty('supporters');
      });

      it.each([
        ['type', { type: 'reply', topic: 'Agreed (EOM)' }, { type: 'reply', topic: 'Agreed', eom: true }],
        ['EOM marker', { type: 'topic', topic: 'Agreed' }, { type: 'topic', topic: 'Agreed' }],
      ] as const)('changes an entry of which only the %s was changed', (_, edited, saved) => {
        const { meeting, b } = withQueue();
        manager.nextAgendaItem(meeting.id, CHAIR, undefined, { afterId: b.id });
        const continuation = asItem(meeting.agenda[3]);
        manager.setSavedQueue(meeting.id, continuation.id, [{ ...edited, user: otherUser }]);
        expect(continuation.savedQueue).toEqual([{ ...saved, userId: userKey(otherUser) }]);
      });

      it('leaves nothing on the item when the queue is emptied', () => {
        const { meeting, c } = withQueue();
        manager.setSavedQueue(meeting.id, c.id, [{ type: 'topic', topic: 'Later', user: testUser }]);
        manager.setSavedQueue(meeting.id, c.id, []);
        expect(c).not.toHaveProperty('savedQueue');
      });

      it('refuses the current item, whose queue is in use, and anything that isn’t an item', () => {
        const { meeting, a, afternoon } = withQueue();
        const before = structuredClone(meeting);
        for (const id of [a.id, afternoon.id, 'gone']) {
          expect(manager.setSavedQueue(meeting.id, id, [{ type: 'topic', topic: 'No', user: testUser }])).toBeNull();
        }
        expect(meeting).toEqual(before);
      });
    });
  });

  describe('nextAgendaItem (skipping sessions)', () => {
    it('skips over session headers when advancing', () => {
      const meeting = manager.create([testUser]);
      const first = manager.addAgendaItem(meeting.id, 'First', [testUser])!;
      manager.addSession(meeting.id, 'Block', 30);
      const third = manager.addAgendaItem(meeting.id, 'Third', [testUser])!;

      const r1 = manager.nextAgendaItem(meeting.id, CHAIR);
      expect(r1.kind === 'advanced' && r1.item.id).toBe(first.id);
      const r2 = manager.nextAgendaItem(meeting.id, CHAIR);
      expect(r2.kind === 'advanced' && r2.item.id).toBe(third.id);
    });

    it('transitions to past-final when only sessions remain after the current item', () => {
      const meeting = manager.create([testUser]);
      manager.addAgendaItem(meeting.id, 'Only', [testUser]);
      manager.addSession(meeting.id, 'Tail', 30);

      manager.nextAgendaItem(meeting.id, CHAIR); // advance to "Only"
      expect(manager.nextAgendaItem(meeting.id, CHAIR).kind).toBe('concluded');
    });

    it('returns none when the agenda contains only sessions', () => {
      const meeting = manager.create([testUser]);
      manager.addSession(meeting.id, 'Empty block', 30);
      expect(manager.nextAgendaItem(meeting.id, CHAIR)).toEqual({ kind: 'none' });
    });

    it('starts from the first agenda item even when preceded by sessions', () => {
      const meeting = manager.create([testUser]);
      manager.addSession(meeting.id, 'Intro', 10);
      const first = manager.addAgendaItem(meeting.id, 'First', [testUser])!;

      const result = manager.nextAgendaItem(meeting.id, CHAIR);
      expect(result.kind === 'advanced' && result.item.id).toBe(first.id);
    });
  });

  describe('setPrologue / setEpilogue', () => {
    it('sets and clears the prologue', () => {
      const meeting = manager.create([testUser]);
      expect(meeting.prologue).toBeUndefined();

      expect(manager.setPrologue(meeting.id, 'welcome **everyone**')).toBe(true);
      expect(meeting.prologue).toBe('welcome **everyone**');

      // Clearing drops the property entirely, not just empties the string —
      // keeps the persisted state tidy and the unset check unambiguous.
      expect(manager.setPrologue(meeting.id, undefined)).toBe(true);
      expect(meeting.prologue).toBeUndefined();
      expect('prologue' in meeting).toBe(false);
    });

    it('sets and clears the epilogue independently of the prologue', () => {
      const meeting = manager.create([testUser]);

      manager.setPrologue(meeting.id, 'top');
      manager.setEpilogue(meeting.id, 'bottom');
      expect(meeting.prologue).toBe('top');
      expect(meeting.epilogue).toBe('bottom');

      manager.setEpilogue(meeting.id, undefined);
      expect(meeting.prologue).toBe('top');
      expect(meeting.epilogue).toBeUndefined();
    });

    it('returns false for a non-existent meeting', () => {
      expect(manager.setPrologue('no-such-meeting', 'x')).toBe(false);
      expect(manager.setEpilogue('no-such-meeting', 'x')).toBe(false);
    });
  });

  describe('setTitle', () => {
    it('sets and replaces the title, and resets an empty one to the meeting ID', () => {
      const meeting = manager.create([testUser]);

      expect(manager.setTitle(meeting.id, 'TC39 plenary')).toBe('TC39 plenary');
      expect(meeting.title).toBe('TC39 plenary');

      expect(manager.setTitle(meeting.id, '112th plenary')).toBe('112th plenary');
      expect(meeting.title).toBe('112th plenary');

      expect(manager.setTitle(meeting.id, '')).toBe(meeting.id);
      expect(meeting.title).toBe(meeting.id);
    });

    it('returns null for a non-existent meeting', () => {
      expect(manager.setTitle('no-such-meeting', 'x')).toBeNull();
    });
  });
});

describe('MeetingManager limits', () => {
  let manager: MeetingManager;
  let meetingId: string;

  beforeEach(() => {
    manager = new MeetingManager(new InMemoryStore());
    meetingId = manager.create([testUser]).id;
  });

  describe('capacityError', () => {
    it('allows agenda additions up to the agenda limit', () => {
      for (let i = 0; i < MAX_AGENDA_ENTRIES - 1; i++) manager.addSession(meetingId, `S${i}`, 10);
      expect(manager.capacityError(meetingId, { agendaEntries: 1 })).toBeNull();
      expect(manager.capacityError(meetingId, { agendaEntries: 2 })).toBe(
        `The agenda can have at most ${MAX_AGENDA_ENTRIES} entries.`,
      );
    });

    it('caps the queue as a whole', () => {
      for (let i = 0; i < MAX_QUEUE_ENTRIES; i++) {
        manager.addQueueEntry(meetingId, 'topic', `T${i}`, githubUser({ id: 1000 + i, login: `u${i}` }));
      }
      expect(manager.capacityError(meetingId, { queueEntries: 1 })).toBe(
        `The queue can have at most ${MAX_QUEUE_ENTRIES} entries.`,
      );
    });

    it("caps one person's own entries when a queue owner is given", () => {
      for (let i = 0; i < MAX_QUEUE_ENTRIES_PER_USER; i++)
        manager.addQueueEntry(meetingId, 'topic', `T${i}`, otherUser);
      expect(manager.capacityError(meetingId, { queueEntries: 1 })).toBeNull();
      expect(manager.capacityError(meetingId, { queueEntries: 1, queueOwner: userKey(testUser) })).toBeNull();
      expect(manager.capacityError(meetingId, { queueEntries: 1, queueOwner: userKey(otherUser) })).toBe(
        `You can have at most ${MAX_QUEUE_ENTRIES_PER_USER} entries in the queue.`,
      );
    });

    it('caps +1s across the queue', () => {
      const meeting = manager.get(meetingId)!;
      const first = manager.addQueueEntry(meetingId, 'topic', 'Support (EOM)', testUser)!;
      const second = manager.addQueueEntry(meetingId, 'topic', 'Also support (EOM)', testUser)!;
      // Split the +1s across two entries, so the cap is shown to count the
      // whole queue rather than one entry.
      for (let i = 0; i < MAX_SUPPORTERS - 1; i++) {
        const entry = i % 2 === 0 ? first : second;
        manager.setQueueEntrySupport(meetingId, entry.id, githubUser({ id: 7000 + i, login: `s${i}` }), true);
      }
      expect(Object.keys(meeting.users).length).toBeGreaterThan(MAX_SUPPORTERS - 1);
      expect(manager.capacityError(meetingId, { supporters: 1 })).toBeNull();

      manager.setQueueEntrySupport(meetingId, first.id, githubUser({ id: 6999, login: 'last' }), true);
      expect(manager.capacityError(meetingId, { supporters: 1 })).toBe(
        `A meeting can hold at most ${MAX_SUPPORTERS.toLocaleString('en-US')} +1s at a time.`,
      );
    });

    it("counts the +1s held by the current topic group's speakers", () => {
      const meeting = manager.get(meetingId)!;
      meeting.current.topicSpeakers.push({
        userId: userKey(testUser),
        type: 'reply',
        topic: 'Support',
        eom: true,
        supporters: Array.from({ length: MAX_SUPPORTERS }, (_, i) =>
          userKey(githubUser({ id: 7000 + i, login: `s${i}` })),
        ),
        startTime: new Date().toISOString(),
      });
      expect(manager.capacityError(meetingId, { supporters: 1 })).toMatch(/at most/);
    });

    it('counts the +1s on points of order', () => {
      const point = manager.raisePointOfOrder(meetingId, testUser, 'No sound')!;
      for (let i = 0; i < MAX_SUPPORTERS; i++) {
        manager.setPointOfOrderSupport(meetingId, point.id, githubUser({ id: 7000 + i, login: `s${i}` }), true);
      }
      expect(manager.capacityError(meetingId, { supporters: 1 })).toMatch(/at most/);
    });

    it('caps points of order, and allows each person, chairs included, only 1', () => {
      expect(manager.capacityError(meetingId, { pointOfOrderBy: userKey(testUser) })).toBeNull();
      const own = manager.raisePointOfOrder(meetingId, testUser, 'No sound')!;
      expect(manager.capacityError(meetingId, { pointOfOrderBy: userKey(testUser) })).toBe(
        'You already have a Point of Order up. Edit that one instead.',
      );
      expect(manager.capacityError(meetingId, { pointOfOrderBy: userKey(otherUser) })).toBeNull();

      for (let i = 1; i < MAX_POINTS_OF_ORDER; i++) {
        manager.raisePointOfOrder(meetingId, githubUser({ id: 7000 + i, login: `r${i}` }), 'No sound');
      }
      expect(manager.capacityError(meetingId, { pointOfOrderBy: userKey(otherUser) })).toBe(
        `A meeting can have at most ${MAX_POINTS_OF_ORDER} Points of Order at a time.`,
      );
      manager.removePointOfOrder(meetingId, own.id);
      expect(manager.capacityError(meetingId, { pointOfOrderBy: userKey(otherUser) })).toBeNull();
    });

    it('counts only people new to the meeting against the users limit', () => {
      const meeting = manager.get(meetingId)!;
      for (let i = Object.keys(meeting.users).length; i < MAX_MEETING_USERS; i++) {
        ensureUser(meeting, githubUser({ id: 5000 + i, login: `p${i}` }));
      }
      // Someone already recorded doesn't add to the count…
      expect(manager.capacityError(meetingId, { users: [testUser] })).toBeNull();
      // …but anyone new does.
      expect(manager.capacityError(meetingId, { users: [testUser, githubUser({ id: 9, login: 'newcomer' })] })).toBe(
        `A meeting can involve at most ${MAX_MEETING_USERS.toLocaleString('en-US')} participants.`,
      );
    });
  });

  describe('size budget', () => {
    it('reports the UTF-8 JSON size of the meeting', () => {
      const meeting = manager.get(meetingId)!;
      expect(manager.serializedSize(meetingId)).toBe(Buffer.byteLength(JSON.stringify(meeting)));
    });

    it('is over budget only once the meeting outgrows the budget', () => {
      expect(manager.isOverSizeBudget(meetingId)).toBe(false);
      manager.setPrologue(meetingId, 'x'.repeat(MEETING_SIZE_BUDGET_BYTES));
      expect(manager.isOverSizeBudget(meetingId)).toBe(true);
      // Clearing the content brings it back under, so cleanup always works.
      manager.setPrologue(meetingId, undefined);
      expect(manager.isOverSizeBudget(meetingId)).toBe(false);
    });
  });

  describe('addChair and removeChair', () => {
    it('change nothing for somebody who already is, or already isn’t, a chair', () => {
      const { id } = manager.create([testUser]);
      const chairs = () => manager.get(id)!.chairIds;
      expect(manager.removeChair(id, userKey(otherUser))).toBe(false);
      expect(manager.addChair(id, otherUser)).toBe(true);
      expect(manager.addChair(id, otherUser)).toBe(false);
      expect(chairs()).toEqual([userKey(testUser), userKey(otherUser)]);
      expect(manager.removeChair(id, userKey(otherUser))).toBe(true);
      expect(chairs()).toEqual([userKey(testUser)]);
    });
  });

  describe('appendLog', () => {
    it('drops entries past the log limit', () => {
      const entry = {
        type: 'meeting-started' as const,
        timestamp: new Date().toISOString(),
        chairId: userKey(testUser),
      };
      for (let i = 0; i < MAX_LOG_ENTRIES; i++) manager.appendLog(meetingId, entry);
      expect(manager.getLog(meetingId)).toHaveLength(MAX_LOG_ENTRIES);
      expect(manager.appendLog(meetingId, entry)).toBeNull();
      expect(manager.getLog(meetingId)).toHaveLength(MAX_LOG_ENTRIES);
    });

    /** An entry that records the queue as `remainingQueue`. */
    const finishedItem = (remainingQueue: string) => ({
      type: 'agenda-item-finished' as const,
      timestamp: new Date().toISOString(),
      chairId: userKey(testUser),
      itemName: 'Item',
      duration: 0,
      participantIds: [],
      remainingQueue,
    });

    it('drops entries once the log holds too much, however few they are', () => {
      const { id } = manager.create([testUser]);
      // Each é is 1 character, but 2 bytes.
      const large = finishedItem('é'.repeat(MAX_LOG_BYTES / 8));
      for (let i = 0; i < 4; i++) expect(manager.appendLog(id, large)).not.toBeNull();
      expect(manager.appendLog(id, large)).toBeNull();
      expect(manager.appendLog(id, finishedItem(''))).toBeNull();
      expect(manager.getLog(id)).toHaveLength(4);

      // Every other meeting's log still has room.
      expect(manager.appendLog(manager.create([testUser]).id, large)).not.toBeNull();
    });

    it('counts what a log already held when it is read back', async () => {
      const store = new InMemoryStore();
      const before = new MeetingManager(store);
      const { id } = before.create([testUser]);
      await before.sync();
      before.appendLog(id, finishedItem('a'.repeat(MAX_LOG_BYTES)));

      const after = new MeetingManager(store);
      await after.restore();
      await after.loadLog(id);
      expect(after.getLog(id)).toHaveLength(1);
      expect(after.appendLog(id, finishedItem(''))).toBeNull();
    });

    it('returns the entry without waiting for it to be saved, and keeps it if saving fails', async () => {
      const store = new InMemoryStore();
      const append = vi.spyOn(store, 'appendLog').mockRejectedValue(new Error('the store is unreachable'));
      const mgr = new MeetingManager(store);
      const { id } = mgr.create([testUser]);
      const entry = mgr.appendLog(id, {
        type: 'meeting-started',
        timestamp: new Date().toISOString(),
        chairId: userKey(testUser),
      });
      expect(entry).toMatchObject({ type: 'meeting-started', id: expect.any(String) });
      expect(append).toHaveBeenCalledWith(id, entry);
      // Let the failure arrive. Were it unhandled, Vitest would report it.
      await new Promise((resolve) => setImmediate(resolve));
      expect(mgr.getLog(id)).toEqual([entry]);
    });
  });

  describe('keeping logs in memory only while they are needed', () => {
    const IDLE_MS = 10 * 60 * 1000;
    let store: InMemoryStore;
    let mgr: MeetingManager;
    let id: string;

    const names = () => mgr.getLog(id).map((e) => (e.type === 'agenda-item-started' ? e.itemName : e.type));
    const startItem = (itemName: string) =>
      mgr.appendLog(id, {
        type: 'agenda-item-started',
        timestamp: new Date().toISOString(),
        chairId: userKey(testUser),
        itemName,
        itemPresenterIds: [],
      });

    /** Let the time that a log is kept after its last use pass. */
    const idle = () => {
      vi.setSystemTime(Date.now() + IDLE_MS);
      mgr.unloadIdleLogs();
    };

    // A meeting with 1 entry in its log, on a server that has just started.
    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      store = new InMemoryStore();
      mgr = new MeetingManager(store);
      ({ id } = mgr.create([testUser]));
      startItem('First');
      mgr.get(id)!.current.startedAt = new Date().toISOString();
      await mgr.flush();
      vi.spyOn(store, 'loadLog');
      mgr = new MeetingManager(store);
      await mgr.restore();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('reads no log on starting', () => {
      expect(mgr.has(id)).toBe(true);
      expect(mgr.isLogLoaded(id)).toBe(false);
      expect(store.loadLog).not.toHaveBeenCalled();
    });

    it('reads a log once, however many ask for it', async () => {
      await Promise.all([mgr.loadLog(id), mgr.loadLog(id)]);
      await mgr.loadLog(id);
      expect(store.loadLog).toHaveBeenCalledExactlyOnceWith(id);
      expect(names()).toEqual(['First']);
      startItem('Second');
      expect(names()).toEqual(['First', 'Second']);
    });

    it('tries again after a log couldn’t be read', async () => {
      vi.mocked(store.loadLog).mockRejectedValueOnce(new Error('Firestore is unavailable'));
      await expect(mgr.loadLog(id)).rejects.toThrow('Firestore is unavailable');
      expect(mgr.isLogLoaded(id)).toBe(false);
      await mgr.loadLog(id);
      expect(names()).toEqual(['First']);
    });

    it('needs no reading for a meeting created since', () => {
      const created = mgr.create([testUser]);
      expect(mgr.isLogLoaded(created.id)).toBe(true);
    });

    it('lets a log go once it has been idle for a while, and can read it back', async () => {
      await mgr.loadLog(id);
      startItem('Second');
      await mgr.flush();
      mgr.unloadIdleLogs();
      expect(mgr.isLogLoaded(id)).toBe(true);
      idle();
      expect(mgr.isLogLoaded(id)).toBe(false);
      await mgr.loadLog(id);
      expect(names()).toEqual(['First', 'Second']);
    });

    it('keeps the log of a meeting that anyone has open', async () => {
      await mgr.loadLog(id);
      mgr.holdLog(id);
      mgr.holdLog(id);
      mgr.releaseLog(id);
      idle();
      expect(mgr.isLogLoaded(id)).toBe(true);

      // The time counts from when the last of them left.
      mgr.releaseLog(id);
      mgr.unloadIdleLogs();
      expect(mgr.isLogLoaded(id)).toBe(true);
      idle();
      expect(mgr.isLogLoaded(id)).toBe(false);
    });

    it('keeps a log with an entry that is still being saved, or couldn’t be', async () => {
      await mgr.loadLog(id);
      let save!: () => void;
      vi.spyOn(store, 'appendLog').mockReturnValueOnce(new Promise((resolve) => (save = resolve)));
      startItem('Slow');
      idle();
      expect(mgr.isLogLoaded(id)).toBe(true);
      save();
      await mgr.flush();

      vi.mocked(store.appendLog).mockRejectedValue(new Error('Firestore is unavailable'));
      startItem('Refused');
      await mgr.flush();
      idle();
      expect(names()).toEqual(['First', 'Slow', 'Refused']);
    });

    it('saves the entries that couldn’t be saved at the next sync, oldest first', async () => {
      await mgr.loadLog(id);
      const append = vi.spyOn(store, 'appendLog');
      const unavailable = new Error('Firestore is unavailable');
      append.mockRejectedValueOnce(unavailable).mockRejectedValueOnce(unavailable);
      startItem('Second');
      startItem('Third');
      startItem('Fourth');
      await new Promise((resolve) => setImmediate(resolve));

      // While the store is still unavailable, a sync asks it only once.
      append.mockClear().mockRejectedValueOnce(unavailable);
      expect(await mgr.sync()).toEqual({ saved: 0, failures: [{ meetingId: id, error: unavailable }] });
      expect(append).toHaveBeenCalledTimes(1);

      append.mockClear();
      expect(await mgr.sync()).toEqual({ saved: 1, failures: [] });
      expect(append.mock.calls.map(([, entry]) => entry)).toEqual(mgr.getLog(id).slice(1, 3));
      expect(await mgr.sync()).toEqual({ saved: 0, failures: [] });

      // So a restart loses none of them, and the log needn't stay in memory.
      // Each store's own tests check that they go where they belong.
      const ids = (entries: LogEntry[]) => entries.map((entry) => entry.id).sort();
      expect(ids(await store.loadLog(id))).toEqual(ids(mgr.getLog(id)));
      idle();
      expect(mgr.isLogLoaded(id)).toBe(false);
    });

    it('tries once more to save an entry as the server stops', async () => {
      await mgr.loadLog(id);
      vi.spyOn(store, 'appendLog').mockRejectedValueOnce(new Error('Firestore is unavailable'));
      startItem('Second');
      expect(await mgr.flush()).toEqual([]);
      expect(await store.loadLog(id)).toEqual(mgr.getLog(id));
    });

    it('reads nothing for a meeting that doesn’t exist', async () => {
      await mgr.loadLog('no-such-meeting');
      expect(store.loadLog).not.toHaveBeenCalled();
      expect(mgr.isLogLoaded('no-such-meeting')).toBe(false);
    });
  });

  describe('sync', () => {
    /** A store whose `save` fails for one meeting id only. */
    class SelectivelyFailingStore extends InMemoryStore {
      constructor(private readonly failingId: () => string) {
        super();
      }
      async save(meeting: MeetingState): Promise<void> {
        if (meeting.id === this.failingId()) throw new Error('document too large');
        return super.save(meeting);
      }
    }

    it("saves every other meeting when one meeting's save fails, and retries only that one", async () => {
      let badId = '';
      const store = new SelectivelyFailingStore(() => badId);
      const mgr = new MeetingManager(store);
      const good = mgr.create([testUser]);
      const bad = mgr.create([otherUser]);
      badId = bad.id;

      const result = await mgr.sync();
      expect(result.saved).toBe(1);
      expect(result.failures.map((f) => f.meetingId)).toEqual([bad.id]);
      expect(await store.load(good.id)).not.toBeNull();
      // Only the failing meeting is still waiting to be written.
      expect(mgr.getPersistenceHealth().dirtyCount).toBe(1);

      badId = '';
      expect((await mgr.sync()).saved).toBe(1);
      expect(mgr.getPersistenceHealth().dirtyCount).toBe(0);
    });

    it('keeps a meeting dirty when it changes while its save is in flight', async () => {
      let release!: () => void;
      class SlowStore extends InMemoryStore {
        async save(meeting: MeetingState): Promise<void> {
          await new Promise<void>((r) => (release = r));
          return super.save(meeting);
        }
      }
      const mgr = new MeetingManager(new SlowStore());
      const meeting = mgr.create([testUser]);
      const syncing = mgr.sync();
      // A mutation lands after the save has started but before it finishes.
      mgr.setPrologue(meeting.id, 'Changed mid-save');
      release();
      await syncing;
      expect(mgr.getPersistenceHealth().dirtyCount).toBe(1);
    });

    /** A store that finishes each write only when told to, though it takes what to write at once. */
    class HeldStore extends InMemoryStore {
      /** Finishes each write under way, oldest first. */
      readonly releases: (() => void)[] = [];
      private held(): Promise<void> {
        return new Promise((resolve) => this.releases.push(resolve));
      }
      async save(meeting: MeetingState): Promise<void> {
        const snapshot = structuredClone(meeting);
        await this.held();
        return super.save(snapshot);
      }
      async appendLog(meetingId: string, entry: LogEntry): Promise<void> {
        await this.held();
        return super.appendLog(meetingId, entry);
      }
      /** Finish every write until `done` is, the newest of those under way first if `reversed`. */
      async finish(done: Promise<unknown>, { reversed = false } = {}): Promise<void> {
        let finished = false;
        void done.finally(() => (finished = true));
        while (!finished) {
          (reversed ? this.releases.pop() : this.releases.shift())?.();
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
    }

    it('flushes every change, waiting for the writes already under way', async () => {
      const store = new HeldStore();
      const mgr = new MeetingManager(store);
      const meeting = mgr.create([testUser]);
      void mgr.sync();
      mgr.appendLog(meeting.id, { type: 'meeting-started', timestamp: '', chairId: userKey(testUser) });
      mgr.setPrologue(meeting.id, 'Changed mid-save');

      await store.finish(mgr.flush());
      expect((await store.load(meeting.id))!.prologue).toBe('Changed mid-save');
      expect(await store.loadLog(meeting.id)).toHaveLength(1);
      expect(mgr.getPersistenceHealth().dirtyCount).toBe(0);
    });

    // Firestore can finish 2 writes in either order.
    it('leaves the newest copy of a meeting in the store, however its writes are finished', async () => {
      const store = new HeldStore();
      const mgr = new MeetingManager(store);
      const meeting = mgr.create([testUser]);
      const saves: Promise<unknown>[] = [];
      for (const prologue of ['First', 'Second', 'Third']) {
        mgr.setPrologue(meeting.id, prologue);
        saves.push(mgr.syncOne(meeting.id));
      }

      await store.finish(Promise.all(saves), { reversed: true });
      expect((await store.load(meeting.id))!.prologue).toBe('Third');
      expect(mgr.getPersistenceHealth().dirtyCount).toBe(0);
    });

    it('does not put a meeting back that was removed while it was being saved', async () => {
      const store = new HeldStore();
      const mgr = new MeetingManager(store);
      const meeting = mgr.create([testUser]);
      const saves = [mgr.syncOne(meeting.id), mgr.syncOne(meeting.id)];
      await store.finish(Promise.all([...saves, mgr.remove(meeting.id)]));
      expect(await store.load(meeting.id)).toBeNull();
    });

    it('saves a meeting again after a save that failed, if it has changed', async () => {
      const store = new InMemoryStore();
      vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('unavailable'));
      const mgr = new MeetingManager(store);
      const meeting = mgr.create([testUser]);
      const failed = mgr.syncOne(meeting.id);
      mgr.setPrologue(meeting.id, 'Changed');
      const next = mgr.syncOne(meeting.id);
      await expect(failed).rejects.toThrow('unavailable');
      await next;
      expect((await store.load(meeting.id))!.prologue).toBe('Changed');
      expect(mgr.getPersistenceHealth().dirtyCount).toBe(0);
    });

    it('keeps a meeting dirty when syncOne fails', async () => {
      let failingId = '';
      const mgr = new MeetingManager(new SelectivelyFailingStore(() => failingId));
      const meeting = mgr.create([testUser]);
      failingId = meeting.id;
      await expect(mgr.syncOne(meeting.id)).rejects.toThrow('document too large');
      expect(mgr.getPersistenceHealth().dirtyCount).toBe(1);
    });

    it('records a partial failure in the persistence health', async () => {
      let failingId = '';
      const mgr = new MeetingManager(new SelectivelyFailingStore(() => failingId));
      mgr.create([testUser]);
      failingId = mgr.create([otherUser]).id;
      const stop = mgr.startPeriodicSync(20);
      await new Promise((r) => setTimeout(r, 80));
      stop();
      const health = mgr.getPersistenceHealth();
      expect(health.lastSyncSucceededAt).not.toBeNull();
      expect(health.lastSyncFailedAt).not.toBeNull();
      expect(health.lastSyncError).toBe('document too large');
      expect(health.dirtyCount).toBe(1);
    });
  });
});
