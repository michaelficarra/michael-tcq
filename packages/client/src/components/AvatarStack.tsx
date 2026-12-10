import type { User, UserKey } from '@tcq/shared';
import { userDisplayName, userLabel } from '@tcq/shared';
import { UserAvatar, type ImageSize } from './UserBadge.js';

interface AvatarStackProps {
  /** The people to draw, in order. */
  userKeys: readonly UserKey[];
  /** The meeting's user records, to draw each person. */
  users: Record<UserKey, User>;
  /** The viewer, whose own avatar is drawn first and ringed; null when no one is signed in. */
  viewerKey: UserKey | null;
  /** Accessible name of the group. */
  ariaLabel: string;
  /** Avatar size. */
  size: ImageSize;
  /** The most avatars drawn; the rest are summarised as "+N". */
  maxVisible: number;
}

/**
 * A compact, overlapping row of people's avatars: the +1s on an EOM queue
 * entry, and the meeting's chairs on the Agenda tab.
 *
 * The avatars spread apart while the row is hovered, so each can be seen
 * whole and hovered in turn. An avatar has no name beside it, so its hover
 * text carries the name followed by the identifier a badge shows on hover,
 * and its alternative text carries the name. The viewer's own avatar leads
 * and is ringed in teal, matching how their own queue entries are marked.
 * Past `maxVisible`, the rest are summarised as "+N", naming them on hover
 * and to screen readers.
 */
export function AvatarStack({ userKeys, users, viewerKey, ariaLabel, size, maxVisible }: AvatarStackProps) {
  const ordered =
    viewerKey !== null && userKeys.includes(viewerKey)
      ? [viewerKey, ...userKeys.filter((key) => key !== viewerKey)]
      : userKeys;
  const shown = ordered.slice(0, maxVisible);
  const hidden = ordered.slice(maxVisible);

  const nameOf = (key: UserKey) => (users[key] ? userDisplayName(users[key]) : 'unknown');
  const hoverTextOf = (key: UserKey) =>
    users[key] ? `${userDisplayName(users[key])} (${userLabel(users[key])})` : 'unknown';

  return (
    <span role="group" aria-label={ariaLabel} className="group/avatars inline-flex items-center">
      {shown.map((key, i) => (
        <UserAvatar
          key={key}
          user={users[key]}
          size={size}
          alt={nameOf(key)}
          title={hoverTextOf(key)}
          // Each ring separates an avatar from the one it overlaps.
          className={`ring-2 ${key === viewerKey ? 'ring-teal-500' : 'ring-white dark:ring-stone-900'} ${
            i > 0 ? '-ml-1.5 group-hover/avatars:ml-1 motion-safe:transition-[margin] motion-safe:duration-150' : ''
          }`}
        />
      ))}
      {hidden.length > 0 && (
        <span
          title={hidden.map(hoverTextOf).join(', ')}
          className="ml-1 text-xs text-stone-500 dark:text-stone-400 tabular-nums"
        >
          <span aria-hidden="true">+{hidden.length}</span>
          <span className="sr-only">
            and {hidden.length} more: {hidden.map(nameOf).join(', ')}
          </span>
        </span>
      )}
    </span>
  );
}
