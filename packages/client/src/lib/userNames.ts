import { isolate, userDisplayName, type User, type UserKey } from '@tcq/shared';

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

/** The names of several people, in order, as a list, such as "Alice, Bob" (see `nameIn`), each isolated from the next. */
export function namesIn(users: Record<UserKey, User>, keys: readonly UserKey[]): string {
  return keys.map((key) => isolate(nameIn(users, key))).join(', ');
}

/**
 * Several people in the order they are drawn in, wherever the viewer may be
 * among them, as the +1s on an entry are: the viewer first, so that they can
 * tell at a glance that they are there, then the rest in the order given.
 */
export function viewerFirst(keys: readonly UserKey[], viewerKey: UserKey | null): readonly UserKey[] {
  return viewerKey !== null && keys.includes(viewerKey)
    ? [viewerKey, ...keys.filter((key) => key !== viewerKey)]
    : keys;
}

/**
 * Identifies whatever sets the width of a user's badge (see `UserBadge`): a
 * top bar that shortens itself to fit is measured afresh when this changes
 * (see `useStepsToFit`). Empty for nobody.
 */
export function userBadgeContent(user: User | null): string {
  return user ? `${userDisplayName(user)} ${user.organisation} ${user.isPremium}` : '';
}

/**
 * Several people as a sentence, such as "Alice (ACME), Bob", with their
 * organisations and the viewer first, as a `PeopleList` lists them: for a
 * screen reader to describe a tooltip that holds one by.
 */
export function peopleText(keys: readonly UserKey[], users: Record<UserKey, User>, viewerKey: UserKey | null): string {
  return viewerFirst(keys, viewerKey)
    .map((key) => {
      // Typed as always present, but a meeting may lack somebody it refers to.
      const organisation = (users[key] as User | undefined)?.organisation;
      return isolate(nameIn(users, key)) + (organisation ? ` (${isolate(organisation)})` : '');
    })
    .join(', ');
}
