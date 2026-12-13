import { describe, expect, it } from 'vitest';
import type { MeetingState, User } from '@tcq/shared';
import { userKey } from '@tcq/shared';
import { discordProvider } from './discord.js';
import { googleProvider } from './google.js';
import { microsoftProvider } from './microsoft.js';
import { orcidProvider } from './orcid.js';
import type { Searcher } from './provider.js';

const PROVIDERS = [orcidProvider, googleProvider, microsoftProvider, discordProvider];

describe.each(PROVIDERS.map((provider) => [provider.label, provider] as const))(
  'matching the %s users in a meeting',
  (_label, { id, directory }) => {
    const searcher: Searcher = { user: { ...person('Searcher'), isAdmin: false }, session: {} };
    const meeting = { users: usersByKey('José Pérez', 'Jurgen Schmidt', 'Brittany Dionigi') } as MeetingState;

    function person(name: string, provider = id): User {
      return { provider, accountId: name.replaceAll(/\W/g, '-'), name, organisation: '', avatarUrl: '' };
    }
    function usersByKey(...names: string[]) {
      const users = [...names.map((name) => person(name)), person('Jose Perez', 'github')];
      return Object.fromEntries(users.map((user) => [userKey(user), user]));
    }
    const found = (query: string) =>
      directory!.searchUsersLocal(searcher, query, meeting, 5).map((suggestion) => suggestion.user.name);

    it.each([
      ['Jose Perez', 'José Pérez'],
      ['JOSÉP', 'José Pérez'],
      ['Jürgen', 'Jurgen Schmidt'],
      ['jurgenschmidt', 'Jurgen Schmidt'],
    ])('finds "%s" whatever its case, spaces, and accents', (query, name) => {
      expect(found(query)).toEqual([name]);
      expect(directory!.resolvePresenterFromDirectory(searcher, query, meeting)?.user.name).toBe(name);
    });

    // Or an import would give an item to Brittany when its presenter is called Ray.
    it('finds only letters that are together', () => {
      expect(found('ray')).toEqual([]);
      expect(directory!.resolvePresenterFromDirectory(searcher, 'ray', meeting)).toBeNull();
    });

    it('suggests no more than it was asked for, and anybody until there is something to match', () => {
      expect(found('')).toHaveLength(3);
      expect(directory!.searchUsersLocal(searcher, ' ', meeting, 2)).toHaveLength(2);
    });
  },
);
