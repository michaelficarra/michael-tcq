import type { User, UserKey } from '@tcq/shared';
import { MAX_SUPPORTERS } from '@tcq/shared';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import type { Unavailable } from '../lib/unavailable.js';
import { ActionButton } from './ActionButton.js';
import { AvatarStack } from './AvatarStack.js';
import type { ImageSize } from './UserBadge.js';

/** The most supporters drawn as avatars; the rest are summarised as "and N more". */
const MAX_VISIBLE_SUPPORTERS = 4;

/** Why a +1 can't be given while the meeting holds as many as it can. */
const SUPPORT_LIMIT_MESSAGE = `A meeting can hold at most ${MAX_SUPPORTERS.toLocaleString('en-US')} +1s at a time`;

interface EomSupportProps {
  /** The +1s, oldest first. */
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
  /** The topic, or the reason for a point of order, as plain text, for the button's accessible name. */
  topic?: string;
  /** What the +1s are on, as the button names it. */
  noun?: 'entry' | 'point of order';
  /** Whether the meeting holds as many +1s as it can, so none can be given (withdrawing still works). */
  atSupportLimit?: boolean;
  /** Why the button can't be used for the moment, whatever the limit. */
  held?: Unavailable;
  /**
   * Count the supporters rather than drawing them, in a button big enough for
   * a fingertip, for a line of a phone's width.
   */
  countOnly?: boolean;
  /** The button's `tabIndex`, where assistive technology has it elsewhere. */
  tabIndex?: number;
  /** Size of the supporters' avatars. Defaults to 18px. */
  avatarSize?: ImageSize;
  /** Additional CSS classes for the wrapper. */
  className?: string;
}

/**
 * The +1s on an EOM entry: people who agree with its topic and would
 * otherwise have queued the same thing. Rendered after the author's badge
 * wherever an EOM topic appears with its author, so the chair reading it
 * out can see who else supports it. A point of order has the same, from the
 * people who have the same problem.
 *
 * A `·` separates it from the badge, followed by a 👍 toggle (or, when
 * read-only, a plain 👍) and an `AvatarStack` of the supporters, the
 * viewer's own +1 leading so they can tell at a glance that they gave one.
 *
 * An entry nobody has +1'd shows only the toggle, or, read-only, nothing.
 */
export function EomSupport({
  supporters = [],
  users,
  viewerKey,
  onToggle,
  topic,
  noun = 'entry',
  atSupportLimit = false,
  held,
  countOnly = false,
  tabIndex,
  avatarSize = 18,
  className = '',
}: EomSupportProps) {
  const disconnected = useDisconnectedReason();
  if (!onToggle && supporters.length === 0) return null;

  const empty = supporters.length === 0;
  const viewerSupports = viewerKey !== null && supporters.includes(viewerKey);

  let skin: string;
  if (viewerSupports) {
    skin =
      'border-teal-400 dark:border-teal-600 bg-teal-50 dark:bg-teal-900/30 text-teal-800 dark:text-teal-200 ' +
      'not-aria-disabled:hover:bg-teal-100 dark:not-aria-disabled:hover:bg-teal-900/50';
  } else if (empty) {
    skin =
      'border-dashed border-stone-300 dark:border-stone-600 text-stone-600 dark:text-stone-300 ' +
      'contrast-more:border-solid contrast-more:not-aria-disabled:hover:bg-stone-100 ' +
      'not-aria-disabled:hover:bg-stone-50 dark:not-aria-disabled:hover:bg-stone-800';
  } else {
    skin =
      'border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 text-stone-600 dark:text-stone-300 ' +
      'contrast-more:not-aria-disabled:hover:bg-stone-100 ' +
      'not-aria-disabled:hover:bg-stone-50 dark:not-aria-disabled:hover:bg-stone-800';
  }

  const button = {
    onClick: () => onToggle?.(!viewerSupports),
    unavailable: disconnected ?? (atSupportLimit && !viewerSupports ? SUPPORT_LIMIT_MESSAGE : held),
    'aria-pressed': viewerSupports,
    title: viewerSupports ? 'Withdraw your +1' : `+1 this ${noun}`,
    tabIndex,
  } as const;
  const name = `+1 ${noun}: ${topic ?? ''}`;

  if (countOnly) {
    const pill = `inline-flex h-9 items-center gap-1 rounded-full border px-2.5 text-xs tabular-nums ${className}`;
    const contents = (
      <>
        <span aria-hidden="true" className={empty ? 'grayscale opacity-60 contrast-more:opacity-100' : ''}>
          👍
        </span>{' '}
        {empty ? '+1' : supporters.length}
      </>
    );
    if (!onToggle) {
      return (
        <span role="img" aria-label={`+1s: ${supporters.length}`} className={`${pill} border-transparent`}>
          {contents}
        </span>
      );
    }
    return (
      <ActionButton
        {...button}
        aria-label={empty ? name : `${name} (${supporters.length} so far)`}
        className={`${pill} cursor-pointer transition-colors select-none aria-disabled:cursor-not-allowed
                    aria-disabled:opacity-50 ${skin}`}
      >
        {contents}
      </ActionButton>
    );
  }

  return (
    <span className={`inline-flex items-center align-middle gap-1.5 ${className}`}>
      <span aria-hidden="true" className="text-stone-400 dark:text-stone-500">
        ·
      </span>
      {onToggle ? (
        <ActionButton
          {...button}
          aria-label={name}
          className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-px text-xs leading-4 transition-colors
                      cursor-pointer select-none aria-disabled:cursor-not-allowed aria-disabled:opacity-50 ${skin}`}
        >
          {/* Greyed while nobody has +1'd, so an untouched entry reads as an invitation rather than a count. */}
          <span aria-hidden="true" className={empty ? 'grayscale opacity-60 contrast-more:opacity-100' : ''}>
            👍
          </span>
          {empty && <span aria-hidden="true">+1</span>}
        </ActionButton>
      ) : (
        <span aria-hidden="true">👍</span>
      )}
      {!empty && (
        <AvatarStack
          userKeys={supporters}
          users={users}
          viewerKey={viewerKey}
          ariaLabel="+1s"
          size={avatarSize}
          maxVisible={MAX_VISIBLE_SUPPORTERS}
        />
      )}
    </span>
  );
}
