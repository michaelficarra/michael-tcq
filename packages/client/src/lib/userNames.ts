import { userDisplayName, type User, type UserKey } from '@tcq/shared';

/**
 * The name to show for somebody in a meeting (see `userDisplayName`), given
 * their key, or "unknown" if the meeting has no record of them, as their key
 * would mean nothing to a reader.
 */
export function nameIn(users: Record<UserKey, User>, key: UserKey): string {
  // Typed as always present, but a meeting may lack somebody it refers to.
  const user: User | undefined = users[key];
  return user ? userDisplayName(user) : 'unknown';
}
