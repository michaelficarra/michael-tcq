import type { User, UserKey } from '@tcq/shared';
import { MAX_EOM_SUPPORTERS, userDisplayName, userLabel } from '@tcq/shared';
import { UserAvatar } from './UserBadge.js';

/** The most supporters drawn as avatars; the rest are summarised as "+N". */
const MAX_VISIBLE_SUPPORTERS = 4;

/** Why a +1 can't be given while the meeting holds as many as it can. */
const SUPPORT_LIMIT_MESSAGE = `A meeting can hold at most ${MAX_EOM_SUPPORTERS.toLocaleString('en-US')} +1s at a time`;

interface EomSupportProps {
  /** The entry's +1s, oldest first. */
  supporters: readonly UserKey[] | undefined;
  /** The meeting's user records, to draw each supporter. */
  users: Record<UserKey, User>;
  /** The viewer, whose own +1 is drawn first and ringed; null when no one is signed in. */
  viewerKey: UserKey | null;
  /**
   * Given where the viewer may give or withdraw a +1, and called with
   * whether they now want one. Omitted on the viewer's own entries and
   * wherever the +1s are a record rather than open (the current speaker
   * and topic, the log), which show them read-only.
   */
  onToggle?: (supported: boolean) => void;
  /** The entry's topic as plain text, naming it in the button's accessible name. */
  topic?: string;
  /** Whether the meeting holds as many +1s as it can, so none can be given (withdrawing still works). */
  atSupportLimit?: boolean;
  /** Additional CSS classes for the wrapper. */
  className?: string;
}

/**
 * The +1s on an EOM entry: people who agree with its topic and would
 * otherwise have queued the same thing. Rendered after the author's badge
 * wherever an EOM topic appears with its author, so the chair reading it
 * out can see who else supports it.
 *
 * A `·` separates it from the badge, followed by a 👍 toggle (or, when
 * read-only, a plain 👍) and an overlapping stack of the supporters'
 * avatars, which spreads apart while hovered so each can be seen whole and
 * hovered in turn. An avatar has no name beside it, so its hover text
 * carries the name followed by the identifier a badge shows on hover, and
 * its alternative text carries the name.
 *
 * An entry nobody has +1'd shows only the toggle, which presentation mode
 * hides so a projected queue looks as it did before anyone could +1.
 */
export function EomSupport({
  supporters = [],
  users,
  viewerKey,
  onToggle,
  topic,
  atSupportLimit = false,
  className = '',
}: EomSupportProps) {
  if (!onToggle && supporters.length === 0) return null;

  const empty = supporters.length === 0;
  const viewerSupports = viewerKey !== null && supporters.includes(viewerKey);
  const givingDisabled = atSupportLimit && !viewerSupports;

  // The viewer's own +1 leads, so they can tell at a glance that they gave one.
  const ordered = viewerSupports ? [viewerKey, ...supporters.filter((key) => key !== viewerKey)] : supporters;
  const shown = ordered.slice(0, MAX_VISIBLE_SUPPORTERS);
  const hidden = ordered.slice(MAX_VISIBLE_SUPPORTERS);

  const nameOf = (key: UserKey) => (users[key] ? userDisplayName(users[key]) : 'unknown');
  const hoverTextOf = (key: UserKey) =>
    users[key] ? `${userDisplayName(users[key])} (${userLabel(users[key])})` : 'unknown';

  let skin: string;
  if (viewerSupports) {
    skin =
      'border-teal-400 dark:border-teal-600 bg-teal-50 dark:bg-teal-900/30 text-teal-800 dark:text-teal-200 ' +
      'hover:bg-teal-100 dark:hover:bg-teal-900/50';
  } else if (empty) {
    skin =
      'border-dashed border-stone-300 dark:border-stone-600 text-stone-600 dark:text-stone-300 ' +
      'hover:bg-stone-50 dark:hover:bg-stone-800';
  } else {
    skin =
      'border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-600 dark:text-stone-300 ' +
      'hover:bg-stone-50 dark:hover:bg-stone-800';
  }

  return (
    <span
      className={`inline-flex items-center align-middle gap-1.5 ${empty ? 'presentation-hidden' : ''} ${className}`}
    >
      <span aria-hidden="true" className="text-stone-400 dark:text-stone-500">
        ·
      </span>
      {onToggle ? (
        <button
          type="button"
          onClick={() => onToggle(!viewerSupports)}
          disabled={givingDisabled}
          aria-pressed={viewerSupports}
          aria-label={`+1 entry: ${topic ?? ''}`}
          title={givingDisabled ? SUPPORT_LIMIT_MESSAGE : viewerSupports ? 'Withdraw your +1' : '+1 this entry'}
          className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-px text-xs leading-4 transition-colors
                      cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${skin}`}
        >
          {/* Greyed while nobody has +1'd, so an untouched entry reads as an invitation rather than a count. */}
          <span aria-hidden="true" className={empty ? 'grayscale opacity-60' : ''}>
            👍
          </span>
          {empty && <span aria-hidden="true">+1</span>}
        </button>
      ) : (
        <span aria-hidden="true">👍</span>
      )}
      {!empty && (
        <span role="group" aria-label="+1s" className="group/supporters inline-flex items-center">
          {shown.map((key, i) => (
            <UserAvatar
              key={key}
              user={users[key]}
              size={18}
              alt={nameOf(key)}
              title={hoverTextOf(key)}
              // Each ring separates an avatar from the one it overlaps; the
              // viewer's is teal, matching how their own queue entries are marked.
              className={`ring-2 ${key === viewerKey ? 'ring-teal-500' : 'ring-white dark:ring-stone-900'} ${
                i > 0
                  ? '-ml-1.5 group-hover/supporters:ml-1 motion-safe:transition-[margin] motion-safe:duration-150'
                  : ''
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
      )}
    </span>
  );
}
