import { describe, it, expect } from 'vitest';
import { asUserKey, type LogEntry } from '@tcq/shared';
import { FirestoreMeetingStore } from './firestoreStore.js';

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

  it('removes one entry', async () => {
    const store = storeOver(new Map());
    for (const id of ['e1', 'e2', 'e3']) await store.appendLog('meeting-1', entry(id));

    await store.removeLogEntry('meeting-1', 'e2');

    expect((await store.loadLog('meeting-1')).map((e) => e.id)).toEqual(['e1', 'e3']);
  });

  it('keeps append order across a restart after an entry was removed', async () => {
    const docs = new Map<string, Record<string, unknown>>();
    const store = storeOver(docs);
    for (const id of ['e1', 'e2', 'e3']) await store.appendLog('meeting-1', entry(id));
    await store.removeLogEntry('meeting-1', 'e1');

    // A restarted server numbers entries from what it loads.
    const restarted = storeOver(docs);
    await restarted.loadLog('meeting-1');
    await restarted.appendLog('meeting-1', entry('e4'));

    const numbers = [...docs.values()].map((data) => data._seq);
    expect(new Set(numbers).size).toBe(numbers.length);
    expect((await restarted.loadLog('meeting-1')).map((e) => e.id)).toEqual(['e2', 'e3', 'e4']);
  });
});
