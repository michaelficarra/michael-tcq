/**
 * GitHub user directory backing the username autocomplete dropdown.
 *
 * Holds two server-wide caches:
 *   - `orgMembers`: org login → set of *public* members of that org,
 *     each enriched with display name and company so autocomplete and
 *     agenda import can resolve real-world names that diverge from the
 *     GitHub login. Filled in two steps: REST `GET /orgs/{org}/public_members`
 *     enumerates the public membership (no `read:org` scope needed),
 *     then a batched GraphQL query against `user(login: ...)` fetches
 *     name + company for up to 100 logins per round-trip. Concealed
 *     members are intentionally not surfaced — we don't request
 *     `read:org` and so cannot read them.
 *   - `userOrgs`: searcher account id → list of org logins the user is *publicly* a
 *     member of. Filled by calling `GET /users/{login}/orgs` with that
 *     user's OAuth token; it lists only public memberships, and unlike
 *     `GET /user/orgs` it needs neither `read:org` nor `user`. Acts as the
 *     ACL when answering autocomplete requests — a searcher can only see
 *     members of orgs they themselves are a public member of.
 *
 * The cache lives only in process memory. On every container restart each
 * instance pays one refresh per active user; that's acceptable for
 * autocomplete and avoids the persistence and security weight of writing
 * cached membership to Firestore.
 *
 * `searchUsers` answers autocomplete requests in three tiers:
 *   1. Users in the same meeting as the searcher (the meeting's `users`
 *      map). Fuzzy match.
 *   2. Public members of orgs the searcher publicly belongs to. Fuzzy match.
 *   3. Global GitHub user search via `/search/users`, only called if the
 *      first two tiers produced fewer than `limit` matches. Capped at
 *      `limit` results so even when every result overlaps with tiers 1/2
 *      after dedup the dropdown can still be filled.
 *
 * Tokens revoked or expired by the user are detected centrally in
 * `githubFetchAs` / `githubGraphqlAs`: any 401 deletes the searcher's
 * `accessToken` so we don't keep retrying with a known-bad credential,
 * and the request silently degrades (returns `null`).
 */

import type { MeetingState, User, UserKey, DirectorySuggestion } from '@tcq/shared';
import { DEV_USERS, asUserKey } from '@tcq/shared';
import { isGitHubConfigured, GITHUB_PROVIDER_ID } from './auth/githubUser.js';
import { warning, info, serialiseError } from './logger.js';
import { PROVIDER_TIMEOUT_MS, type Searcher } from './auth/provider.js';

/** Map an internal (GitHub-shaped) DirectoryUser to the provider-neutral
 *  suggestion returned to callers. The numeric id becomes the accountId. */
function toSuggestion(d: DirectoryUser): DirectorySuggestion {
  return {
    user: {
      provider: GITHUB_PROVIDER_ID,
      accountId: String(d.id),
      handle: d.login,
      name: d.name,
      organisation: d.organisation,
      avatarUrl: d.avatarUrl,
    },
    ...(d.badge ? { badge: d.badge } : {}),
  };
}

/** Compact user record returned by autocomplete and stored in the caches. */
export interface DirectoryUser {
  /** Numeric GitHub user id — the identity used to build the `github:<id>`
   *  key when a suggestion is picked or an import binds to this user. Carried
   *  through every tier but deliberately NOT matched against by the fuzzy
   *  search (only login/name/organisation are scored). */
  id: number;
  /** GitHub login. The value the client submits for chair/presenter entry,
   *  and the secondary dedup key. */
  login: string;
  name: string;
  /**
   * GitHub `company` field if known. Searched against alongside login and
   * name. Empty string when unknown (tiers 2 and 3 don't include it on the
   * data the GitHub list/search endpoints return).
   */
  organisation: string;
  avatarUrl: string;
  /** Source tier — used by the client to render an optional "in this meeting" / "org" badge. */
  badge?: 'meeting' | 'org';
}

interface OrgMembersCacheEntry {
  fetchedAt: number;
  /** Members keyed by lowercased login. */
  members: Map<string, DirectoryUser>;
}

interface UserOrgsCacheEntry {
  fetchedAt: number;
  orgs: string[];
}

/** Directory state — module-scoped so it's shared across all requests. */
const orgMembers = new Map<string, OrgMembersCacheEntry>();
/** Keyed by the searcher's account id (lowercased GitHub login). */
const userOrgs = new Map<string, UserOrgsCacheEntry>();

/**
 * Coalesces concurrent refresh attempts: while one request is already
 * fetching org X (or the org list for user Y), other requests touching the
 * same key just await the same Promise rather than firing a duplicate API
 * call. Cleared when the underlying fetch settles.
 */
const inflightOrgRefresh = new Map<string, Promise<void>>();
const inflightUserOrgsRefresh = new Map<string, Promise<void>>();

/** TTL for both caches — re-fetched on the next request after this elapses. */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 h

/** Soft cap on members fetched per org. 100/page × 10 pages = 1000. */
const MAX_ORG_PAGES = 10;

/** Default dropdown size when callers don't pass a `limit`. */
export const DEFAULT_AUTOCOMPLETE_LIMIT = 10;

// -- Test seam -----------------------------------------------------------
//
// Vitest replaces `globalThis.fetch` per-test in many places; expose a
// settable hook so unit tests can install a deterministic stand-in for the
// fetch used by *this* module without having to monkey-patch globals.
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (input, init) => fetch(input, init);

/** Replace the fetch implementation. Returns a restorer. */
export function setFetchForTesting(impl: FetchLike): () => void {
  const previous = fetchImpl;
  fetchImpl = impl;
  return () => {
    fetchImpl = previous;
  };
}

/** Reset all module state. Tests only. */
export function resetDirectoryForTesting(): void {
  orgMembers.clear();
  userOrgs.clear();
  inflightOrgRefresh.clear();
  inflightUserOrgsRefresh.clear();
}

// -- Token-aware fetch ---------------------------------------------------

/**
 * Call a GitHub API endpoint on the searcher's behalf. On 401 (token
 * revoked, expired, or app uninstalled), delete the token from their session
 * so we don't retry the next request with a known-bad credential, log the
 * event, and return `null`. Callers treat `null` as "no data; degrade
 * silently".
 */
async function githubFetchAs(searcher: Searcher, url: string): Promise<Response | null> {
  if (!searcher.session.accessToken) return null;
  let res: Response;
  try {
    res = await fetchImpl(url, {
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${searcher.session.accessToken}`,
        Accept: 'application/vnd.github+json',
      },
    });
  } catch (err) {
    warning('github_fetch_failed', { url, error: serialiseError(err), account: searcher.user.accountId });
    return null;
  }
  if (res.status === 401) {
    info('github_token_revoked', { account: searcher.user.accountId });
    // express-session stores the session again as it answers the request
    // the session came with, if that is still to come.
    delete searcher.session.accessToken;
    return null;
  }
  return res;
}

/**
 * POST a GraphQL query to GitHub on the user's behalf. Same revocation
 * handling as `githubFetchAs`. Returns the parsed `data` payload on
 * success, `null` on auth/network failure or a GraphQL `errors` response.
 */
async function githubGraphqlAs<T>(
  searcher: Searcher,
  query: string,
  variables: Record<string, unknown>,
): Promise<T | null> {
  if (!searcher.session.accessToken) return null;
  let res: Response;
  try {
    res = await fetchImpl('https://api.github.com/graphql', {
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      method: 'POST',
      headers: {
        Authorization: `Bearer ${searcher.session.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/vnd.github+json',
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch (err) {
    warning('github_graphql_failed', { error: serialiseError(err), account: searcher.user.accountId });
    return null;
  }
  if (res.status === 401) {
    info('github_token_revoked', { account: searcher.user.accountId });
    delete searcher.session.accessToken;
    return null;
  }
  if (!res.ok) {
    warning('github_graphql_failed', { status: res.status, account: searcher.user.accountId });
    return null;
  }
  const body = (await res.json()) as { data?: T; errors?: unknown };
  if (body.errors) {
    warning('github_graphql_errors', { errors: body.errors, account: searcher.user.accountId });
    return null;
  }
  return body.data ?? null;
}

// -- Cache refresh -------------------------------------------------------

function isFresh(fetchedAt: number): boolean {
  return Date.now() - fetchedAt < CACHE_TTL_MS;
}

/**
 * Drop cache entries that have gone unrefreshed for twice the TTL — orgs
 * and users nobody has searched as or for in that time — so the caches
 * don't grow with every account that ever signed in. Run whenever a
 * refresh actually fetches, which is at most once per key per TTL.
 */
function evictStale(cache: Map<string, { fetchedAt: number }>): void {
  const cutoff = Date.now() - 2 * CACHE_TTL_MS;
  for (const [key, entry] of cache) {
    if (entry.fetchedAt < cutoff) cache.delete(key);
  }
}

/**
 * Shape of one entry in the `/orgs/{org}/public_members` REST response.
 * The endpoint returns the standard `SimpleUser` object; the directory
 * only needs id, login, and avatar_url here. Display name and company are
 * filled in by a follow-up GraphQL enrichment query.
 */
interface PublicMemberRest {
  id: number;
  login: string;
  avatar_url: string;
}

/** Per-login enrichment result from the batched GraphQL `user(login: ...)` query. */
interface EnrichedUserNode {
  databaseId: number | null;
  login: string;
  name: string | null;
  company: string | null;
}

/**
 * Maximum logins enriched in one GraphQL request. The alias pattern below
 * generates one field per login; GitHub's GraphQL API caps total node count
 * per request well above this, and keeping the batch at 100 keeps each
 * request a similar shape to a single REST page.
 */
const ENRICH_BATCH_SIZE = 100;

/**
 * GitHub usernames are 1–39 characters of alphanumerics-or-hyphen (no
 * leading or trailing hyphen, no consecutive hyphens). The character set
 * is what matters for safe interpolation into a GraphQL string literal —
 * the regex below is intentionally a permissive superset (allowing
 * leading/consecutive hyphens) because the only goal here is to keep the
 * GraphQL syntactically valid. Anything failing the regex is skipped
 * silently; the public_members data we already have for that user stays.
 */
const SAFE_LOGIN_FOR_GRAPHQL = /^[A-Za-z0-9-]{1,39}$/;

/**
 * Enrich a list of GitHub logins with display name + company via one or
 * more batched GraphQL queries. Each request looks like:
 *
 *   query { u0: user(login: "alice") { databaseId login name company }
 *           u1: user(login: "bob")   { databaseId login name company } ... }
 *
 * which fetches up to `ENRICH_BATCH_SIZE` users in a single HTTP round-trip.
 * Returns a Map keyed by lowercased login; missing entries (404s, deleted
 * users, validation failures) are simply absent and the caller falls back
 * to the basic info it already had.
 */
async function enrichLoginsWithNameAndCompany(
  searcher: Searcher,
  logins: string[],
): Promise<Map<string, EnrichedUserNode>> {
  const out = new Map<string, EnrichedUserNode>();
  for (let i = 0; i < logins.length; i += ENRICH_BATCH_SIZE) {
    const batch = logins.slice(i, i + ENRICH_BATCH_SIZE).filter((l) => SAFE_LOGIN_FOR_GRAPHQL.test(l));
    if (batch.length === 0) continue;
    const aliases = batch
      .map((login, idx) => `u${idx}: user(login: "${login}") { databaseId login name company }`)
      .join('\n  ');
    const query = `query { ${aliases} }`;
    // No variables — the aliases above are statically generated and the
    // login values are character-set-validated, so direct interpolation
    // is safe and avoids the need for dynamic variable declarations.
    const data = await githubGraphqlAs<Record<string, EnrichedUserNode | null>>(searcher, query, {});
    if (!data) continue; // network / auth / GraphQL-errors failure — keep what we have
    for (const node of Object.values(data)) {
      if (node) out.set(node.login.toLowerCase(), node);
    }
  }
  return out;
}

/**
 * Refresh the public membership of one org if stale.
 *
 * Step 1: REST `GET /orgs/{org}/public_members` paginated with
 *   `?per_page=100&page=N`. Yields login + numeric id + avatar URL for
 *   each public member. Stops when a page comes back shorter than
 *   `per_page` (the canonical "no more pages" signal for GitHub's
 *   offset-paginated list endpoints) or when we hit `MAX_ORG_PAGES`.
 *
 * Step 2: batched GraphQL enrichment via `user(login: ...)` aliases —
 *   ~one HTTP round-trip per 100 members — to fill in display name and
 *   company. These would otherwise require an N+1 set of REST
 *   `/users/{login}` calls.
 *
 * Coalesces concurrent refreshes for the same org via `inflightOrgRefresh`.
 */
async function refreshOrgMembers(searcher: Searcher, org: string): Promise<void> {
  const existing = orgMembers.get(org);
  if (existing && isFresh(existing.fetchedAt)) return;

  const inflight = inflightOrgRefresh.get(org);
  if (inflight) return inflight;
  evictStale(orgMembers);

  const refresh: Promise<void> = (async () => {
    // Step 1: enumerate the org's public members.
    const basic: PublicMemberRest[] = [];
    const PER_PAGE = 100;
    for (let page = 1; page <= MAX_ORG_PAGES; page++) {
      const res = await githubFetchAs(
        searcher,
        `https://api.github.com/orgs/${encodeURIComponent(org)}/public_members?per_page=${PER_PAGE}&page=${page}`,
      );
      // null means auth or network failure — preserve any previously cached
      // entry rather than replacing it with an empty set.
      if (!res) return;
      // 404 means the org doesn't exist (or has no public-members listing
      // at all). Leave any previously cached entry untouched.
      if (res.status === 404) return;
      if (!res.ok) {
        warning('github_org_members_fetch_failed', {
          org,
          status: res.status,
          account: searcher.user.accountId,
        });
        return;
      }
      const data = (await res.json()) as PublicMemberRest[];
      basic.push(...data);
      // Short page → last page. The `data.length === 0` case is the
      // empty-org degenerate path (no public members at all) and also
      // exits cleanly here.
      if (data.length < PER_PAGE) break;
    }

    // Step 2: enrich each member with display name + company in batches.
    const enriched = await enrichLoginsWithNameAndCompany(
      searcher,
      basic.map((m) => m.login),
    );

    const members = new Map<string, DirectoryUser>();
    for (const m of basic) {
      const e = enriched.get(m.login.toLowerCase());
      members.set(m.login.toLowerCase(), {
        id: m.id,
        login: m.login,
        // `||` (not `??`) so a whitespace-only `name` from GitHub also
        // falls through to the login — same defensive shape used by
        // `fetchGitHubUser`.
        name: e?.name?.trim() || m.login,
        organisation: e?.company?.trim() ?? '',
        // Use the URL the REST API hands back directly — same as tier 3 does
        // for `/search/users` results. No size suffix; the CSS sizes it.
        avatarUrl: m.avatar_url,
      });
    }
    orgMembers.set(org, { fetchedAt: Date.now(), members });
  })().finally(() => {
    inflightOrgRefresh.delete(org);
  });

  inflightOrgRefresh.set(org, refresh);
  return refresh;
}

/**
 * Refresh the org list for a single user if stale. Coalesces concurrent
 * refreshes via `inflightUserOrgsRefresh`.
 */
async function refreshUserOrgs(searcher: Searcher): Promise<void> {
  const existing = userOrgs.get(searcher.user.accountId);
  if (existing && isFresh(existing.fetchedAt)) return;

  const inflight = inflightUserOrgsRefresh.get(searcher.user.accountId);
  if (inflight) return inflight;
  const { handle } = searcher.user;
  if (!handle) return;
  evictStale(userOrgs);

  const refresh = (async () => {
    // Single page is fine — few people belong to more than 100 orgs. This
    // endpoint lists only the user's *public* org memberships, which is
    // exactly the ACL we want for the reduced-permission directory (a
    // searcher can see members of orgs they publicly belong to, and only
    // those).
    const res = await githubFetchAs(
      searcher,
      `https://api.github.com/users/${encodeURIComponent(handle)}/orgs?per_page=100`,
    );
    if (!res || !res.ok) {
      if (res) warning('github_user_orgs_fetch_failed', { account: searcher.user.accountId, status: res.status });
      return;
    }
    const data = (await res.json()) as Array<{ login: string }>;
    userOrgs.set(searcher.user.accountId, {
      fetchedAt: Date.now(),
      orgs: data.map((o) => o.login),
    });
  })().finally(() => {
    inflightUserOrgsRefresh.delete(searcher.user.accountId);
  });

  inflightUserOrgsRefresh.set(searcher.user.accountId, refresh);
  return refresh;
}

/**
 * Fire-and-forget directory warm for a freshly-logged-in user. Called from
 * the OAuth callback after the session is established. Caller does not
 * await — the redirect lands immediately and this fills the cache in the
 * background. Errors are logged inside the helpers; this function never
 * throws.
 */
export async function warmDirectoryForUser(searcher: Searcher): Promise<void> {
  if (!searcher.session.accessToken) return;
  await refreshUserOrgs(searcher);
  const orgs = userOrgs.get(searcher.user.accountId)?.orgs ?? [];
  // Refresh org members in parallel — each org is independent and the
  // GitHub primary rate limit (5000/hr/user) is generous.
  await Promise.all(orgs.map((org) => refreshOrgMembers(searcher, org)));
}

// -- Fuzzy matching ------------------------------------------------------

/**
 * Score a candidate against a normalised query. Higher is better; 0 means
 * no match. The score has two ranks: a *match-class* bucket (exact >
 * prefix > substring > subsequence) that dominates ordering, and within
 * a class a *field weight* (login > name > organisation) that breaks
 * ties. The buckets are spaced so a prefix match in any field always
 * outranks a substring match in any field, and a substring match in any
 * field always outranks a subsequence ("fuzzy") match in any field.
 *
 * Example: typing "al" puts a candidate whose login starts with "al"
 * above a candidate whose login only matches as a subsequence (e.g.
 * `kallai`), even when the latter would otherwise have scored points
 * elsewhere.
 *
 * Comparisons are case-insensitive, whitespace-insensitive, *and*
 * diacritic-insensitive: both the query and each field are lowercased,
 * have all whitespace stripped, and have diacritics removed before
 * scoring. This lets a typist enter a real-world display name like
 * "Samina Husein" and match the camel-case login "SaminaHusein", or
 * type "Jose" and match a stored name "José". Stripping both sides
 * also preserves the exact-match boost when the query happens to
 * mirror the stored name verbatim. Tuned for the prefix-style typing
 * pattern in autocomplete dropdowns rather than full-text search.
 */
const MATCH_CLASS_EXACT = 10000;
const MATCH_CLASS_PREFIX = 1000;
const MATCH_CLASS_SUBSTRING = 100;
const MATCH_CLASS_SUBSEQUENCE = 10;
// Field weights stay strictly less than the gap between adjacent match
// classes (1000 - 100 = 900) so a higher class always beats any field
// boost from a lower class.
const FIELD_WEIGHT_LOGIN = 3;
const FIELD_WEIGHT_NAME = 2;
const FIELD_WEIGHT_ORG = 1;

function scoreField(query: string, field: string, fieldWeight: number): number {
  if (field.length === 0) return 0;
  if (field === query) return MATCH_CLASS_EXACT + fieldWeight;
  if (field.startsWith(query)) return MATCH_CLASS_PREFIX + fieldWeight;
  if (field.includes(query)) return MATCH_CLASS_SUBSTRING + fieldWeight;
  if (subsequenceMatch(query, field)) return MATCH_CLASS_SUBSEQUENCE + fieldWeight;
  return 0;
}

function scoreMatch(query: string, login: string, name: string, organisation: string): number {
  const q = normaliseForMatch(query);
  if (q.length === 0) return 1; // empty query → everyone matches equally
  return Math.max(
    scoreField(q, normaliseForMatch(login), FIELD_WEIGHT_LOGIN),
    scoreField(q, normaliseForMatch(name), FIELD_WEIGHT_NAME),
    scoreField(q, normaliseForMatch(organisation), FIELD_WEIGHT_ORG),
  );
}

/**
 * Normalise a string for fuzzy matching: NFD-decompose, strip
 * diacritics, lowercase, then drop whitespace. Applied to both sides of
 * every comparison so that "José Pérez", "Jose Perez", and "joseperez"
 * all collapse to the same key.
 *
 * The diacritic step uses Unicode Normalization Form D (UAX #15) to
 * split precomposed letters like "é" into "e" + combining acute, then
 * strips characters with the Unicode `Diacritic` binary property
 * (UAX #44). UTS #10 §11 ("Searching and Matching") describes the
 * theoretically correct mechanism — primary-strength UCA comparison
 * via `Intl.Collator({ sensitivity: 'base' })` — but ECMAScript
 * exposes no UCA-aware substring search (no `usearch`), so it is
 * unusable for our prefix/substring/subsequence pipeline. NFD plus
 * `\p{Diacritic}` is the closest standards-grounded approximation that
 * yields a plain string the existing matcher can run on directly.
 *
 * Known limits: doesn't apply locale-specific equivalences like ß↔ss,
 * Æ↔AE, or Turkish ı↔i — those would need full collation tailoring.
 */
function normaliseForMatch(s: string): string {
  return s
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replaceAll(/\s+/g, '');
}

/** Return true iff every character of `q` appears in `s` in order. */
function subsequenceMatch(q: string, s: string): boolean {
  let i = 0;
  for (let j = 0; j < s.length && i < q.length; j++) {
    if (s[j] === q[i]) i++;
  }
  return i === q.length;
}

/** Return the top-N matches from a candidate list sorted by score desc, ties by login asc. */
function rankMatches(query: string, candidates: DirectoryUser[], limit: number): DirectoryUser[] {
  const scored: Array<{ user: DirectoryUser; score: number }> = [];
  for (const user of candidates) {
    const score = scoreMatch(query, user.login, user.name, user.organisation);
    if (score > 0) scored.push({ user, score });
  }
  scored.sort((a, b) => b.score - a.score || a.user.login.localeCompare(b.user.login));
  return scored.slice(0, limit).map((s) => s.user);
}

// -- Tier collection -----------------------------------------------------

function meetingUserCandidates(meeting: MeetingState | undefined): DirectoryUser[] {
  if (!meeting) return [];
  const out: DirectoryUser[] = [];
  for (const user of Object.values(meeting.users) as User[]) {
    // Only GitHub accounts are autocomplete candidates here (chair/presenter
    // entry is by GitHub handle); skip users from other providers — which
    // also excludes unresolved free-text presenter placeholders, since those
    // carry the `placeholder` provider and so have no real identity to
    // autocomplete onto.
    if (user.provider !== 'github' || !user.handle) continue;
    out.push({
      // accountId is the numeric GitHub id as a string.
      id: Number(user.accountId),
      login: user.handle,
      name: user.name,
      // Meeting-state User objects carry the company string from when the
      // user was first resolved against GitHub — preserve it so the search
      // can match queries like "google".
      organisation: user.organisation,
      avatarUrl: user.avatarUrl,
      badge: 'meeting',
    });
  }
  return out;
}

function orgMemberCandidates(searcherAccountId: string): DirectoryUser[] {
  const orgs = userOrgs.get(searcherAccountId)?.orgs ?? [];
  if (orgs.length === 0) return [];
  // Dedupe across orgs: a user in multiple of the searcher's orgs should
  // only appear once in the candidate pool. Keyed by lowercased login.
  const byLogin = new Map<string, DirectoryUser>();
  for (const org of orgs) {
    const entry = orgMembers.get(org);
    if (!entry) continue;
    for (const member of entry.members.values()) {
      const k = member.login.toLowerCase();
      if (!byLogin.has(k)) byLogin.set(k, { ...member, badge: 'org' });
    }
  }
  return [...byLogin.values()];
}

// -- Tier 3: global GitHub user search -----------------------------------

async function tier3Search(searcher: Searcher, query: string, limit: number): Promise<DirectoryUser[]> {
  if (!searcher.session.accessToken) return [];
  // `+in:login` biases the upstream search toward login matches, which is
  // what the dropdown needs. `per_page` is `limit`, not `limit - already`,
  // because tier-3 hits may overlap with tiers 1/2 and get deduped — asking
  // for `limit` lets the dropdown still fill if every hit overlaps.
  const url = `https://api.github.com/search/users?q=${encodeURIComponent(`${query} in:login`)}&per_page=${limit}&page=1`;
  const res = await githubFetchAs(searcher, url);
  if (!res || !res.ok) return [];
  const data = (await res.json()) as { items?: Array<{ id: number; login: string; avatar_url: string }> };
  if (!data.items) return [];
  return data.items.map((item) => ({
    id: item.id,
    login: item.login,
    // Search results don't include display name or company; degrade to
    // login for the name and leave organisation blank.
    name: item.login,
    organisation: '',
    avatarUrl: item.avatar_url,
  }));
}

// -- Public entry points -------------------------------------------------

/**
 * Tier-1 + tier-2 ranking only. Synchronous — neither candidate source
 * touches the network. Shared by `searchUsers` (which may then escalate
 * to tier 3) and by the agenda-import resolver (which intentionally
 * stops here). Does **not** trigger the background cache refresh; that
 * side-effect is autocomplete-only.
 */
export function searchUsersLocal(
  searcher: Searcher,
  query: string,
  meeting: MeetingState | undefined,
  limit: number,
): DirectorySuggestion[] {
  return searchLocalRaw(searcher, query, meeting, limit).map(toSuggestion);
}

/** Internal tier-1+2 search returning the GitHub-shaped records used for
 *  ranking/dedup. The public `searchUsersLocal` / `searchUsers` map these to
 *  provider-neutral suggestions at the boundary. */
function searchLocalRaw(
  searcher: Searcher,
  query: string,
  meeting: MeetingState | undefined,
  limit: number,
): DirectoryUser[] {
  const tier1 = rankMatches(query, meetingUserCandidates(meeting), limit);

  // Mock-auth mode: tier 2 is backed by the static seed list (acts as
  // the single "org" in dev). In OAuth mode, tier 2 comes from the
  // searcher's org-membership cache.
  const tier2Candidates = isGitHubConfigured()
    ? orgMemberCandidates(searcher.user.accountId)
    : DEV_USERS.map<DirectoryUser>((u) => ({
        id: u.ghid,
        login: u.login,
        name: u.name,
        organisation: u.organisation ?? '',
        avatarUrl: u.avatarUrl,
        badge: 'org',
      }));
  const tier2 = rankMatches(query, tier2Candidates, limit);

  return mergeTiered([tier1, tier2], limit);
}

/**
 * Answer one autocomplete request. Returns up to `limit` deduped users in
 * tier order: meeting users → org members → global search. Never throws.
 * Background-refreshes any stale caches without blocking the response.
 */
export async function searchUsers(
  searcher: Searcher,
  query: string,
  meeting: MeetingState | undefined,
  limit: number = DEFAULT_AUTOCOMPLETE_LIMIT,
): Promise<DirectorySuggestion[]> {
  // Mock-auth mode: no GitHub calls at all. Tier 3 is skipped entirely.
  if (!isGitHubConfigured()) {
    return searchLocalRaw(searcher, query, meeting, limit).map(toSuggestion);
  }

  // Stale caches → kick off a refresh in the background, but answer this
  // request from whatever we have right now. The next request after the
  // refresh settles will see the fresh data.
  const userOrgsEntry = userOrgs.get(searcher.user.accountId);
  if (!userOrgsEntry || !isFresh(userOrgsEntry.fetchedAt)) {
    warmDirectoryForUser(searcher).catch((err) => {
      warning('directory_lazy_warm_failed', { error: serialiseError(err), account: searcher.user.accountId });
    });
  }

  const preTier3 = searchLocalRaw(searcher, query, meeting, limit);

  // Skip tier 3 if tiers 1+2 alone (after dedup) already fill the dropdown.
  if (preTier3.length >= limit) return preTier3.map(toSuggestion);

  // Skip tier 3 for empty queries — `/search/users?q=` is rejected by
  // GitHub, and there's no useful "everyone" fallback to surface anyway.
  if (query.trim().length === 0) return preTier3.map(toSuggestion);

  const tier3 = await tier3Search(searcher, query, limit);
  return mergeTiered([preTier3, tier3], limit).map(toSuggestion);
}

/**
 * Used by agenda import to bind a free-text presenter name to a real
 * user when — and only when — the directory has exactly one tier-1+2
 * match. Tier 3 (global GitHub search) is intentionally skipped: we
 * only auto-bind to people the importer has reason to know.
 */
export function resolvePresenterFromDirectory(
  searcher: Searcher,
  query: string,
  meeting: MeetingState | undefined,
): DirectorySuggestion | null {
  const trimmed = query.trim();
  if (trimmed.length === 0) return null;
  // Ask for two so we can distinguish "exactly one match" from "more than one".
  const results = searchLocalRaw(searcher, trimmed, meeting, 2);
  return results.length === 1 ? toSuggestion(results[0]) : null;
}

/**
 * Concatenate tiers in order, dedupe by numeric id AND by lowercase login
 * (first tier wins), truncate to `limit`. The login fallback matters when a
 * meeting-state record and an org-cache record for the same person carry
 * differing ids — the dropdown should still show one row, with tier 1's
 * (most locally-known) record winning.
 */
function mergeTiered(tiers: DirectoryUser[][], limit: number): DirectoryUser[] {
  const seenId = new Set<number>();
  const seenLogin = new Set<string>();
  const out: DirectoryUser[] = [];
  for (const tier of tiers) {
    for (const user of tier) {
      const lLogin = user.login.toLowerCase();
      if (seenId.has(user.id) || seenLogin.has(lLogin)) continue;
      seenId.add(user.id);
      seenLogin.add(lLogin);
      out.push(user);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

// Re-export so other modules that build UserKey-typed values from a login
// string don't need their own import of asUserKey.
export { asUserKey };
export type { UserKey };
