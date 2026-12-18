/**
 * A list of participants, 1 per line, each with their avatar, name, premium
 * mark, and organisation, for a dark `bubble`: what pressing a stack of
 * avatars opens (see `AvatarStack`), and the tooltip of a poll's option, which
 * lists those who chose it (see `PollReactions`).
 *
 * The viewer comes first, ringed in teal, as in a stack of avatars. Past about
 * 8 lines, the list scrolls, under a scrollbar that always shows (see
 * `ScrollPane`). It stops halfway through a line, so that nobody takes the
 * lines they can see for all there are. Read together, its lines would run
 * each name into the next, so a tooltip that holds it describes what it is
 * about with `peopleText` instead.
 */

import type { User, UserKey } from '@tcq/shared';
import { nameIn, viewerFirst } from '../lib/userNames.js';
import { ScrollPane } from './ScrollPane.js';
import { UserAvatar, UserName } from './UserBadge.js';

/** The size of each avatar, and of each premium mark. */
const AVATAR_SIZE = 20;

interface PeopleListProps {
  /** The participants, in the order to list them, but for the viewer. */
  userKeys: readonly UserKey[];
  /** The meeting's user records, to draw each participant. */
  users: Record<UserKey, User>;
  /** The viewer, who is listed first and ringed; null where nobody is singled out, as in the Log. */
  viewerKey: UserKey | null;
  /** The list's accessible name, where it is more than a tooltip's content. */
  label?: string;
  /** How the keyboard reaches it to scroll it (see `ScrollPane`). */
  keyboard: 'tab' | 'never';
}

export function PeopleList({ userKeys, users, viewerKey, label, keyboard }: PeopleListProps) {
  return (
    // Pulled out over the bubble's padding, by as much as it pads its content,
    // as a scroller cuts off what is drawn past its edges, such as the
    // viewer's ring. On the right, it pads its content more while it
    // overflows, to make room for the scrollbar by the bubble's edge.
    <ScrollPane
      surface="bubble"
      keyboard={keyboard}
      className="-mr-2 -ml-1 max-h-[min(15rem,40dvh)]"
      contentClassName="pr-2 pl-1 in-data-overflows:pr-4"
    >
      <ul aria-label={label}>
        {viewerFirst(userKeys, viewerKey).map((key) => (
          <li key={key} className="flex items-center gap-2 py-1">
            <UserAvatar
              user={users[key]}
              size={AVATAR_SIZE}
              className={key === viewerKey ? 'ring-2 ring-teal-400' : ''}
            />
            {/* `UserName` draws somebody unknown in a colour that is for the page, not for the dark bubble. */}
            {users[key] ? (
              <UserName user={users[key]} markSize={AVATAR_SIZE} organisationClassName="text-stone-300" />
            ) : (
              nameIn(users, key)
            )}
          </li>
        ))}
      </ul>
    </ScrollPane>
  );
}
