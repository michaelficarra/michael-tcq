// The accounts of the simulated people with each sign-in provider, and what
// those providers' APIs say about them. The server runs its real sign-in and
// lookup code against these answers (see `serverPreload.mjs`), so that people
// sign in as they do in production, looking somebody up takes time, and names
// change between one sign-in and the next.

/** Settings with which the server offers every provider. The values mean nothing outside the simulation. */
export const PROVIDER_ENV = Object.fromEntries(
  ['GITHUB', 'GOOGLE', 'ORCID', 'DISCORD', 'MICROSOFT'].flatMap((provider) => [
    [`${provider}_CLIENT_ID`, 'simulated'],
    [`${provider}_CLIENT_SECRET`, 'simulated'],
  ]),
);
// Set apart from the developer's own settings files, which these take precedence over.
PROVIDER_ENV.ORCID_BASE_URL = 'https://orcid.org';

/** The organisation whose members GitHub suggests. */
const ORGANISATION = 'simulated-committee';

/** A token that names `claims`, which the server reads without checking who signed it. */
const idToken = (claims) => `.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.`;

const ok = (body) => ({ status: 200, body });
const NOT_FOUND = { status: 404, body: { message: 'Not Found' } };
const NOT_ALLOWED = { status: 401, body: { message: 'Bad credentials' } };

/**
 * An account: `provider`, `accountId`, `name`, `organisation`, and, where the
 * provider has them, `handle` and `email`. Its `accountId` doubles as the code
 * and the token with which its owner signs in.
 */
export class Directory {
  #accounts;

  constructor(accounts) {
    this.#accounts = accounts;
  }

  /** Everybody with an account. */
  get accounts() {
    return this.#accounts;
  }

  /** The account of `provider` that `matches`. */
  #find(provider, matches) {
    return this.#accounts.find((account) => account.provider === provider && matches(account));
  }

  /** What a provider answers to a request from the server. */
  answer({ url, authorization, body }) {
    const { host, pathname, searchParams } = new URL(url);
    const form = new URLSearchParams(body);
    const token = authorization?.replace(/^Bearer /, '');
    const byCode = (provider) => this.#find(provider, ({ accountId }) => accountId === form.get('code'));

    switch (host) {
      case 'github.com':
        return ok({ access_token: JSON.parse(body).code });
      case 'api.github.com':
        return this.#answerGitHub(pathname, searchParams, token, body);
      case 'oauth2.googleapis.com': {
        const account = byCode('google');
        if (!account) return NOT_ALLOWED;
        const { accountId: sub, name, email, organisation: hd } = account;
        return ok({ id_token: idToken({ sub, name, email, hd }) });
      }
      case 'login.microsoftonline.com': {
        const account = byCode('microsoft');
        if (!account) return NOT_ALLOWED;
        const { accountId: sub, name, email } = account;
        return ok({ id_token: idToken({ sub, name, email, preferred_username: email }) });
      }
      case 'discord.com': {
        if (pathname.endsWith('/token')) return ok({ access_token: form.get('code') });
        const account = this.#find('discord', ({ accountId }) => accountId === token);
        return account
          ? ok({ id: account.accountId, username: account.handle, global_name: account.name, avatar: null })
          : NOT_ALLOWED;
      }
      case 'orcid.org': {
        if (form.get('grant_type') === 'client_credentials') return ok({ access_token: 'public', expires_in: 3600 });
        const account = byCode('orcid');
        return account ? ok({ orcid: account.accountId, name: account.name }) : NOT_ALLOWED;
      }
      case 'pub.orcid.org':
        return this.#answerOrcid(pathname, searchParams);
      default:
        throw new Error(`The server made a request that no simulated provider answers: ${url}`);
    }
  }

  #answerGitHub(pathname, searchParams, token, body) {
    const members = this.#accounts.filter(({ provider }) => provider === 'github');
    const profile = ({ accountId, handle, name, organisation }) => ({
      id: Number(accountId),
      login: handle,
      name,
      company: organisation,
      avatar_url: `https://avatars.githubusercontent.com/u/${accountId}`,
    });
    const find = (matches) => {
      const account = members.find(matches);
      return account ? ok(profile(account)) : NOT_FOUND;
    };

    if (pathname === '/user') return find(({ accountId }) => accountId === token);
    if (/^\/users\/[^/]+\/orgs$/.test(pathname)) return ok([{ login: ORGANISATION }]);
    if (pathname === `/orgs/${ORGANISATION}/public_members`) {
      const [page, perPage] = [Number(searchParams.get('page')), Number(searchParams.get('per_page'))];
      return ok(members.slice((page - 1) * perPage, page * perPage).map(profile));
    }
    if (pathname === '/graphql') {
      const { query } = JSON.parse(body);
      const asked = [...query.matchAll(/(\w+): user\(login: "([^"]+)"\)/g)];
      return ok({
        data: Object.fromEntries(
          asked.map(([, alias, login]) => {
            const { id, ...rest } = profile(members.find(({ handle }) => handle === login));
            return [alias, { databaseId: id, ...rest }];
          }),
        ),
      });
    }
    if (pathname === '/search/users') {
      const typed = searchParams.get('q').split(' ')[0].toLowerCase();
      const found = members.filter(({ handle }) => handle.toLowerCase().includes(typed));
      return ok({ items: found.slice(0, Number(searchParams.get('per_page'))).map(profile) });
    }
    const [, kind, value] = pathname.split('/');
    const sought = decodeURIComponent(value).toLowerCase();
    if (kind === 'users') return find(({ handle }) => handle.toLowerCase() === sought);
    if (kind === 'user') return find(({ accountId }) => accountId === sought);
    throw new Error(`The server asked GitHub something that the simulation doesn't answer: ${pathname}`);
  }

  #answerOrcid(pathname, searchParams) {
    if (pathname.includes('expanded-search')) {
      const typed = searchParams.get('q').toLowerCase();
      const found = this.#accounts.filter(
        ({ provider, name }) => provider === 'orcid' && name.toLowerCase().includes(typed),
      );
      return ok({
        'expanded-result': found.map(({ accountId, name, organisation }) => ({
          'orcid-id': accountId,
          'credit-name': name,
          'institution-name': [organisation],
        })),
      });
    }
    const account = this.#find('orcid', ({ accountId }) => pathname.includes(`/${accountId}/`));
    if (!account) return NOT_FOUND;
    return ok({
      person: { name: { 'credit-name': { value: account.name } }, emails: { email: [] } },
      'activities-summary': {
        employments: {
          'affiliation-group': [
            { summaries: [{ 'employment-summary': { organization: { name: account.organisation } } }] },
          ],
        },
      },
    });
  }
}
