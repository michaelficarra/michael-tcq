// Who is in a simulated meeting: their accounts, and what part each plays.

import { DEV_USERS } from '@tcq/shared';
import { Directory } from '../providers.mjs';

/** How many of every 20 people have an account with each provider. */
const PROVIDERS = [
  ['github', 14],
  ['google', 2],
  ['microsoft', 2],
  ['discord', 1],
  ['orcid', 1],
];

/** The chance that somebody's organisation has a name in a script that runs from right to left. */
const WRITES_FROM_THE_RIGHT = 0.1;

const ACCOUNT = {
  github: ({ ghid, login }) => ({ accountId: String(ghid), handle: login }),
  google: ({ ghid, login }) => ({ accountId: `1${ghid}`, email: `${login.toLowerCase()}@example.com` }),
  microsoft: ({ ghid, login }) => ({ accountId: `ms-${ghid}`, email: `${login.toLowerCase()}@example.com` }),
  discord: ({ ghid, login }) => ({ accountId: `9${ghid}`, handle: login.toLowerCase() }),
  orcid: ({ ghid }) => ({ accountId: orcid(ghid) }),
};

/** An ORCID iD made from a number, with the check digit that its last place must be. */
function orcid(number) {
  const digits = String(number).padStart(15, '0');
  const total = [...digits].reduce((sum, digit) => (sum + Number(digit)) * 2, 0);
  const check = (12 - (total % 11)) % 11;
  return `${digits}${check === 10 ? 'X' : check}`.replace(/(.{4})(?=.)/g, '$1-');
}

/**
 * `count` people with accounts, in a seeded order, followed by as many again
 * who are only ever named by others.
 */
export function makeAccounts(random, count) {
  const others = PROVIDERS.filter(([provider]) => provider !== 'github');
  const chairsProvider = random.chance(0.25) ? random.weighted(others, ([, share]) => share)[0] : 'github';
  return random
    .shuffle(DEV_USERS)
    .slice(0, count * 2)
    .map((user, i) => {
      // Chairs come first, and name others from the provider that they sign in with themselves.
      const provider = i < 4 ? chairsProvider : random.weighted(PROVIDERS, ([, share]) => share)[0];
      return {
        provider,
        name: user.name || user.login,
        organisation: random.chance(WRITES_FROM_THE_RIGHT) ? 'جامعة المثال' : (user.organisation ?? ''),
        ...ACCOUNT[provider](user),
      };
    });
}

/** Everybody with an account, as the rules in `room.mjs` look them up. */
export class KnownPeople extends Directory {
  #byKey;

  constructor(accounts) {
    super(accounts);
    this.#byKey = new Map(accounts.map((account) => [`${account.provider}:${account.accountId}`, account]));
  }

  has(key) {
    return this.#byKey.has(key);
  }

  get(key) {
    return this.#byKey.get(key);
  }

  /** The key of whoever `reference` names on the server's lists of admins and of premium users. */
  keyByReference(reference) {
    if (this.has(reference)) return reference;
    return this.keyByHandle('github', reference.replace(/^github:/, ''), { users: {} });
  }

  /**
   * The key of whoever somebody with an account at `provider` means by
   * `handle`. A name that nobody has is recorded as it was given.
   */
  keyByHandle(provider, handle, meeting) {
    const sought = handle.toLowerCase();
    const matches = (person) => person.provider === provider && person.handle?.toLowerCase() === sought;
    const inMeeting = Object.keys(meeting.users).find((key) => matches(meeting.users[key]));
    if (inMeeting) return inMeeting;
    // Only GitHub can be asked who has a handle.
    const [key] = provider === 'github' ? ([...this.#byKey].find(([, account]) => matches(account)) ?? []) : [];
    return key ?? `placeholder:${sought}`;
  }
}
