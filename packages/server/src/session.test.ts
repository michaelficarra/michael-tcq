import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Request, RequestHandler, Response } from 'express';
import { Server } from 'socket.io';
import { io as ioClient } from 'socket.io-client';
import { githubUser } from './auth/githubUser.js';
import { onHandshake, refreshSessionUser, toSessionUser, type SessionUser } from './session.js';
import { logRefusedHandshakes } from './socketLogger.js';
import { captureLog } from './test/captureLog.js';

describe('refreshSessionUser', () => {
  beforeEach(() => {
    vi.stubEnv('ADMIN_USERNAMES', 'alice');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** What a request leaves in a session that holds `user`. */
  /** Refresh a session holding `user`, and `accessToken` if given, and return the session. */
  function refreshSession(user: SessionUser | undefined, accessToken?: string) {
    const session: { user?: SessionUser; accessToken?: string } = { user };
    if (accessToken !== undefined) session.accessToken = accessToken;
    const next = vi.fn();
    refreshSessionUser({ session } as unknown as Request, {} as Response, next);
    expect(next).toHaveBeenCalledExactlyOnceWith();
    return session;
  }

  const refresh = (user: SessionUser | undefined) => refreshSession(user).user;

  const signIn = (login: string) => toSessionUser(githubUser({ id: 1, login, name: login }));

  it('makes a signed-in user an admin once they are listed as one', () => {
    const bob = signIn('bob');
    expect(bob.isAdmin).toBe(false);
    vi.stubEnv('ADMIN_USERNAMES', 'alice,bob');
    expect(refreshSession(bob, 'token')).toMatchObject({
      user: { handle: 'bob', isAdmin: true },
      accessToken: 'token',
    });
  });

  it('stops a signed-in admin being one once they are no longer listed', () => {
    const alice = signIn('alice');
    expect(alice.isAdmin).toBe(true);
    vi.stubEnv('ADMIN_USERNAMES', 'bob');
    expect(refreshSession(alice, 'token')).toMatchObject({
      user: { handle: 'alice', isAdmin: false },
      accessToken: 'token',
    });
  });

  it('moves an access token kept in the user, as it once was, beside it', () => {
    const user = { ...signIn('alice'), accessToken: 'token' };
    const session = refreshSession(user);
    expect(session).toEqual({ user: signIn('alice'), accessToken: 'token' });
  });

  it('leaves the session as it was when nothing has changed, so that it isn’t stored again', () => {
    // express-session compares the session's JSON, in which order matters.
    const alice = signIn('alice');
    const before = JSON.stringify(alice);
    expect(JSON.stringify(refresh(alice))).toBe(before);
  });

  it('does nothing when nobody is signed in', () => {
    expect(refresh(undefined)).toBeUndefined();
  });
});

describe('onHandshake', () => {
  it('logs why a connection couldn’t be opened, as Socket.IO tells nobody', async () => {
    const capture = captureLog();
    const httpServer = createServer();
    const io = new Server(httpServer);
    logRefusedHandshakes(io);
    io.engine.use(onHandshake((_req, _res, next) => next(new Error('The session store is down'))));
    httpServer.listen(0);
    await once(httpServer, 'listening');
    try {
      const { port } = httpServer.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/socket.io/?EIO=4&transport=polling`);
      expect(res.status).toBe(400);
      expect(capture.entries()).toEqual([
        expect.objectContaining({
          severity: 'ERROR',
          message: 'socket_handshake_failed',
          error: expect.objectContaining({ message: 'The session store is down' }),
        }),
      ]);
    } finally {
      capture.restore();
      await io.close();
    }
  });

  it.each(['websocket', 'polling'])('runs once for a connection over %s, however much is sent', async (transport) => {
    const httpServer = createServer();
    const io = new Server(httpServer);
    const middleware = vi.fn<RequestHandler>((_req, _res, next) => next());
    io.engine.use(onHandshake(middleware));
    io.on('connection', (socket) =>
      socket.on('echo', (value: number, answer: (value: number) => void) => answer(value)),
    );
    httpServer.listen(0);
    await once(httpServer, 'listening');

    const connect = () =>
      ioClient(`http://localhost:${(httpServer.address() as AddressInfo).port}`, {
        transports: [transport],
        forceNew: true,
      });
    const first = connect();
    const second = connect();
    try {
      for (const value of [1, 2, 3]) expect(await first.emitWithAck('echo', value)).toBe(value);
      expect(await second.emitWithAck('echo', 4)).toBe(4);
      expect(middleware).toHaveBeenCalledTimes(2);
    } finally {
      first.disconnect();
      second.disconnect();
      await io.close();
    }
  });
});
