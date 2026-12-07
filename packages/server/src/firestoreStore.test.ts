import { describe, it, expect } from 'vitest';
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
