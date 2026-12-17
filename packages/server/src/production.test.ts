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
    // Browsers let no other host set a cookie with this prefix, such as one
    // holding a session of its choosing.
    expect(cookie).toMatch(/^__Host-tcq\.sid=/);
    expect(cookie).toMatch(/; Path=\/;/);
    expect(cookie).not.toMatch(/Domain/);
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

  describe('when asked for a Socket.IO connection', () => {
    /** Ask for a connection, as a page at `origin` would over each transport, and say whether it opens. */
    const opens = {
      websocket: async (origin: string | undefined) => {
        const client = ioClient(server.url, {
          transports: ['websocket'],
          parser: msgpackParser,
          extraHeaders: { 'X-Forwarded-Proto': 'https', ...(origin === undefined ? {} : { Origin: origin }) },
          reconnection: false,
        });
        try {
          return await new Promise<boolean>((resolve) => {
            client.once('connect', () => resolve(true));
            client.once('connect_error', () => resolve(false));
          });
        } finally {
          client.disconnect();
        }
      },
      polling: async (origin: string | undefined) => {
        const res = await fetch(`${server.url}/socket.io/?EIO=4&transport=polling`, {
          headers: origin === undefined ? {} : { Origin: origin },
        });
        return res.ok;
      },
    };

    describe.each(['websocket', 'polling'] as const)('over %s', (transport) => {
      it('opens one for a page of its own', async () => {
        expect(await opens[transport](server.url)).toBe(true);
      });

      it('opens one for a client that is not a page, as the scripts are', async () => {
        expect(await opens[transport](undefined)).toBe(true);
      });

      it.each([
        ['a page of another site', 'https://example.com'],
        // The same site as far as cookies go, so a browser sends the session from it.
        ['a page on another port of the same host', 'http://127.0.0.1:1'],
        ['a sandboxed frame', 'null'],
      ])('refuses one to %s', async (_whose, origin) => {
        expect(await opens[transport](origin)).toBe(false);
      });
    });
  });

  it.each(['/api/health', '/socket.io/?EIO=4&transport=polling'])(
    'sends its security headers with %s',
    async (path) => {
      const res = await fetch(server.url + path);
      expect(res.status).toBe(200);
      expect(res.headers.get('strict-transport-security')).toBeTruthy();
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    },
  );

  it('keeps what the API answers out of caches, and does not say what it runs on', async () => {
    const res = await fetch(`${server.url}/api/health`);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-powered-by')).toBeNull();
  });

  // The client is bundled with its own.
  it('does not serve the copy of the Socket.IO client that comes with the library', async () => {
    expect((await fetch(`${server.url}/socket.io/socket.io.js`)).status).toBe(400);
  });

  it('takes connections only from the same machine', async () => {
    const socket = connect({ host: '::1', port: server.port });
    const [outcome] = await Promise.race([once(socket, 'connect').then(() => ['connected']), once(socket, 'error')]);
    socket.destroy();
    expect(outcome).not.toBe('connected');
  });
});
