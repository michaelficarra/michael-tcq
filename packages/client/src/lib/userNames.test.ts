import { describe, expect, it } from 'vitest';
import type { User, UserKey } from '@tcq/shared';
import { namesIn } from './userNames.js';

const named = (name: string): User => ({
  provider: 'github',
  accountId: name,
  name,
  organisation: '',
  avatarUrl: '',
});

describe('namesIn', () => {
  const users: Record<UserKey, User> = {
    'github:1': named('Alice'),
    'github:2': named('ليلى'),
    'github:3': named('محمد'),
  };

  it('lists the names in the order given', () => {
    expect(namesIn(users, ['github:1', 'github:4'])).toBe('Alice, unknown');
  });

  it('isolates each right-to-left name, as 2 in a row would otherwise change places', () => {
    expect(namesIn(users, ['github:2', 'github:3', 'github:1'])).toBe('\u2068ليلى\u2069, \u2068محمد\u2069, Alice');
  });
});
