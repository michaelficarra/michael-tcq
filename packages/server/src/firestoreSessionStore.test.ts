import { describe, it, expect, beforeEach } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Firestore } from '@google-cloud/firestore';
import express from 'express';
import session from 'express-session';
import { createFirestoreSessionStore } from './firestoreSessionStore.js';
import { toSessionUser } from './session.js';
import { githubUser } from './auth/githubUser.js';

/** A stand-in for the database, with the few methods that the store uses, which counts what is asked of it. */
function fakeFirestore() {
  const docs = new Map<string, unknown>();
  const counts = { reads: 0, writes: 0, deletes: 0 };
  const doc = (id: string) => ({
    get: async () => {
      counts.reads++;
      return { exists: docs.has(id), data: () => docs.get(id) };
    },
    set: async (data: unknown) => {
      counts.writes++;
      docs.set(id, data);
    },
    delete: async () => {
      counts.deletes++;
      docs.delete(id);
    },
  });
  return { docs, counts, database: { collection: () => ({ doc }) } as unknown as Firestore };
}

describe('sessions in Firestore', () => {
  let db: ReturnType<typeof fakeFirestore>;
  let baseUrl: string;

  beforeEach(async () => {
    db = fakeFirestore();
    const app = express();
    app.use(
      session({
        secret: 'test',
        store: createFirestoreSessionStore(db.database),
        resave: false,
        saveUninitialized: false,
        cookie: { maxAge: 60_000 },
      }),
    );
    app.get('/sign-in/:login', (req, res) => {
      req.session.user = toSessionUser(githubUser({ id: 1, login: req.params.login }));
      res.send('ok');
    });
    app.get('/who', (req, res) => {
      res.send(req.session.user?.handle ?? 'nobody');
    });
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
    return () => server.close();
  });

  /** Make a request with a session's cookie, giving the cookie to use from then on. */
  async function request(path: string, cookie = '') {
    const res = await fetch(baseUrl + path, { headers: { cookie } });
    return { body: await res.text(), cookie: res.headers.get('set-cookie')?.split(';')[0] ?? cookie };
  }

  it('remembers who signed in', async () => {
    const { cookie } = await request('/sign-in/alice');
    expect((await request('/who', cookie)).body).toBe('alice');
    expect((await request('/who')).body).toBe('nobody');
  });

  it('writes a session only when something in it changes', async () => {
    const { cookie } = await request('/sign-in/alice');
    expect(db.counts.writes).toBe(1);

    for (let i = 0; i < 5; i++) await request('/who', cookie);
    expect(db.counts).toEqual({ reads: 5, writes: 1, deletes: 0 });

    await request('/sign-in/bob', cookie);
    expect(db.counts.writes).toBe(2);
    expect((await request('/who', cookie)).body).toBe('bob');
  });
});
