import { describe, it, expect, vi } from 'vitest';
import { Firestore } from '@google-cloud/firestore';
import { asUserKey, type LogEntry } from '@tcq/shared';
import { FirestoreAppSettingsStore } from './appSettingsStore.js';
import { githubUser } from './auth/githubUser.js';
import { FirestoreMeetingStore } from './firestoreStore.js';
import { MeetingManager } from './meetings.js';
import { InMemoryStore } from './test/inMemoryStore.js';

/**
 * A stand-in for the parts of the Firestore client `remove` uses. Records
 * each committed batch as the list of document paths it deleted.
 */
function fakeFirestore(logEntries: number) {
  const commits: string[][] = [];
  const ref = (path: string) => ({ path });
  const db = {
    collection: (name: string) => ({
      doc: (id: string) => ({
        ...ref(`${name}/${id}`),
        collection: (sub: string) => ({
          get: async () => ({
            docs: Array.from({ length: logEntries }, (_, i) => ({ ref: ref(`${name}/${id}/${sub}/${i}`) })),
          }),
        }),
      }),
    }),
    batch: () => {
      const paths: string[] = [];
      return {
        delete: (r: { path: string }) => paths.push(r.path),
        commit: async () => {
          commits.push(paths);
        },
      };
    },
  };
  return { db, commits };
}

// Firestore checks what is written as it is queued, before anything is sent,
// so these need no database.
describe('what the stores write', () => {
  /** Whether `db` accepts `data` as a document, as it would when saving. */
  const accepts = (db: Firestore, data: object) => {
    try {
      db.batch().set(db.collection('tests').doc('document'), data);
      return true;
    } catch {
      return false;
    }
  };
  const clientOf = (store: object) => (store as { db: Firestore }).db;

  it('saves a meeting with fields left unset, which a client on its defaults refuses', () => {
    const meeting = new MeetingManager(new InMemoryStore()).create([githubUser({ id: 1, login: 'chair' })]);
    const unset = { ...meeting, poll: undefined };
    expect(accepts(new Firestore({ projectId: 'test' }), unset)).toBe(false);
    expect(accepts(clientOf(new FirestoreMeetingStore({ projectId: 'test' })), unset)).toBe(true);
  });

  it('saves the app settings with fields left unset', () => {
    expect(accepts(clientOf(new FirestoreAppSettingsStore({ projectId: 'test' })), { unset: undefined })).toBe(true);
  });
});

describe('FirestoreMeetingStore.remove', () => {
  it('deletes a long log in batches of at most 500, removing the meeting document last', async () => {
    const store = new FirestoreMeetingStore({ projectId: 'test' });
    const { db, commits } = fakeFirestore(1_201);
    (store as unknown as { db: unknown }).db = db;

    await store.remove('meeting-1');

    expect(commits.map((c) => c.length)).toEqual([500, 500, 202]);
    expect(commits.flat()).toHaveLength(1_202);
    expect(commits.at(-1)?.at(-1)).toBe('meetings/meeting-1');
  });

  it('removes a meeting with no log in one batch', async () => {
    const store = new FirestoreMeetingStore({ projectId: 'test' });
    const { db, commits } = fakeFirestore(0);
    (store as unknown as { db: unknown }).db = db;

    await store.remove('meeting-1');

    expect(commits).toEqual([['meetings/meeting-1']]);
  });
});

/**
 * A stand-in for the parts of the Firestore client the log uses: one meeting,
 * whose log documents are kept in `docs`, so that a second store made over
 * the same `docs` sees what a restarted server would.
 */
function fakeLogFirestore(docs: Map<string, Record<string, unknown>>) {
  const log = {
    doc: (id: string) => ({
      set: async (data: Record<string, unknown>) => void docs.set(id, data),
      delete: async () => void docs.delete(id),
    }),
    orderBy: (field: string) => ({
      get: async () => ({
        docs: [...docs.values()]
          .sort((a, b) => Number(a[field]) - Number(b[field]))
          .map((data) => ({ data: () => data })),
      }),
    }),
  };
  const meeting = { id: 'meeting-1', ref: { collection: () => log }, collection: () => log };
  return { collection: () => ({ doc: () => meeting, get: async () => ({ docs: [meeting] }) }) };
}

describe('FirestoreMeetingStore log', () => {
  function storeOver(docs: Map<string, Record<string, unknown>>) {
    const store = new FirestoreMeetingStore({ projectId: 'test' });
    (store as unknown as { db: unknown }).db = fakeLogFirestore(docs);
    return store;
  }

  const entry = (id: string): LogEntry => ({
    id,
    type: 'meeting-started',
    timestamp: '2026-01-01T00:00:00.000Z',
    chairId: asUserKey('github:1'),
  });

  it('keeps append order across a restart after an entry couldn’t be saved', async () => {
    const docs = new Map<string, Record<string, unknown>>();
    const store = storeOver(docs);
    for (const id of ['e1', 'e2', 'e3']) await store.appendLog('meeting-1', entry(id));
    docs.delete([...docs.keys()][0]);

    // A restarted server numbers entries from what it loads.
    const restarted = storeOver(docs);
    await restarted.loadLog('meeting-1');
    await restarted.appendLog('meeting-1', entry('e4'));

    const numbers = [...docs.values()].map((data) => data._seq);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect((await restarted.loadLog('meeting-1')).map((e) => e.id)).toEqual(['e2', 'e3', 'e4']);
  });

  it('puts an entry that couldn’t be saved at first where it belongs once it is', async () => {
    const docs = new Map<string, Record<string, unknown>>();
    const store = storeOver(docs);
    await store.appendLog('meeting-1', entry('e1'));
    const set = vi.spyOn(docs, 'set').mockImplementationOnce(() => {
      throw new Error('Firestore is unavailable');
    });
    await expect(store.appendLog('meeting-1', entry('e2'))).rejects.toThrow('Firestore is unavailable');
    await store.appendLog('meeting-1', entry('e3'));
    await store.appendLog('meeting-1', entry('e2'));
    await store.appendLog('meeting-1', entry('e4'));
    expect(set).toHaveBeenCalledTimes(4);
    expect((await storeOver(docs).loadLog('meeting-1')).map((e) => e.id)).toEqual(['e1', 'e2', 'e3', 'e4']);
  });
});
