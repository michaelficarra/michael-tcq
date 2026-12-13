import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MeetingState, User, UserSelection } from '@tcq/shared';
import { placeholderUser, userKey } from '@tcq/shared';
import { resolveSelections, resolveUserRef, resetResolveUserForTesting } from './resolveUser.js';
import { recordUser, resetKnownUsersForTesting } from './knownUsers.js';
import type { SessionUser } from './session.js';
import { githubUser } from './auth/githubUser.js';
import { RATE_LIMITS } from './rateLimit.js';

/**
 * A stand-in GitHub provider whose lookups the tests control, so the
 * resolver's network path runs without a network. Mock auth is turned off
 * so that path is reached at all.
 */
const lookups = vi.hoisted(() => ({
  byHandle: vi.fn<(handle: string) => Promise<unknown>>(),
  byAccountId: vi.fn<(accountId: string) => Promise<unknown>>(),
}));
vi.mock('./mockAuth.js', () => ({ isMockAuthEnabled: () => false }));
vi.mock('./auth/registry.js', () => ({
  providerById: (id: string) =>
    id === 'github' ? { resolveByHandle: lookups.byHandle, resolveByAccountId: lookups.byAccountId } : undefined,
}));

const searcher: SessionUser = {
  provider: 'github',
  accountId: '1',
  handle: 'searcher',
  name: 'Searcher',
  organisation: '',
  avatarUrl: '',
  isAdmin: false,
};

/** Empty meeting — the point of these tests is that the user is NOT in it, yet
 *  still resolves because it has been seen elsewhere on the server. */
function emptyMeeting(): MeetingState {
  return {
    id: 'm1',
    title: 'm1',
    createdAt: new Date().toISOString(),
    participantIds: [],
    users: {} as MeetingState['users'],
    chairIds: [],
    agenda: [],
    queue: { entries: {}, orderedIds: [], closed: false },
    current: { topicSpeakers: [] },
    operational: { lastConnectionTime: '', lastActivityTime: new Date().toISOString(), maxConcurrent: 0, version: 0 },
  };
}

describe('resolveSelections — known-users fallback', () => {
  beforeEach(() => {
    resetKnownUsersForTesting();
  });

  it('resolves a {provider, accountId} selection from the known-users cache, synchronously', () => {
    const ada: User = {
      provider: 'google',
      accountId: 'sub-ada',
      handle: undefined,
      name: 'Ada Lovelace',
      organisation: 'analytical.test',
      avatarUrl: 'https://lh3.googleusercontent.com/a/ada=s96',
    };
    recordUser(ada);

    const sel: UserSelection = { provider: 'google', accountId: 'sub-ada' };
    const result = resolveSelections(searcher, emptyMeeting(), [sel]);

    // The cache hit lets the sync path complete, so the result is an array,
    // not a Promise — preserving the synchronous-resolution contract.
    expect(Array.isArray(result)).toBe(true);
    expect((result as User[])[0]).toEqual(ada);
    // Sanity: the key really wasn't in the meeting.
    expect(userKey(ada)).toBe('google:sub-ada');
  });

  it('resolves a {handle} selection from the known-users cache, case-insensitively', () => {
    const alice: User = {
      provider: 'github',
      accountId: '100',
      handle: 'Alice',
      name: 'Alice Anderson',
      organisation: 'ACME',
      avatarUrl: '',
    };
    recordUser(alice);

    const result = resolveSelections(searcher, emptyMeeting(), [{ handle: 'alice' }]);
    expect(Array.isArray(result)).toBe(true);
    expect((result as User[])[0]).toEqual(alice);
  });
});

describe('resolveSelections — a handle held by accounts of several providers', () => {
  const account = (provider: string, accountId: string): User => ({
    provider,
    accountId,
    handle: 'Zed',
    name: `Zed of ${provider}`,
    organisation: '',
    avatarUrl: '',
  });
  const discordZed = account('discord', '7');
  const githubZed = account('github', '26');
  const placeholderZed = placeholderUser('zed');

  function meetingWith(...users: User[]): MeetingState {
    return { ...emptyMeeting(), users: Object.fromEntries(users.map((user) => [userKey(user), user])) };
  }

  beforeEach(() => {
    resetKnownUsersForTesting();
    resetResolveUserForTesting();
    lookups.byHandle.mockReset().mockResolvedValue(null);
  });

  it("finds the account of the typist's own provider in the meeting", () => {
    const meeting = meetingWith(discordZed, placeholderZed, githubZed);
    expect(resolveSelections(searcher, meeting, [{ handle: 'zed' }])).toEqual([githubZed]);
    expect(resolveSelections({ ...searcher, provider: 'discord' }, meeting, [{ handle: 'zed' }])).toEqual([discordZed]);
  });

  it("finds the account of the typist's own provider among the users seen on the server", () => {
    recordUser(discordZed);
    recordUser(githubZed);
    expect(resolveSelections(searcher, emptyMeeting(), [{ handle: 'zed' }])).toEqual([githubZed]);
  });

  it("looks the handle up with the typist's provider when only another provider's account has it", async () => {
    recordUser(discordZed);
    lookups.byHandle.mockResolvedValue(githubZed);
    expect(await resolveSelections(searcher, meetingWith(discordZed), [{ handle: 'zed' }])).toEqual([githubZed]);
  });

  it("takes a copied queue's username as GitHub's, whoever restores the queue", async () => {
    const meeting = meetingWith(discordZed, githubZed);
    expect(await resolveUserRef({ ...searcher, provider: 'discord', handle: 'Zed' }, meeting, 'zed')).toEqual(
      githubZed,
    );
    lookups.byHandle.mockResolvedValue(githubZed);
    expect(await resolveUserRef({ ...searcher, provider: 'google' }, emptyMeeting(), 'zed')).toEqual(githubZed);
  });

  it('looks up a name that was recorded before without an account, and keeps to the record if nobody is found', async () => {
    const meeting = meetingWith(discordZed, placeholderZed);
    lookups.byHandle.mockResolvedValueOnce(null);
    expect(await resolveSelections(searcher, meeting, [{ handle: 'Zed' }])).toEqual([placeholderZed]);
    resetResolveUserForTesting();
    lookups.byHandle.mockResolvedValueOnce(githubZed);
    expect(await resolveSelections(searcher, meeting, [{ handle: 'Zed' }])).toEqual([githubZed]);
  });

  it("takes a copied queue's name as the one recorded without an account, if there is one", async () => {
    lookups.byHandle.mockResolvedValue(githubZed);
    expect(await resolveUserRef(searcher, meetingWith(discordZed, placeholderZed), 'zed')).toEqual(placeholderZed);
    expect(lookups.byHandle).not.toHaveBeenCalled();
  });
});

describe('resolveSelections — provider lookups', () => {
  /** What the stand-in provider knows: handle (lower-cased) → user. */
  const directory = new Map<string, User>([['zed', githubUser({ id: 26, login: 'Zed', name: 'Zed Zebra' })]]);

  beforeEach(() => {
    resetKnownUsersForTesting();
    resetResolveUserForTesting();
    lookups.byHandle.mockReset().mockImplementation(async (handle) => directory.get(handle.toLowerCase()) ?? null);
    lookups.byAccountId.mockReset().mockResolvedValue(null);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Resolve handles in an empty meeting, as `searcher` unless told otherwise. */
  async function resolveHandles(handles: string[], session: SessionUser = searcher) {
    return resolveSelections(
      session,
      emptyMeeting(),
      handles.map((handle) => ({ handle })),
    );
  }

  it('looks each distinct handle up once per batch', async () => {
    const users = await resolveHandles(['Zed', 'zed', 'ZED']);

    expect(lookups.byHandle).toHaveBeenCalledTimes(1);
    expect(users.map((u) => u.name)).toEqual(['Zed Zebra', 'Zed Zebra', 'Zed Zebra']);
  });

  it('remembers a failed lookup for an hour, falling back to a placeholder meanwhile', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });

    const [first] = await resolveHandles(['ghost']);
    const [second] = await resolveHandles(['Ghost']);

    expect(first.provider).toBe('placeholder');
    expect(second.provider).toBe('placeholder');
    expect(lookups.byHandle).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    await resolveHandles(['ghost']);
    expect(lookups.byHandle).toHaveBeenCalledTimes(2);
  });

  it('remembers an account that cannot be found', async () => {
    await resolveUserRef(searcher, emptyMeeting(), 'github:404');
    const user = await resolveUserRef(searcher, emptyMeeting(), 'github:404');

    expect(user.provider).toBe('placeholder');
    expect(lookups.byAccountId).toHaveBeenCalledTimes(1);
  });

  it('falls back to a placeholder, without remembering it, when a lookup fails outright', async () => {
    lookups.byHandle.mockRejectedValueOnce(new Error('The operation was aborted due to timeout'));

    const [user] = await resolveHandles(['zed']);
    expect(user.provider).toBe('placeholder');

    const [retried] = await resolveHandles(['zed']);
    expect(retried.name).toBe('Zed Zebra');
  });

  it("stops looking up once a user's hourly budget is spent, falling back to placeholders", async () => {
    const { limit } = RATE_LIMITS.providerLookups;
    await resolveHandles(Array.from({ length: limit }, (_, i) => `person${i}`));
    expect(lookups.byHandle).toHaveBeenCalledTimes(limit);

    const [user] = await resolveHandles(['zed']);
    expect(user.provider).toBe('placeholder');
    expect(user.name).toBe('zed');
    expect(lookups.byHandle).toHaveBeenCalledTimes(limit);

    // The budget is per user, and admins have none.
    const other: SessionUser = { ...searcher, accountId: '2', handle: 'other' };
    expect((await resolveHandles(['zed'], other))[0].name).toBe('Zed Zebra');
    const admin: SessionUser = { ...searcher, isAdmin: true };
    resetResolveUserForTesting();
    await resolveHandles(
      Array.from({ length: limit + 1 }, (_, i) => `admin-${i}`),
      admin,
    );
    expect(lookups.byHandle).toHaveBeenCalledTimes(2 * limit + 2);
  });
});
