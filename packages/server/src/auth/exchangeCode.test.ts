/**
 * What every login provider sends when it exchanges the code that the provider
 * hands back for a token: a provider that leaves anything out refuses every
 * login. Each provider's own tests cover what it makes of the answer.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { discordProvider } from './discord.js';
import { githubProvider } from './github.js';
import { googleProvider } from './google.js';
import { microsoftProvider } from './microsoft.js';
import { orcidProvider } from './orcid.js';
import type { AuthenticationProvider } from './provider.js';

const REDIRECT_URI = 'https://tcq.example.com/auth/provider/callback';

/** Each provider, and whether it then asks for the user's profile with the token. */
const PROVIDERS: [AuthenticationProvider, { fetchesProfile: boolean }][] = [
  [githubProvider, { fetchesProfile: true }],
  [orcidProvider, { fetchesProfile: false }],
  [discordProvider, { fetchesProfile: true }],
  [googleProvider, { fetchesProfile: false }],
  [microsoftProvider, { fetchesProfile: false }],
];

/** A request's body, as the fields it sends. */
function fieldsOf(init: RequestInit): Record<string, unknown> {
  const body = String(init.body);
  return new Headers(init.headers).get('Content-Type') === 'application/json'
    ? JSON.parse(body)
    : Object.fromEntries(new URLSearchParams(body));
}

describe('exchanging a login code', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(PROVIDERS.map(([provider, how]) => [provider.id, provider, how] as const))(
    '%s posts the code and where it was sent, and asks for the profile with the token it gets',
    async (_, provider, { fetchesProfile }) => {
      const requests: { url: string; init: RequestInit }[] = [];
      vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
        requests.push({ url: String(url), init });
        // The token, and then nothing else, so that the exchange stops there.
        return requests.length === 1
          ? Response.json({ access_token: 'the-token' })
          : new Response(null, { status: 500 });
      });

      await provider.exchangeCode('the-code', REDIRECT_URI);

      const [token, profile] = requests;
      expect(token.init.method).toBe('POST');
      expect(fieldsOf(token.init)).toMatchObject({
        code: 'the-code',
        redirect_uri: REDIRECT_URI,
        ...(provider.id === 'github' ? {} : { grant_type: 'authorization_code' }),
      });
      if (fetchesProfile) expect(new Headers(profile.init.headers).get('Authorization')).toBe('Bearer the-token');
    },
  );
});
