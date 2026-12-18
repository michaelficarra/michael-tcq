import { describe, it, expect, beforeEach, vi } from 'vitest';
import { githubUser } from './auth/githubUser.js';
import { MeetingLookups } from './meetingLookups.js';
import { MeetingManager } from './meetings.js';
import { RATE_LIMITS } from './rateLimit.js';
import { toSessionUser } from './session.js';
import { InMemoryStore } from './test/inMemoryStore.js';

const ALICE = toSessionUser(githubUser({ id: 1, login: 'alice', name: 'Alice', organisation: '' }));
const BOB = toSessionUser(githubUser({ id: 2, login: 'bob', name: 'Bob', organisation: '' }));

describe('MeetingLookups', () => {
  let manager: MeetingManager;
  let lookups: MeetingLookups;
  let meetingId: string;

  beforeEach(() => {
    manager = new MeetingManager(new InMemoryStore());
    lookups = new MeetingLookups(manager);
    meetingId = manager.create([ALICE]).id;
  });

  /** Look up `limit` meetings that don't exist for `who`. */
  function missAll(who: Parameters<MeetingLookups['find']>[1]) {
    for (let i = 0; i < RATE_LIMITS.meetingLookupMisses.limit; i++) {
      expect(lookups.find(`guess-${i}`, who)).toEqual({ meeting: undefined });
    }
  }

  it('finds meetings, and not deleted ones', async () => {
    expect(lookups.find(meetingId, ALICE)).toEqual({ meeting: manager.get(meetingId) });
    await manager.softDelete(meetingId);
    expect(lookups.find(meetingId, ALICE)).toEqual({ meeting: undefined });
  });

  it('refuses every lookup by someone who has looked up too many meetings that don’t exist', () => {
    missAll(ALICE);
    const refused = lookups.find(meetingId, ALICE);
    expect(refused).toEqual({
      refused: {
        message: 'You’ve looked up too many meetings that don’t exist. Try again in 15m.',
        retryAfterMs: expect.any(Number),
      },
    });
  });

  it('keeps a budget for each user and each address', () => {
    missAll(ALICE);
    missAll({ address: '192.0.2.1' });
    expect(lookups.find(meetingId, BOB)).toHaveProperty('meeting');
    expect(lookups.find(meetingId, { address: '192.0.2.2' })).toHaveProperty('meeting');
  });

  it('never limits admins', () => {
    const admin = { ...BOB, isAdmin: true };
    missAll(admin);
    missAll(admin);
    expect(lookups.find(meetingId, admin)).toHaveProperty('meeting');
  });

  describe('reading logs', () => {
    /** The IDs of `count` meetings whose logs aren't in memory. */
    async function idleMeetings(count: number): Promise<string[]> {
      const ids = Array.from({ length: count }, () => manager.create([ALICE]).id);
      await manager.flush();
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60 * 1000);
      manager.unloadIdleLogs();
      clock.mockRestore();
      return ids;
    }

    it('limits how many logs a user has read back, counting only those not in memory', async () => {
      const { limit } = RATE_LIMITS.logReads;
      const ids = await idleMeetings(limit + 1);
      for (const id of ids.slice(0, limit)) {
        expect(await lookups.loadLog(id, BOB)).toBeUndefined();
        expect(await lookups.loadLog(id, BOB)).toBeUndefined();
      }

      const last = ids[limit];
      expect(await lookups.loadLog(last, BOB)).toEqual({
        message: 'You’ve opened too many meetings that nobody had open lately. Try again in 1h.',
        retryAfterMs: expect.any(Number),
      });
      expect(manager.isLogLoaded(last)).toBe(false);
      // Each user has a budget of their own.
      expect(await lookups.loadLog(last, ALICE)).toBeUndefined();
      expect(manager.isLogLoaded(last)).toBe(true);
    });

    it('never limits admins', async () => {
      const admin = { ...BOB, isAdmin: true };
      for (const id of await idleMeetings(RATE_LIMITS.logReads.limit + 1)) {
        expect(await lookups.loadLog(id, admin)).toBeUndefined();
      }
    });
  });
});
