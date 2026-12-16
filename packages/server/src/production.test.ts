import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { connect } from 'node:net';
import { once } from 'node:events';
import { io as ioClient } from 'socket.io-client';
import msgpackParser from 'socket.io-msgpack-parser';
import { SIGNED_OUT_MESSAGE } from './refusals.js';
import { spawnServer, type SpawnedServer } from './test/spawnServer.js';

// Runs the server itself, set up as it is when deployed behind Caddy, which
// alone takes connections from outside and passes them on over HTTP.
describe('the server in production', () => {
  let server: SpawnedServer;

  beforeAll(async () => {
    server = await spawnServer({
      NODE_ENV: 'production',
      // A provider to sign in with, as production never signs anybody in without one.
      GITHUB_CLIENT_ID: 'client-id',
      GITHUB_CLIENT_SECRET: 'client-secret',
      OAUTH_CALLBACK_BASE_URL: 'https://tcq.example.com/auth',
    });
  }, 30_000);

  afterAll(() => server?.dispose());

  /** Start a GitHub login, as a request that Caddy passed on with `headers`. */
  const startLogin = (headers: Record<string, string>) =>
    fetch(`${server.url}/auth/github`, { headers, redirect: 'manual' });

  it('sets a session cookie that only HTTPS carries and scripts cannot read, for a request Caddy received over HTTPS', async () => {
    const res = await startLogin({ 'X-Forwarded-Proto': 'https' });
    expect(res.status).toBe(302);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^connect\.sid=/);
    expect(cookie).toMatch(/; Secure/);
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; SameSite=Lax/);
  });

  it('sets no session cookie for a request that came over plain HTTP', async () => {
    const res = await startLogin({ 'X-Forwarded-Proto': 'http' });
    expect(res.status).toBe(302);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it.each(['/api/meetings/no-such-meeting', '/api/meetings/no-such-meeting/log'])(
    'tells a visitor who has not signed in that they must, before saying whether a meeting exists (%s)',
    async (path) => {
      const res = await fetch(`${server.url}${path}`, { headers: { 'X-Forwarded-Proto': 'https' } });
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: SIGNED_OUT_MESSAGE });
    },
  );

  it.each(['websocket', 'polling'])(
    'closes the connection of a visitor who has not signed in (%s)',
    async (transport) => {
      const client = ioClient(server.url, {
        transports: [transport],
        parser: msgpackParser,
        auth: { meetingId: 'no-such-meeting' },
        extraHeaders: { 'X-Forwarded-Proto': 'https' },
        reconnection: false,
      });
      const heard: string[] = [];
      client.onAny((event: string) => heard.push(event));
      try {
        await new Promise((resolve) => client.once('disconnect', resolve));
        expect(heard).toEqual([]);
      } finally {
        client.disconnect();
      }
    },
  );

  it('takes connections only from the same machine', async () => {
    const socket = connect({ host: '::1', port: server.port });
    const [outcome] = await Promise.race([once(socket, 'connect').then(() => ['connected']), once(socket, 'error')]);
    socket.destroy();
    expect(outcome).not.toBe('connected');
  });
});
