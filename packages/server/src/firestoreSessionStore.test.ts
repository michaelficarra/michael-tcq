import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Firestore } from '@google-cloud/firestore';
import express from 'express';
import session from 'express-session';
import { createAuthRoutes } from './auth.js';
import { createFirestoreSessionStore } from './firestoreSessionStore.js';
import { sessionCookie, toSessionUser } from './session.js';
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
  /** For a request to `/slow`: called once it has begun, and what it then waits for. */
  let slowRequest: { begun: () => void; finish: Promise<void> };

  beforeEach(async () => {
    // Logging out works differently while everyone is signed in by mock auth.
    vi.stubEnv('GITHUB_CLIENT_ID', 'test-client-id');
    db = fakeFirestore();
    const app = express();
    app.use(
      session({
        name: sessionCookie().name,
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
    app.get('/slow', async (_req, res) => {
      slowRequest.begun();
      await slowRequest.finish;
      res.send('ok');
    });
    app.use('/auth', createAuthRoutes());
    const server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://localhost:${(server.address() as AddressInfo).port}`;
    return () => {
      server.close();
      vi.unstubAllEnvs();
    };
  });

  /** Make a request with a session's cookie, giving the cookie to use from then on. */
  async function request(path: string, cookie = '') {
    const res = await fetch(baseUrl + path, { headers: { cookie }, redirect: 'manual' });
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

  it('deletes the session on logging out, and has the browser forget it', async () => {
    const { cookie } = await request('/sign-in/alice');
    expect(db.docs.size).toBe(1);

    const res = await fetch(`${baseUrl}/auth/logout`, { headers: { cookie }, redirect: 'manual' });
    expect(res.headers.get('location')).toBe('/');
    expect(res.headers.get('set-cookie')).toMatch(/^tcq\.sid=; .*Expires=Thu, 01 Jan 1970/);
    expect(db.docs.size).toBe(0);
    expect((await request('/who', cookie)).body).toBe('nobody');
  });

  it('isn’t brought back by a request that was under way on logging out', async () => {
    const { cookie } = await request('/sign-in/alice');
    let finish!: () => void;
    const begun = new Promise<void>((resolve) => {
      slowRequest = { begun: resolve, finish: new Promise((r) => (finish = r)) };
    });
    const slow = request('/slow', cookie);
    await begun;
    await request('/auth/logout', cookie);
    finish();
    await slow;
    expect((await request('/who', cookie)).body).toBe('nobody');
    expect(db.docs.size).toBe(0);
  });
});
