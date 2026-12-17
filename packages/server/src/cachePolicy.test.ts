import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnServer, type SpawnedServer } from './test/spawnServer.js';

// Runs the server itself, as what matters is that the default comes before
// everything it is the default for, and that the log's own policy replaces it.
describe('the caching of what the server answers', () => {
  let server: SpawnedServer;
  let meetingId: string;

  beforeAll(async () => {
    // With a commit to give, so that `/api/version` has an answer.
    server = await spawnServer({ NODE_ENV: 'test', GIT_SHA: '0123456789abcdef' });
    const res = await fetch(`${server.url}/api/meetings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chairs: [{ handle: 'admin' }] }),
    });
    ({ id: meetingId } = await res.json());
  }, 30_000);

  afterAll(() => server?.dispose());

  /** GET `path`, in which `:id` stands for the meeting's ID, without following redirects. */
  const get = (path: string) => fetch(server.url + path.replace(':id', meetingId), { redirect: 'manual' });

  it.each([
    ['a public endpoint', '/api/version', 200],
    ['a meeting’s preview', '/api/meetings/:id/preview', 200],
    ['who is signed in', '/api/me', 200],
    ['somebody’s meetings', '/api/my-meetings', 200],
    ['a refusal', '/api/meetings/no-such-meeting/preview', 404],
    // Browsers keep a 410 for good unless told not to.
    ['an entry the log has lost', '/api/meetings/:id/log?since=lost-entry', 410],
    ['an endpoint that doesn’t exist', '/api/nowhere', 404],
    ['a redirect while signing in or out', '/auth/logout', 302],
  ])('has browsers keep no copy of %s', async (_what, path, status) => {
    const res = await get(path);
    expect(res.status).toBe(status);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('has browsers keep the log, but check that it hasn’t grown before using it', async () => {
    const res = await get('/api/meetings/:id/log');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
  });
});
