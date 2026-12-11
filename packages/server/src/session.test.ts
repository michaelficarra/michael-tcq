import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Request, Response } from 'express';
import { githubUser } from './auth/githubUser.js';
import { refreshSessionUser, toSessionUser, type SessionUser } from './session.js';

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

  it('upgrades a user stored before there were several providers', () => {
    const legacy = { ghid: 1, ghUsername: 'alice', name: 'Alice', organisation: '', isAdmin: false };
    expect(refresh(legacy as unknown as SessionUser)).toMatchObject({
      provider: 'github',
      accountId: '1',
      handle: 'alice',
      isAdmin: true,
    });
  });

  it('moves the access token of a user stored before there were several providers', () => {
    const legacy = {
      ghid: 1,
      ghUsername: 'alice',
      name: 'Alice',
      organisation: '',
      isAdmin: false,
      accessToken: 'token',
    };
    const session = refreshSession(legacy as unknown as SessionUser);
    expect(session.accessToken).toBe('token');
    expect(session.user).not.toHaveProperty('accessToken');
  });

  it('does nothing when nobody is signed in', () => {
    expect(refresh(undefined)).toBeUndefined();
  });
});
