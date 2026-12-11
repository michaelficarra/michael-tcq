/**
 * Unit tests for admin/premium user-reference matching: the shared
 * `canonicalUserRef` / `buildUserRefIndex` / `userMatchesIndex` helpers, and
 * their use by `isAdmin` (ADMIN_USERNAMES) and `AppSettingsManager.isPremium`.
 * Covers both accepted forms: a bare GitHub handle and a provider-qualified
 * `provider:id` (so non-GitHub accounts can be admin/premium too). Also covers
 * the same 2 forms in a queue written out as text (`queueEntryAsText`).
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { QueueEntry, User } from '@tcq/shared';
import {
  canonicalUserRef,
  buildUserRefIndex,
  placeholderUser,
  queueEntryAsText,
  userKey,
  userMatchesIndex,
} from '@tcq/shared';
import { isAdmin } from './admin.js';
import { discordUser } from './auth/discordUser.js';
import { githubUser } from './auth/githubUser.js';
import { AppSettingsManager } from './appSettingsManager.js';
import { InMemoryAppSettingsStore } from './test/inMemoryAppSettingsStore.js';

// A GitHub user: handle `alice`, numeric account id `12345`.
const githubAlice: User = githubUser({ id: 12345, login: 'Alice', name: 'Alice A' });
// A non-GitHub (Google) user: no handle, opaque account id.
const googleUser: User = {
  provider: 'google',
  accountId: '10657',
  name: 'Grace',
  organisation: '',
  avatarUrl: 'https://example.com/g.png',
};

describe('canonicalUserRef', () => {
  it('lowercases and @-strips a bare GitHub handle', () => {
    expect(canonicalUserRef('  @Alice ')).toBe('alice');
  });
  it('lowercases a github: ref (handle or id) but preserves other providers case', () => {
    expect(canonicalUserRef('github:Alice')).toBe('github:alice');
    expect(canonicalUserRef('GitHub:12345')).toBe('github:12345');
    expect(canonicalUserRef('orcid:0000-0002-1825-009X')).toBe('orcid:0000-0002-1825-009X');
  });
  it('returns null for empty/structurally-invalid input', () => {
    expect(canonicalUserRef('   ')).toBeNull();
    expect(canonicalUserRef('github:')).toBeNull();
  });
});

describe('userMatchesIndex', () => {
  it('bare handle matches the GitHub user by handle, not a non-GitHub user', () => {
    const idx = buildUserRefIndex(['alice']);
    expect(userMatchesIndex(githubAlice, idx)).toBe(true);
    expect(userMatchesIndex(googleUser, idx)).toBe(false);
  });
  it('github:<id> matches by account id regardless of handle', () => {
    const idx = buildUserRefIndex(['github:12345']);
    expect(userMatchesIndex(githubAlice, idx)).toBe(true);
  });
  it('github:<handle> matches by handle', () => {
    const idx = buildUserRefIndex(['github:alice']);
    expect(userMatchesIndex(githubAlice, idx)).toBe(true);
  });
  it('provider-qualified id matches a non-GitHub user', () => {
    const idx = buildUserRefIndex(['google:10657']);
    expect(userMatchesIndex(googleUser, idx)).toBe(true);
    expect(userMatchesIndex(githubAlice, idx)).toBe(false);
  });
});

describe('isAdmin', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('matches a bare handle and a provider-qualified id', () => {
    vi.stubEnv('ADMIN_USERNAMES', 'alice, google:10657');
    expect(isAdmin(githubAlice)).toBe(true);
    expect(isAdmin(googleUser)).toBe(true);
  });
  it('does not match a user absent from the list', () => {
    vi.stubEnv('ADMIN_USERNAMES', 'someone-else');
    expect(isAdmin(githubAlice)).toBe(false);
    expect(isAdmin(googleUser)).toBe(false);
  });
});

describe('AppSettingsManager.isPremium', () => {
  it('matches bare handles, github:<id>, and provider-qualified ids; stores canonical', async () => {
    const manager = new AppSettingsManager(new InMemoryAppSettingsStore());
    await manager.ensureLoaded();

    expect(await manager.addPremiumUsername('github:12345')).toBe('github:12345');
    expect(await manager.addPremiumUsername('google:10657')).toBe('google:10657');

    expect(manager.isPremium(githubAlice)).toBe(true); // by github:<id>
    expect(manager.isPremium(googleUser)).toBe(true); // by google:<id>

    // A different GitHub user (handle bob, id 999) isn't premium.
    expect(manager.isPremium(githubUser({ id: 999, login: 'bob' }))).toBe(false);

    expect(manager.getPremiumUsernames()).toEqual(['github:12345', 'google:10657']);
  });
});

describe('queueEntryAsText', () => {
  const entry = (user: User, overrides: Partial<QueueEntry> = {}): QueueEntry => ({
    id: 'q1',
    type: 'topic',
    topic: 'A point',
    userId: userKey(user),
    ...overrides,
  });
  const text = (user: User, overrides?: Partial<QueueEntry>) =>
    queueEntryAsText(entry(user, overrides), { [userKey(user)]: user });

  it('names a GitHub author, or one without an account, as they were typed', () => {
    expect(text(githubUser({ id: 1, login: 'alice' }))).toBe('New Topic: A point (alice)');
    expect(text(placeholderUser('Carol Jones'))).toBe('New Topic: A point (Carol Jones)');
  });

  it("names another provider's author by account, even one with a username", () => {
    expect(text(discordUser({ id: '80351110224678912', username: 'alice' }))).toBe(
      'New Topic: A point (discord:80351110224678912)',
    );
  });

  it('marks an EOM entry, and names an author the meeting has no record of by account', () => {
    expect(queueEntryAsText(entry(githubUser({ id: 1, login: 'alice' }), { type: 'reply', eom: true }), {})).toBe(
      'Reply: A point (EOM) (github:1)',
    );
  });
});
