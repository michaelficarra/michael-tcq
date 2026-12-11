import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AppSettingsManager } from './appSettingsManager.js';
import { InMemoryAppSettingsStore } from './test/inMemoryAppSettingsStore.js';
import { githubUser } from './auth/githubUser.js';

const user = (login: string) => githubUser({ id: 1, login });

describe('AppSettingsManager', () => {
  let store: InMemoryAppSettingsStore;
  let manager: AppSettingsManager;

  beforeEach(async () => {
    store = new InMemoryAppSettingsStore();
    manager = new AppSettingsManager(store);
    await manager.ensureLoaded();
  });

  describe('ensureLoaded', () => {
    it('starts with an empty list when nothing is persisted', () => {
      expect(manager.getPremiumUsernames()).toEqual([]);
    });

    it('hydrates from the store on construction', async () => {
      await store.save({ premiumUsernames: ['alice', 'bob'] });
      const fresh = new AppSettingsManager(store);
      await fresh.ensureLoaded();
      // The premium list stores bare GitHub handles.
      expect(fresh.getPremiumUsernames()).toEqual(['alice', 'bob']);
    });

    it('canonicalises whatever the store returns (trim, lowercase, dedupe, sort)', async () => {
      // Defensive: a hand-edited app-settings.json could contain values
      // in non-canonical shapes. The manager should clean them up on load.
      await store.save({ premiumUsernames: ['  Alice ', 'BOB', 'alice', 'charlie'] });
      const fresh = new AppSettingsManager(store);
      await fresh.ensureLoaded();
      expect(fresh.getPremiumUsernames()).toEqual(['alice', 'bob', 'charlie']);
    });
  });

  describe('when the store can’t be read at first', () => {
    beforeEach(async () => {
      await store.save({ premiumUsernames: ['alice', 'bob'] });
      manager = new AppSettingsManager(store);
      vi.spyOn(store, 'load').mockRejectedValueOnce(new Error('Firestore is unavailable'));
      await expect(manager.ensureLoaded()).rejects.toThrow('Firestore is unavailable');
    });

    const stored = async () => (await store.load()).premiumUsernames;

    it('adds to the stored list, rather than replacing it', async () => {
      await manager.addPremiumUsername('carol');
      expect(manager.getPremiumUsernames()).toEqual(['alice', 'bob', 'carol']);
      expect(await stored()).toEqual(['alice', 'bob', 'carol']);
    });

    it('removes from the stored list', async () => {
      expect(await manager.removePremiumUsername('alice')).toBe('alice');
      expect(await stored()).toEqual(['bob']);
    });

    it('refuses a change for as long as the list can’t be read', async () => {
      vi.mocked(store.load).mockRejectedValueOnce(new Error('Still unavailable'));
      await expect(manager.addPremiumUsername('carol')).rejects.toThrow('Still unavailable');
      expect(await stored()).toEqual(['alice', 'bob']);
    });

    it('reads the list once the store recovers, and not again after that', async () => {
      await manager.ensureLoaded();
      expect(manager.isPremium(user('alice'))).toBe(true);
      const reads = vi.mocked(store.load).mock.calls.length;
      await manager.ensureLoaded();
      await manager.addPremiumUsername('carol');
      expect(store.load).toHaveBeenCalledTimes(reads);
    });
  });

  describe('isPremium', () => {
    it('returns true for a user whose lowercased handle is in the list', async () => {
      await manager.addPremiumUsername('Alice');
      expect(manager.isPremium(user('Alice'))).toBe(true);
      // Case-insensitive: the handle preserves case, but isPremium
      // matches on the lowercased handle.
      expect(manager.isPremium(user('alice'))).toBe(true);
      expect(manager.isPremium(user('ALICE'))).toBe(true);
    });

    it('returns false for unknown users', () => {
      expect(manager.isPremium(user('bob'))).toBe(false);
    });
  });

  describe('addPremiumUsername', () => {
    it('returns the canonical form of a newly-added username', async () => {
      expect(await manager.addPremiumUsername('Alice')).toBe('alice');
      expect(manager.getPremiumUsernames()).toEqual(['alice']);
    });

    it('returns null when the username is already present (idempotent)', async () => {
      await manager.addPremiumUsername('alice');
      expect(await manager.addPremiumUsername('Alice')).toBeNull();
      expect(manager.getPremiumUsernames()).toEqual(['alice']);
    });

    it('returns null and persists nothing for an empty/whitespace input', async () => {
      expect(await manager.addPremiumUsername('   ')).toBeNull();
      expect(manager.getPremiumUsernames()).toEqual([]);
    });

    it('keeps the list sorted lexicographically', async () => {
      await manager.addPremiumUsername('charlie');
      await manager.addPremiumUsername('alice');
      await manager.addPremiumUsername('bob');
      expect(manager.getPremiumUsernames()).toEqual(['alice', 'bob', 'charlie']);
    });

    it('persists each mutation to the store', async () => {
      await manager.addPremiumUsername('alice');
      // Hydrate a parallel manager from the same store and confirm it
      // sees the change — proves the write actually went through, not
      // just the in-memory cache.
      const witness = new AppSettingsManager(store);
      await witness.ensureLoaded();
      expect(witness.getPremiumUsernames()).toEqual(['alice']);
    });
  });

  describe('removePremiumUsername', () => {
    it('returns the canonical ref and removes the username', async () => {
      await manager.addPremiumUsername('alice');
      expect(await manager.removePremiumUsername('alice')).toBe('alice');
      expect(manager.getPremiumUsernames()).toEqual([]);
    });

    it('matches case-insensitively', async () => {
      await manager.addPremiumUsername('alice');
      expect(await manager.removePremiumUsername('ALICE')).toBe('alice');
      expect(manager.getPremiumUsernames()).toEqual([]);
    });

    it('returns null when the username is not present (idempotent)', async () => {
      expect(await manager.removePremiumUsername('never-was-here')).toBeNull();
    });

    it('returns null for empty/whitespace input', async () => {
      expect(await manager.removePremiumUsername('   ')).toBeNull();
    });
  });

  describe('getPremiumUsernames', () => {
    it('returns a fresh copy on every call so callers cannot mutate the manager', async () => {
      await manager.addPremiumUsername('alice');
      const snap = manager.getPremiumUsernames();
      snap.push('mallory');
      expect(manager.getPremiumUsernames()).toEqual(['alice']);
    });
  });
});
