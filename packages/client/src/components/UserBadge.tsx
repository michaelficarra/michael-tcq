/**
 * Displays a user's avatar alongside their name and organisation.
 *
 * The avatar URL is provider-supplied (`user.avatarUrl`) — GitHub synthesises
 * one from the login, other providers supply their own, and some (e.g. ORCID)
 * supply none. When it's empty or fails to load, a generic person silhouette
 * is shown instead. The avatar has a fixed size (via inline style) so it
 * doesn't cause layout reflow when loading or on error.
 */

import type { User } from '@tcq/shared';
import { userDisplayName, userLabel } from '@tcq/shared';

/**
 * The size of an avatar or premium mark: pixels, or any CSS length, such as
 * a length on the spacing scale (see `spacing` in lib/spacing.ts), which
 * grows with the presentation stage.
 */
export type ImageSize = number | string;

/**
 * Data URI for a generic person silhouette fallback avatar.
 * Used when the GitHub avatar fails to load (e.g. nonexistent username).
 * Exported so other components rendering avatars (e.g. the username
 * combobox's chips) can degrade to the same placeholder.
 */
const FALLBACK_AVATAR =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' +
      '<rect width="32" height="32" rx="16" fill="#d6d3d1"/>' +
      '<circle cx="16" cy="12" r="5" fill="#a8a29e"/>' +
      '<path d="M6,28 Q6,20 16,20 Q26,20 26,28" fill="#a8a29e"/>' +
      '</svg>',
  );

interface UserAvatarProps {
  /** Whose avatar to draw. Undefined (someone the meeting has no record of) draws the silhouette. */
  user: User | undefined;
  /** Width and height. */
  size: ImageSize;
  /**
   * Alternative text. Empty, the default, marks the avatar as decorative,
   * which suits an avatar drawn beside the user's name.
   */
  alt?: string;
  /** Hover text. */
  title?: string;
  /** Additional CSS classes. */
  className?: string;
}

/**
 * A user's avatar on its own, as drawn in `UserBadge`: the provider's image
 * at a fixed size, or the silhouette when the provider supplies none or the
 * image fails to load.
 */
export function UserAvatar({ user, size, alt = '', title, className = '' }: UserAvatarProps) {
  return (
    <img
      // Provider-supplied avatar; fall back to the silhouette when the
      // provider has none (empty string).
      src={user?.avatarUrl || FALLBACK_AVATAR}
      alt={alt}
      title={title}
      // Fixed dimensions prevent layout reflow during loading. The
      // attributes take only pixels; the style takes any length.
      width={typeof size === 'number' ? size : undefined}
      height={typeof size === 'number' ? size : undefined}
      style={{ width: size, height: size, minWidth: size, minHeight: size }}
      // Many avatars have a transparent background, so in the high contrast
      // themes they all get a white one, and an edge.
      className={`contrast-edge contrast-more:bg-white rounded-full shrink-0 ${className}`}
      // Show a generic fallback avatar on error instead of hiding
      onError={(e) => {
        const img = e.target as HTMLImageElement;
        // Prevent infinite loop if fallback also fails
        if (!img.src.startsWith('data:')) {
          img.src = FALLBACK_AVATAR;
        }
      }}
    />
  );
}

interface UserNameProps {
  user: User | undefined;
  /** Size of the premium mark: the size of the avatar drawn beside the name. Defaults to 20px. */
  markSize?: ImageSize;
  /** Additional CSS classes for the wrapper. */
  className?: string;
  /** CSS classes for the organisation, in place of `text-body`. Without a colour among them, it has the name's. */
  organisationClassName?: string;
  /** Whether to follow the name with the organisation, as by default, or leave it out for want of room. */
  showOrganisation?: boolean;
  /**
   * Whether to keep to 1 line, however little room `className` leaves, by
   * cutting the organisation short, and then the name. Each is cut at its own
   * end, whichever side its script puts that on, as an element around them all
   * couldn't.
   */
  cutShort?: boolean;
}

/**
 * A user's display name, followed by their premium mark and organisation:
 * the part of `UserBadge` beside the avatar. Used on its own where the
 * avatar is drawn apart from the name, as in the now card's speaker hero and
 * the now strip.
 */
export function UserName({
  user,
  markSize = 20,
  className = '',
  organisationClassName = 'text-body',
  showOrganisation = true,
  cutShort = false,
}: UserNameProps) {
  if (!user) {
    return <span className={`text-body italic ${className}`}>unknown</span>;
  }

  // The display name carries the account identifier AND provider as a title so a
  // hover surfaces who this is and where they came from (e.g. "Alice Anderson" →
  // "@alice · github"). `userDisplayName` falls back to the handle/account id
  // when the name is empty, so the badge never renders an empty label. The title
  // is on an element around the isolated name, whose direction it would
  // otherwise have.
  const name = (
    <span title={userLabel(user)} className={cutShort ? 'flex min-w-0' : undefined}>
      <bdi className={cutShort ? 'truncate' : undefined}>{userDisplayName(user)}</bdi>
    </span>
  );

  // Premium-tier verification mark, shown immediately after the display name
  // (verified-account convention). Sized to match the avatar so it carries visual
  // weight in dense lists (queue entries) as well as roomier headers (current
  // speaker).
  const mark = user.isPremium && (
    <img
      src="/premium.svg"
      alt="Premium"
      title="TCQ Premium™"
      width={typeof markSize === 'number' ? markSize : undefined}
      height={typeof markSize === 'number' ? markSize : undefined}
      style={{ width: markSize, height: markSize }}
      className="premium-badge inline-block align-text-bottom ml-1 shrink-0"
    />
  );

  // Organisation gets a fixed max-width and ellipsis so a long company string
  // doesn't make the badge run off the row. Unless `cutShort`, the username and
  // display name stay un-truncated — those are the identifying labels and need
  // to be readable in full. The space before the organisation is the only place
  // a line may break, so a wrapping name never leaves a "(" behind.
  const organisation = showOrganisation && user.organisation && (
    <span
      className={`whitespace-nowrap ${cutShort ? 'ml-1 flex min-w-0 overflow-hidden' : ''} ${organisationClassName}`}
      title={user.organisation}
    >
      (
      <span dir="auto" className="inline-block max-w-48 truncate align-bottom">
        {user.organisation}
      </span>
      )
    </span>
  );

  return (
    <span className={cutShort ? `flex min-w-0 ${className}` : className}>
      {cutShort ? (
        // Gives way only once there is no organisation left to.
        <span className="flex max-w-full shrink-0 items-center">
          {name}
          {mark}
        </span>
      ) : (
        <>
          {name}
          {mark}
        </>
      )}
      {organisation && <> {organisation}</>}
    </span>
  );
}

interface UserBadgeProps {
  user: User | undefined;
  /** Avatar size. Defaults to 20px. */
  size?: ImageSize;
  /** Additional CSS classes for the wrapper. */
  className?: string;
  /**
   * Additional CSS classes for the name, premium mark, and organisation beside
   * the avatar, as when `sr-only` leaves the avatar to stand for the user.
   */
  nameClassName?: string;
  /** As for `UserName`. */
  organisationClassName?: string;
}

export function UserBadge({
  user,
  size = 20,
  className = '',
  nameClassName = '',
  organisationClassName,
}: UserBadgeProps) {
  return (
    <span className={`inline-flex items-center align-middle gap-1.5 ${className}`}>
      <UserAvatar user={user} size={size} />
      <UserName user={user} markSize={size} className={nameClassName} organisationClassName={organisationClassName} />
    </span>
  );
}
