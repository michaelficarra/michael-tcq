import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { githubProvider } from './github.js';

/** Answer every request to GitHub with this status and body. */
function stubGitHub(status: number, body: unknown) {
  const fetchMock = vi.fn(async (_url: string) => Response.json(body, { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Looks an account up in a way that GitHub would answer for another address altogether. */
const IMPOSSIBLE_LOOKUPS = [
  () => githubProvider.resolveByHandle('..'),
  () => githubProvider.resolveByHandle('.'),
  () => githubProvider.resolveByHandle('two words'),
  () => githubProvider.resolveByAccountId!('..'),
  () => githubProvider.resolveByAccountId!('octocat'),
];

describe('looking up a GitHub account', () => {
  beforeEach(() => {
    // Without an OAuth app, lookups are answered from the mock users instead.
    vi.stubEnv('GITHUB_CLIENT_ID', 'client-id');
    vi.stubEnv('GITHUB_CLIENT_SECRET', 'client-secret');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('gives nobody for what can be no account, without asking GitHub', async () => {
    const fetchMock = stubGitHub(200, { current_user_url: 'https://api.github.com/user' });
    for (const lookUp of IMPOSSIBLE_LOOKUPS) expect(await lookUp()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('asks for a username with an underscore, as companies’ managed accounts have', async () => {
    const fetchMock = stubGitHub(200, { id: 1, login: 'alice_example', name: 'Alice', company: null });
    expect(await githubProvider.resolveByHandle('alice_example')).toMatchObject({ handle: 'alice_example' });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  const lookups = [
    { by: 'username', lookUp: () => githubProvider.resolveByHandle('octocat'), path: '/users/octocat' },
    { by: 'id', lookUp: () => githubProvider.resolveByAccountId!('583231'), path: '/user/583231' },
  ];

  describe.each(lookups)('by $by', ({ lookUp, path }) => {
    it('gives its profile', async () => {
      const fetchMock = stubGitHub(200, { id: 583231, login: 'octocat', name: 'The Octocat', company: '@github' });
      expect(await lookUp()).toMatchObject({
        provider: 'github',
        accountId: '583231',
        handle: 'octocat',
        name: 'The Octocat',
      });
      expect(fetchMock.mock.calls[0][0]).toBe(`https://api.github.com${path}`);
    });

    it('gives nobody when GitHub has no such account', async () => {
      stubGitHub(404, { message: 'Not Found' });
      expect(await lookUp()).toBeNull();
    });

    // The caller remembers that there is nobody, but tries again after an error.
    it.each([401, 403, 429, 500, 503])('fails, rather than giving nobody, when GitHub answers %d', async (status) => {
      stubGitHub(status, { message: 'Not now' });
      await expect(lookUp()).rejects.toThrow(`GitHub answered ${status}`);
    });
  });
});
