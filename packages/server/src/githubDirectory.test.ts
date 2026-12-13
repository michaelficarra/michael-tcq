import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { MeetingState, User } from '@tcq/shared';
import { userKey } from '@tcq/shared';
import {
  searchUsers,
  resolvePresenterFromDirectory,
  warmDirectoryForUser,
  setFetchForTesting,
  resetDirectoryForTesting,
} from './githubDirectory.js';
import { placeholderUser } from '@tcq/shared';
import { githubUser } from './auth/githubUser.js';
import type { SessionUser } from './session.js';
import type { Searcher } from './auth/provider.js';

/**
 * Build a searcher inline: a SessionUser-shaped object, and a session that
 * holds `accessToken` unless it is given as undefined. Keep tests close to
 * the production type without bringing in the toSessionUser helper, which
 * resolves admin status from env vars and would couple test ordering.
 */
function makeSearcher(overrides: Partial<SessionUser> & { accessToken?: string } = {}): Searcher {
  const { accessToken, ...user } = { accessToken: 'token-searcher', ...overrides };
  return {
    user: {
      provider: 'github',
      accountId: 'searcher',
      handle: 'searcher',
      name: 'Searcher',
      organisation: '',
      avatarUrl: 'https://github.com/searcher.png?size=80',
      isAdmin: false,
      ...user,
    },
    session: accessToken === undefined ? {} : { accessToken },
  };
}

/**
 * Minimal MeetingState fixture. We only consume `users` from the meeting
 * inside the directory module, so the rest can be left as defaults. Each
 * entry is a full `User` keyed by its canonical `${provider}:${accountId}`
 * key — pass `githubUser(...)` / `placeholderUser(...)` builders.
 */
function makeMeeting(users: User[]): MeetingState {
  return {
    id: 'm1',
    title: 'm1',
    createdAt: new Date().toISOString(),
    participantIds: [],
    users: Object.fromEntries(users.map((u) => [userKey(u), u])) as MeetingState['users'],
    chairIds: [],
    agenda: [],
    queue: { entries: {}, orderedIds: [], closed: false },
    current: { topicSpeakers: [] },
    operational: { lastConnectionTime: '', lastActivityTime: new Date().toISOString(), maxConcurrent: 0, version: 0 },
  };
}

/** Build a minimal Response-like object the module's fetch hook can return. */
function jsonResponse(body: unknown, init: { status?: number } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * Whether a request is for somebody's *public* organisations, the only ones
 * that GitHub lists under the `read:user` scope TCQ asks for. The similar
 * `GET /user/orgs` needs `read:org` or `user`, and refuses anything less.
 */
function asksForPublicOrgs(url: string): boolean {
  return /^https:\/\/api\.github\.com\/users\/[^/]+\/orgs\?per_page=100$/.test(url);
}

/** Shape of one tier-2 member fixture (mirrors what production assembles after enrichment). */
interface MemberFixture {
  id: number;
  login: string;
  name?: string;
  company?: string;
  avatar_url?: string;
}

/**
 * Build a single-page REST response for `/orgs/{org}/public_members`. The
 * production code only consumes id, login, and avatar_url from this call —
 * name and company come from the GraphQL enrichment step below.
 */
function publicMembersResponse(members: MemberFixture[]): Response {
  return jsonResponse(
    members.map((m) => ({ id: m.id, login: m.login, avatar_url: m.avatar_url ?? `https://avatars/${m.id}` })),
  );
}

/**
 * Build a GraphQL enrichment response: one alias `u{N}` per requested
 * login, each returning databaseId / login / name / company. The
 * production code aliases logins by index, but our tests don't depend on
 * the specific alias keys — they iterate `Object.values(data)`.
 */
function graphqlEnrichResponse(members: MemberFixture[]): Response {
  const data: Record<string, { databaseId: number; login: string; name: string | null; company: string | null }> = {};
  members.forEach((m, idx) => {
    data[`u${idx}`] = {
      databaseId: m.id,
      login: m.login,
      name: m.name ?? null,
      company: m.company ?? null,
    };
  });
  return jsonResponse({ data });
}

/**
 * One-shot fetch hook: routes /users/{login}/orgs, /orgs/{org}/public_members,
 * /graphql (enrichment), and /search/users to fixtures. Pass `orgs` as
 * the user's org list and `members` as the per-org fixture data. Any
 * other URL throws.
 */
function fetchHookForOrgs(
  orgs: string[],
  membersByOrg: Record<string, MemberFixture[]>,
  options: { search?: Array<{ id: number; login: string; avatar_url?: string }> } = {},
): (url: string, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    if (asksForPublicOrgs(url)) {
      return jsonResponse(orgs.map((login) => ({ login })));
    }
    const publicMembersMatch = url.match(/\/orgs\/([^/]+)\/public_members(?:\?|$)/);
    if (publicMembersMatch) {
      const org = decodeURIComponent(publicMembersMatch[1]);
      if (membersByOrg[org]) return publicMembersResponse(membersByOrg[org]);
      throw new Error(`unexpected org public_members fetch: ${org}`);
    }
    if (url === 'https://api.github.com/graphql') {
      // Echo back enrichment for every login the production query asked
      // for. Pull logins out of the query body and look them up in the
      // flat union of all org members so a single org-spanning fixture
      // map still answers correctly.
      const body = init?.body ? (JSON.parse(init.body as string) as { query?: string }) : {};
      const askedLogins = new Set<string>();
      for (const m of (body.query ?? '').matchAll(/user\(login:\s*"([^"]+)"\)/g)) {
        askedLogins.add(m[1]);
      }
      const flat = Object.values(membersByOrg).flat();
      const matched = flat.filter((m) => askedLogins.has(m.login));
      return graphqlEnrichResponse(matched);
    }
    if (url.includes('/search/users')) {
      return jsonResponse({ items: options.search ?? [] });
    }
    throw new Error(`unexpected url: ${url}`);
  };
}

/**
 * Mirror of the directory's match check: returns true when `q` matches
 * `login`, `name`, or `organisation` by exact / prefix / substring /
 * subsequence (case-insensitive). Tests use this to assert "every result
 * scores against the query" without coupling to specific match-class
 * weights or to whether a particular hit was substring vs subsequence.
 */
function matchesQuery(q: string, login: string, name: string, organisation: string): boolean {
  const ql = q.toLowerCase();
  const fields = [login.toLowerCase(), name.toLowerCase(), organisation.toLowerCase()];
  for (const f of fields) {
    if (f.length === 0) continue;
    if (f === ql || f.startsWith(ql) || f.includes(ql)) return true;
    let i = 0;
    for (let j = 0; j < f.length && i < ql.length; j++) if (f[j] === ql[i]) i++;
    if (i === ql.length) return true;
  }
  return false;
}

describe('githubDirectory', () => {
  let restoreFetch: () => void = () => {};
  // Wrap real OAuth-on so the searchUsers function takes the real-mode branch
  // rather than the mock-auth seed-list branch.
  const originalClientId = process.env.GITHUB_CLIENT_ID;

  beforeEach(() => {
    process.env.GITHUB_CLIENT_ID = 'test-client-id';
    resetDirectoryForTesting();
  });

  afterEach(() => {
    restoreFetch();
    if (originalClientId === undefined) delete process.env.GITHUB_CLIENT_ID;
    else process.env.GITHUB_CLIENT_ID = originalClientId;
  });

  describe('warmDirectoryForUser', () => {
    it('fetches the user orgs, then each org public_members, then a GraphQL enrichment per batch', async () => {
      const restCalls: string[] = [];
      restoreFetch = setFetchForTesting(async (url, init) => {
        restCalls.push(url);
        const hook = fetchHookForOrgs(['tc39', 'wintercg'], {
          tc39: [{ id: 10, login: 'alice', name: 'Alice', company: 'Acme' }],
          wintercg: [{ id: 20, login: 'bob', name: 'Bob', company: 'Beta' }],
        });
        return hook(url, init);
      });

      await warmDirectoryForUser(makeSearcher());

      // The org list comes first, from the searcher's public memberships.
      expect(restCalls[0]).toBe('https://api.github.com/users/searcher/orgs?per_page=100');
      // Both orgs' public_members endpoints get hit.
      expect(restCalls.some((u) => u.includes('/orgs/tc39/public_members'))).toBe(true);
      expect(restCalls.some((u) => u.includes('/orgs/wintercg/public_members'))).toBe(true);
      // The GraphQL endpoint is hit at least once (the enrichment batch).
      expect(restCalls.filter((u) => u === 'https://api.github.com/graphql').length).toBeGreaterThanOrEqual(1);
    });

    it('drops the access token on a 401 for the org list and stops further calls', async () => {
      const searcher = makeSearcher();
      restoreFetch = setFetchForTesting(async (url) => {
        if (asksForPublicOrgs(url)) {
          return jsonResponse({ message: 'Bad credentials' }, { status: 401 });
        }
        throw new Error(`unexpected url after 401: ${url}`);
      });

      await warmDirectoryForUser(searcher);
      // Token cleared in place — next request behaves as if unauthenticated.
      expect(searcher.session.accessToken).toBeUndefined();
    });

    it('does nothing when the session has no access token', async () => {
      const fetchMock = vi.fn();
      restoreFetch = setFetchForTesting(fetchMock as never);
      await warmDirectoryForUser(makeSearcher({ accessToken: undefined }));
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('handles a user with no public org memberships (empty list) cleanly', async () => {
      // GitHub lists only public memberships here. A user who has concealed
      // every membership shows up as an empty list.
      // The warm path must complete without errors and without ever calling
      // the per-org members endpoint.
      const searcher = makeSearcher();
      restoreFetch = setFetchForTesting(async (url) => {
        if (asksForPublicOrgs(url)) return jsonResponse([]);
        throw new Error(`unexpected call for user with no public orgs: ${url}`);
      });

      await expect(warmDirectoryForUser(searcher)).resolves.toBeUndefined();
      // Session still authenticated — empty orgs is a valid response, not an error.
      expect(searcher.session.accessToken).toBe('token-searcher');
    });

    it('skips the GraphQL enrichment call when an org has no public members', async () => {
      // The empty-org degenerate case: public_members returns [], so
      // there's nothing to enrich. Production should not fire an empty
      // GraphQL query — that would just waste a rate-limit point.
      const searcher = makeSearcher();
      let graphqlCalls = 0;
      restoreFetch = setFetchForTesting(async (url) => {
        if (asksForPublicOrgs(url)) return jsonResponse([{ login: 'emptyorg' }]);
        if (url.includes('/orgs/emptyorg/public_members')) return publicMembersResponse([]);
        if (url === 'https://api.github.com/graphql') {
          graphqlCalls++;
          return graphqlEnrichResponse([]);
        }
        throw new Error(`unexpected: ${url}`);
      });

      await warmDirectoryForUser(searcher);
      expect(graphqlCalls).toBe(0);
    });
  });

  describe('searchUsers', () => {
    /** Wires up a complete cache for a searcher in tc39 + wintercg with enriched names + companies. */
    async function seedCacheFor(searcher: Searcher) {
      restoreFetch = setFetchForTesting(
        fetchHookForOrgs(['tc39', 'wintercg'], {
          tc39: [
            { id: 100, login: 'alice', name: 'Alice Anderson', company: 'Acme' },
            { id: 101, login: 'allison', name: 'Allison Brown', company: 'Bumble' },
          ],
          wintercg: [{ id: 200, login: 'wendy', name: 'Wendy', company: 'Wing' }],
        }),
      );
      await warmDirectoryForUser(searcher);
    }

    it('synthesises tier-1 avatar URLs from the login (works for mock-auth users)', async () => {
      const searcher = makeSearcher();
      // No org cache — searcher has no orgs, so tier 2 returns nothing.
      restoreFetch = setFetchForTesting(async (url) => {
        if (asksForPublicOrgs(url)) return jsonResponse([]);
        if (url.includes('/search/users')) return jsonResponse({ items: [] });
        throw new Error(`unexpected: ${url}`);
      });

      // A mock-auth meeting user — the avatar URL is the synthesised
      // github.com/{login}.png form carried on the stored User record.
      const meeting = makeMeeting([githubUser({ id: 1, login: 'admin', name: 'Admin' })]);
      const results = await searchUsers(searcher, 'adm', meeting, 5);
      expect(results).toHaveLength(1);
      expect(results[0].user.avatarUrl).toBe('https://github.com/admin.png?size=80');
    });

    it('enriches tier-2 entries with display name and company from the GraphQL query', async () => {
      // Regression guard for the read:user-only path: after a warm, each
      // cached org member must carry its display name and company string
      // (filled in by the GraphQL enrichment after REST public_members
      // returns just login + id + avatar). Searching by either field has
      // to surface the member.
      const searcher = makeSearcher();
      await seedCacheFor(searcher);

      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) return jsonResponse({ items: [] });
        throw new Error(`unexpected: ${url}`);
      });

      // Match by display name (which is *not* a substring of the login).
      const byName = await searchUsers(searcher, 'Anderson', undefined, 5);
      expect(byName.map((s) => s.user.handle)).toEqual(['alice']);
      expect(byName[0].user.name).toBe('Alice Anderson');
      expect(byName[0].user.organisation).toBe('Acme');

      // Match by company.
      const byCompany = await searchUsers(searcher, 'Bumble', undefined, 5);
      expect(byCompany.map((s) => s.user.handle)).toEqual(['allison']);
      expect(byCompany[0].user.organisation).toBe('Bumble');
    });

    it('returns meeting users (tier 1) before org members (tier 2)', async () => {
      const searcher = makeSearcher();
      await seedCacheFor(searcher);

      const meeting = makeMeeting([githubUser({ id: 2, login: 'alice', name: 'Alice In Meeting' })]);
      const results = await searchUsers(searcher, 'al', meeting, 5);

      // The meeting copy of alice (badge 'meeting') wins over the org copy
      // (badge 'org') because tier 1 takes precedence (deduped by login).
      // Allison should still appear from tier 2.
      expect(results.map((s) => s.user.handle)).toEqual(['alice', 'allison']);
      expect(results[0].badge).toBe('meeting');
      expect(results[1].badge).toBe('org');
    });

    it('only consults cached members of orgs the searcher belongs to (ACL)', async () => {
      // Searcher belongs to no orgs — but tc39 cache exists from a prior user.
      // The search must NOT surface tc39 members to this searcher.
      const seeder = makeSearcher({ accountId: 'seeder', handle: 'seeder' });
      await seedCacheFor(seeder);

      // The actual searcher has a separate session with no orgs in cache.
      const searcher = makeSearcher({ accountId: 'searcher', handle: 'searcher', accessToken: 'tok2' });
      // Stub fetch to *only* answer the searcher's own org list (returning
      // an empty list) and refuse anything else — proves no other call happens
      // because the org member candidates are filtered to the empty set.
      let userOrgsCalled = false;
      restoreFetch = setFetchForTesting(async (url) => {
        if (asksForPublicOrgs(url)) {
          userOrgsCalled = true;
          return jsonResponse([]);
        }
        // q=al in:login → tier-3 search. Returns empty so result list stays empty.
        if (url.includes('/search/users')) {
          return jsonResponse({ items: [] });
        }
        throw new Error(`unexpected url: ${url}`);
      });

      const results = await searchUsers(searcher, 'al', undefined, 5);
      expect(results).toEqual([]);
      // The lazy-warm should have triggered the user-orgs lookup.
      // It runs in the background (not awaited inside searchUsers) so we
      // give the microtask queue a tick to settle.
      await new Promise((r) => setTimeout(r, 10));
      expect(userOrgsCalled).toBe(true);
    });

    it('falls through to tier 3 (/search/users) when tiers 1+2 produce fewer than limit', async () => {
      const searcher = makeSearcher();
      await seedCacheFor(searcher);

      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) {
          return jsonResponse({
            items: [
              // Overlap with tier 2 — must be deduped out so the dropdown can
              // still fill from the next tier-3 hit.
              { id: 100, login: 'alice', avatar_url: 'a.png' },
              { id: 300, login: 'allen', avatar_url: 'al.png' },
            ],
          });
        }
        throw new Error(`unexpected url after warm: ${url}`);
      });

      const results = await searchUsers(searcher, 'al', undefined, 3);
      // tier 2: alice (100), allison (101) → 2 hits, less than limit 3.
      // tier 3 returns alice (dup) + allen → only allen survives dedup.
      expect(results.map((s) => s.user.handle)).toEqual(['alice', 'allison', 'allen']);
    });

    it('skips tier 3 when tiers 1+2 already meet the limit', async () => {
      const searcher = makeSearcher();
      await seedCacheFor(searcher);

      let searchCalled = false;
      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) {
          searchCalled = true;
          return jsonResponse({ items: [] });
        }
        throw new Error(`unexpected: ${url}`);
      });

      const results = await searchUsers(searcher, 'al', undefined, 1);
      expect(results.map((s) => s.user.handle)).toEqual(['alice']);
      expect(searchCalled).toBe(false);
    });

    it('drops the access token and returns empty when /search/users returns 401', async () => {
      const searcher = makeSearcher();
      await seedCacheFor(searcher);
      // Above warmed the cache — verify token was set, then make the next
      // search call return 401 and confirm the token gets cleared.
      expect(searcher.session.accessToken).toBe('token-searcher');

      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) {
          return jsonResponse({ message: 'Bad credentials' }, { status: 401 });
        }
        throw new Error(`unexpected: ${url}`);
      });

      // Use a query that won't match cached members so tier 3 must run.
      const results = await searchUsers(searcher, 'zzz', undefined, 5);
      expect(results).toEqual([]);
      expect(searcher.session.accessToken).toBeUndefined();
    });

    it('matches case-insensitively across query and stored login/name', async () => {
      const searcher = makeSearcher();
      // Seed an org cache containing mixed-case logins and names.
      restoreFetch = setFetchForTesting(
        fetchHookForOrgs(['tc39'], {
          tc39: [
            { id: 1, login: 'AliceSmith', name: 'Alice Smith' },
            { id: 2, login: 'bob-jones', name: 'Bob Jones' },
          ],
        }),
      );
      await warmDirectoryForUser(searcher);

      // Stub /search/users so tier 3 doesn't crash on a fall-through.
      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) return jsonResponse({ items: [] });
        throw new Error(`unexpected: ${url}`);
      });

      // Uppercase query against lowercase storage.
      const upperToLower = await searchUsers(searcher, 'BOB', undefined, 5);
      expect(upperToLower.map((s) => s.user.handle)).toEqual(['bob-jones']);

      // Lowercase query against mixed-case storage.
      const lowerToMixed = await searchUsers(searcher, 'alice', undefined, 5);
      expect(lowerToMixed.map((s) => s.user.handle)).toEqual(['AliceSmith']);
    });

    it('matches a space-separated query against a camel-case login', async () => {
      // Real-world case: a typist enters "Samina Husein" but the GitHub
      // login is "SaminaHusein" (no space). The matcher must strip
      // whitespace from both sides so the query still hits — otherwise
      // the space character has no counterpart in the login and even
      // subsequence matching fails.
      const searcher = makeSearcher();
      restoreFetch = setFetchForTesting(
        fetchHookForOrgs(['tc39'], { tc39: [{ id: 1, login: 'SaminaHusein', name: 'Samina Husein' }] }),
      );
      await warmDirectoryForUser(searcher);

      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) return jsonResponse({ items: [] });
        throw new Error(`unexpected: ${url}`);
      });

      // Title-cased query with an internal space — the form a user is
      // most likely to type when they know the display name.
      const titled = await searchUsers(searcher, 'Samina Husein', undefined, 5);
      expect(titled.map((s) => s.user.handle)).toEqual(['SaminaHusein']);

      // Lowercase + space — both axes of normalisation working together.
      const lower = await searchUsers(searcher, 'samina husein', undefined, 5);
      expect(lower.map((s) => s.user.handle)).toEqual(['SaminaHusein']);

      // Regression guard: the no-space form must keep working.
      const collapsed = await searchUsers(searcher, 'saminahusein', undefined, 5);
      expect(collapsed.map((s) => s.user.handle)).toEqual(['SaminaHusein']);
    });

    it('matches across diacritics in either direction', async () => {
      // Diacritic-insensitive matching: NFD-decompose and strip
      // combining marks on both sides so "José" ↔ "Jose" and
      // "Jurgen" ↔ "Jürgen" are equivalent. Covers the case where the
      // typist can't easily produce the accent, *and* the case where
      // the typed query has the accent but the stored field doesn't.
      const searcher = makeSearcher();
      restoreFetch = setFetchForTesting(
        fetchHookForOrgs(['tc39'], {
          tc39: [
            { id: 1, login: 'joseperez', name: 'José Pérez' },
            { id: 2, login: 'jurgenschmidt', name: 'Jurgen Schmidt' },
          ],
        }),
      );
      await warmDirectoryForUser(searcher);

      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) return jsonResponse({ items: [] });
        throw new Error(`unexpected: ${url}`);
      });

      // Stored name has accents; typed query has none.
      const ascii = await searchUsers(searcher, 'Jose Perez', undefined, 5);
      expect(ascii.map((s) => s.user.handle)).toEqual(['joseperez']);

      // Typed query has accent; stored name does not.
      const accented = await searchUsers(searcher, 'Jürgen', undefined, 5);
      expect(accented.map((s) => s.user.handle)).toEqual(['jurgenschmidt']);

      // Both sides accented (round-trip).
      const both = await searchUsers(searcher, 'José', undefined, 5);
      expect(both.map((s) => s.user.handle)).toEqual(['joseperez']);
    });

    it('ranks prefix matches above fuzzy (subsequence) matches within a tier', async () => {
      const searcher = makeSearcher();
      // Org cache contains:
      //   - alice (login prefix "al")
      //   - kallai (login subsequence "al" — k(a)l(l)ai)
      // Both match the query "al" in the login field, but alice is a
      // prefix match while kallai is only a subsequence; alice must rank
      // first in the same tier.
      restoreFetch = setFetchForTesting(
        fetchHookForOrgs(['tc39'], {
          tc39: [
            { id: 1, login: 'kallai' },
            { id: 2, login: 'alice' },
          ],
        }),
      );
      await warmDirectoryForUser(searcher);

      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) return jsonResponse({ items: [] });
        throw new Error(`unexpected: ${url}`);
      });

      const results = await searchUsers(searcher, 'al', undefined, 5);
      expect(results.map((s) => s.user.handle)).toEqual(['alice', 'kallai']);
    });

    it('ranks any prefix match above any non-prefix match across fields', async () => {
      const searcher = makeSearcher();
      // Two candidates:
      //   - "aline": login is only a subsequence match for "ali" and the
      //     name "Alibaba" is an exact prefix match.
      //   - "alibaba": login is a prefix match for "ali"; name has no match.
      // The login-prefix candidate (alibaba) should still beat the
      // name-prefix candidate (aline) because login outweighs name within
      // a class, but BOTH must beat any subsequence-only candidate.
      restoreFetch = setFetchForTesting(
        fetchHookForOrgs(['tc39'], {
          tc39: [
            // login subsequence for "ali" (a-li-ne), name prefix "ali"
            { id: 1, login: 'aline', name: 'Alibaba' },
            // login prefix for "ali"
            { id: 2, login: 'alibaba', name: 'Zed' },
            // pure subsequence (no prefix anywhere)
            { id: 3, login: 'xalix', name: 'Xander' },
          ],
        }),
      );
      await warmDirectoryForUser(searcher);

      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) return jsonResponse({ items: [] });
        throw new Error(`unexpected: ${url}`);
      });

      const results = await searchUsers(searcher, 'ali', undefined, 5);
      // alibaba (login prefix, weight 3) > aline (name prefix, weight 2) >
      // xalix (login subsequence — different class entirely).
      expect(results.map((s) => s.user.handle)).toEqual(['alibaba', 'aline', 'xalix']);
    });

    it('matches against the GitHub `company` field on cached org members', async () => {
      const searcher = makeSearcher();
      await seedCacheFor(searcher);

      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) return jsonResponse({ items: [] });
        throw new Error(`unexpected: ${url}`);
      });

      // 'acme' isn't in any login or display name in the seed; the only
      // way it surfaces a result is via the company field on alice.
      const results = await searchUsers(searcher, 'acme', undefined, 5);
      expect(results.map((s) => s.user.handle)).toContain('alice');
    });

    it('excludes unresolved presenter placeholders (empty avatarUrl) from results', async () => {
      // Agenda import stores presenters whose names didn't bind to a real
      // GitHub user as placeholder rows in meeting.users, marked by an
      // empty `avatarUrl`. Those placeholders must not surface in
      // autocomplete — they have no real identity to bind to.
      const searcher = makeSearcher();
      await seedCacheFor(searcher);

      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) return jsonResponse({ items: [] });
        throw new Error(`unexpected: ${url}`);
      });

      // The meeting holds:
      //   - bob: a normally-resolved meeting user (non-empty avatarUrl).
      //   - 'alice anderson': an unresolved placeholder created by agenda
      //     import. Same login (lowercased) as the real org-cached alice;
      //     without the filter, login dedup in mergeTiered would have the
      //     placeholder shadow the real user.
      //   - 'unknown person': an unresolved placeholder with no real
      //     counterpart in any tier — should simply not appear at all.
      const meeting = makeMeeting([
        githubUser({ id: 3, login: 'bob', name: 'Bob Smith' }),
        placeholderUser('alice anderson'),
        placeholderUser('unknown person'),
      ]);

      // Query 'alice' — the placeholder must be filtered out so the real
      // tier-2 alice (badge 'org') is what comes back.
      const aliceResults = await searchUsers(searcher, 'alice', meeting, 5);
      expect(aliceResults.map((r) => ({ login: r.user.handle, badge: r.badge }))).toEqual([
        { login: 'alice', badge: 'org' },
      ]);

      // Query 'unknown' — the placeholder is the only thing that would
      // match; with the filter, no result.
      const unknownResults = await searchUsers(searcher, 'unknown', meeting, 5);
      expect(unknownResults).toEqual([]);

      // Resolved meeting users still come through normally.
      const bobResults = await searchUsers(searcher, 'bob', meeting, 5);
      expect(bobResults.map((s) => s.user.handle)).toEqual(['bob']);
    });

    it('skips the empty-query tier-3 call (GitHub rejects q=)', async () => {
      const searcher = makeSearcher();
      await seedCacheFor(searcher);

      let searchCalled = false;
      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) {
          searchCalled = true;
          return jsonResponse({ items: [] });
        }
        throw new Error(`unexpected: ${url}`);
      });

      const results = await searchUsers(searcher, '', undefined, 100);
      // All cached org members come back; no upstream search.
      expect(searchCalled).toBe(false);
      expect(results.map((s) => s.user.handle).sort()).toEqual(['alice', 'allison', 'wendy']);
    });
  });

  describe('mock-auth mode', () => {
    beforeEach(() => {
      delete process.env.GITHUB_CLIENT_ID;
    });

    it('returns matches from the static seed list with no network calls', async () => {
      const fetchMock = vi.fn();
      restoreFetch = setFetchForTesting(fetchMock as never);

      const searcher = makeSearcher({ accessToken: undefined });
      const results = await searchUsers(searcher, 'mike', undefined, 5);

      expect(fetchMock).not.toHaveBeenCalled();
      // Anyone whose login, name, or organisation matches "mike" by
      // exact / prefix / substring / subsequence shows up. We don't pin
      // the exact set because the seed regenerates from the live tc39
      // org — just assert each result actually scores against the query.
      expect(results.length).toBeGreaterThan(0);
      for (const r of results) {
        expect(matchesQuery('mike', r.user.handle ?? '', r.user.name, r.user.organisation)).toBe(true);
      }
    });
  });

  describe('resolvePresenterFromDirectory', () => {
    /**
     * Seed an OAuth-mode org cache for the searcher with two tc39 members:
     *   - alice / Alice Anderson / Acme
     *   - allison / Allison Brown / Bumble
     * so a query like "Alice Anderson" has exactly one tier-2 match while
     * "al" has two.
     */
    async function seedOAuthCache(searcher: Searcher) {
      restoreFetch = setFetchForTesting(
        fetchHookForOrgs(['tc39'], {
          tc39: [
            { id: 100, login: 'alice', name: 'Alice Anderson', company: 'Acme' },
            { id: 101, login: 'allison', name: 'Allison Brown', company: 'Bumble' },
          ],
        }),
      );
      await warmDirectoryForUser(searcher);
    }

    /**
     * After warming the cache, swap to a fetch hook that fails any
     * `/search/users` call. The resolver must never invoke tier 3, so any
     * call to that URL is a regression.
     */
    function forbidTier3() {
      restoreFetch = setFetchForTesting(async (url) => {
        if (url.includes('/search/users')) {
          throw new Error('tier 3 (/search/users) must not be invoked by the resolver');
        }
        throw new Error(`unexpected url: ${url}`);
      });
    }

    it('returns the sole tier-1 match', async () => {
      const searcher = makeSearcher();
      await seedOAuthCache(searcher);
      forbidTier3();

      const meeting = makeMeeting([githubUser({ id: 3, login: 'bob', name: 'Bob Smith' })]);
      const hit = resolvePresenterFromDirectory(searcher, 'Bob Smith', meeting);
      expect(hit).not.toBeNull();
      expect(hit?.user.handle).toBe('bob');
      expect(hit?.badge).toBe('meeting');
    });

    it('returns the sole tier-2 match', async () => {
      const searcher = makeSearcher();
      await seedOAuthCache(searcher);
      forbidTier3();

      // "Alice Anderson" only matches Alice — Allison shares the prefix "al"
      // but not the full display name.
      const hit = resolvePresenterFromDirectory(searcher, 'Alice Anderson', undefined);
      expect(hit).not.toBeNull();
      expect(hit?.user.handle).toBe('alice');
      expect(hit?.badge).toBe('org');
    });

    it('returns null when zero candidates match', async () => {
      const searcher = makeSearcher();
      await seedOAuthCache(searcher);
      forbidTier3();

      const hit = resolvePresenterFromDirectory(searcher, 'nonexistent-presenter', undefined);
      expect(hit).toBeNull();
    });

    it('returns null when more than one candidate matches', async () => {
      const searcher = makeSearcher();
      await seedOAuthCache(searcher);
      forbidTier3();

      // Both alice and allison match "al" by login prefix → ambiguous.
      const hit = resolvePresenterFromDirectory(searcher, 'al', undefined);
      expect(hit).toBeNull();
    });

    it('counts a tier-1 + tier-2 overlap on the same user as one match', async () => {
      const searcher = makeSearcher();
      await seedOAuthCache(searcher);
      forbidTier3();

      // Tier 1: meeting copy of alice (same login as the org cache).
      // Tier 2: org copy of alice. mergeTiered dedupes by login, so the
      // resolver still sees exactly one match — and it should resolve.
      // We use a query precise enough that allison (the other org member
      // matching "al") doesn't match.
      const meeting = makeMeeting([githubUser({ id: 2, login: 'alice', name: 'Alice Anderson' })]);
      const hit = resolvePresenterFromDirectory(searcher, 'Alice Anderson', meeting);
      expect(hit).not.toBeNull();
      expect(hit?.user.handle).toBe('alice');
      // Tier 1 wins on overlap.
      expect(hit?.badge).toBe('meeting');
    });

    it('returns null for empty or whitespace-only queries', async () => {
      const searcher = makeSearcher();
      await seedOAuthCache(searcher);
      forbidTier3();

      expect(resolvePresenterFromDirectory(searcher, '', undefined)).toBeNull();
      expect(resolvePresenterFromDirectory(searcher, '   ', undefined)).toBeNull();
    });

    describe('mock-auth mode', () => {
      beforeEach(() => {
        delete process.env.GITHUB_CLIENT_ID;
      });

      it('resolves uniquely against the DEV_USERS seed list with no network calls', async () => {
        const fetchMock = vi.fn();
        restoreFetch = setFetchForTesting(fetchMock as never);

        // "Daniel Ehrenberg" is exactly one DEV_USERS entry (login littledan).
        const searcher = makeSearcher({ accessToken: undefined });
        const hit = resolvePresenterFromDirectory(searcher, 'Daniel Ehrenberg', undefined);

        expect(fetchMock).not.toHaveBeenCalled();
        expect(hit).not.toBeNull();
        expect(hit?.user.handle).toBe('littledan');
      });

      it('returns null when DEV_USERS produces multiple matches', async () => {
        const fetchMock = vi.fn();
        restoreFetch = setFetchForTesting(fetchMock as never);

        // "Daniel" matches at least Daniel Rosenwasser, Daniel Veditz, and
        // Daniel Ehrenberg — 3 hits, far more than 1.
        const searcher = makeSearcher({ accessToken: undefined });
        const hit = resolvePresenterFromDirectory(searcher, 'Daniel', undefined);
        expect(fetchMock).not.toHaveBeenCalled();
        expect(hit).toBeNull();
      });
    });
  });
});
