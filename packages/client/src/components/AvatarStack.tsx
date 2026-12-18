import {
  useCallback,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefCallback,
  type RefObject,
  type SyntheticEvent,
} from 'react';
import type { User, UserKey } from '@tcq/shared';
import { isolate, userLabel } from '@tcq/shared';
import { useBubbleFocus } from '../hooks/useBubbleFocus.js';
import { useLeaveGrace } from '../hooks/useLeaveGrace.js';
import { useMenuPlacement } from '../hooks/useMenuPlacement.js';
import { usePopover } from '../hooks/usePopover.js';
import { nameIn, namesIn, viewerFirst } from '../lib/userNames.js';
import { ActionButton } from './ui/ActionButton.js';
import { bubble } from './ui/bubbleStyles.js';
import { PeopleList } from './PeopleList.js';
import { UserAvatar, type ImageSize } from './UserBadge.js';

interface AvatarStackProps {
  /** The people to draw, in order. */
  userKeys: readonly UserKey[];
  /** The meeting's user records, to draw each person. */
  users: Record<UserKey, User>;
  /** The viewer, whose own avatar is drawn first and ringed; null when no one is signed in. */
  viewerKey: UserKey | null;
  /** Accessible name of the group, and of the list that pressing it opens. */
  ariaLabel: string;
  /** Avatar size. */
  size: ImageSize;
  /** The most avatars drawn; the rest are summarised as "and N more". */
  maxVisible: number;
  /** Whether pressing it lists everyone. Not where there is nothing to act on, as in presentation mode. */
  pressable?: boolean;
  /** The button's `tabIndex`, where assistive technology has it elsewhere. */
  tabIndex?: number;
}

/** Pointer presses don't reach a draggable or pressable ancestor, such as the line of a Point of Order. */
const stopPropagation = (e: SyntheticEvent) => e.stopPropagation();

/**
 * A compact, overlapping row of people's avatars: the +1s on an EOM queue
 * entry or a Point of Order, and the meeting's chairs on the Agenda tab.
 *
 * An avatar has no name beside it, so its hover text carries the name
 * followed by the identifier a badge shows on hover, and its alternative text
 * carries the name. The viewer's own avatar leads and is ringed in teal,
 * matching how their own queue entries are marked. Past `maxVisible`, the rest
 * are summarised as "and N more". It is in words because a bare "+N", beside
 * the 👍 of a +1, reads as how many people there are in all.
 *
 * The whole row is a button, which lists everyone in a bubble beside it (see
 * `PeopleList`), as touch and keyboard users can't hover, and "and N more"
 * names nobody. Its name is what it shows: the names of those drawn, and how
 * many more there are. The bubble is a native `popover="auto"`, so a press
 * anywhere else or Esc closes it, and it follows the row as the page scrolls,
 * as a tooltip does. While it is open, the avatars give up their hover text,
 * which would cover it and only say less.
 *
 * It goes as a poll option's tooltip does, too, so that there is only ever 1 of
 * the 2: on a click, and once the mouse has left both it and the row (see
 * `useLeaveGrace`). But not for a finger, which browsers count as leaving as
 * it lifts, nor while whoever has brought the focus into the list from the
 * keyboard is reading it.
 */
export function AvatarStack({
  userKeys,
  users,
  viewerKey,
  ariaLabel,
  size,
  maxVisible,
  pressable = true,
  tabIndex,
}: AvatarStackProps) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const { popoverRef, popoverElementRef, triggerProps, consumeTriggerClick } = usePopover(open, close);
  const { leave, stay } = useLeaveGrace(close);
  const buttonRef = useRef<HTMLButtonElement>(null);
  useMenuPlacement(open, popoverElementRef, buttonRef, 'centre', { follow: true });
  const listId = useId();

  const ordered = viewerFirst(userKeys, viewerKey);
  const shown = ordered.slice(0, maxVisible);
  const hidden = ordered.slice(maxVisible);

  const nameOf = (key: UserKey) => nameIn(users, key);
  const hoverTextOf = (key: UserKey) =>
    users[key] ? `${isolate(nameOf(key))} (${userLabel(users[key])})` : nameOf(key);

  const avatars = shown.map((key, i) => (
    <UserAvatar
      key={key}
      user={users[key]}
      size={size}
      alt={nameOf(key)}
      title={open ? undefined : hoverTextOf(key)}
      // Each ring separates an avatar from the one it overlaps.
      className={`ring-2 ${key === viewerKey ? 'ring-teal-500' : 'ring-white dark:ring-stone-900'} ${
        i > 0 ? '-ml-1.5' : ''
      }`}
    />
  ));
  const moreClasses = 'ml-1 text-xs whitespace-nowrap text-stone-500 dark:text-stone-400 tabular-nums';

  if (!pressable) {
    return (
      <span role="group" aria-label={ariaLabel} className="inline-flex items-center">
        {avatars}
        {hidden.length > 0 && (
          <span title={hidden.map(hoverTextOf).join(', ')} className={moreClasses}>
            and {hidden.length} more
            <span className="sr-only">: {namesIn(users, hidden)}</span>
          </span>
        )}
      </span>
    );
  }

  return (
    // The list is inside, so the pointer is still here while it is on that.
    <span
      role="group"
      aria-label={ariaLabel}
      onPointerEnter={stay}
      onPointerLeave={({ pointerType }) => {
        if (open && pointerType !== 'touch' && !popoverElementRef.current?.querySelector(':focus-visible')) leave();
      }}
      className="inline-flex items-center"
    >
      <ActionButton
        ref={buttonRef}
        look="custom"
        onPointerDown={(e) => {
          triggerProps.onPointerDown();
          e.stopPropagation();
        }}
        onClick={() => {
          if (!consumeTriggerClick()) setOpen(!open);
        }}
        aria-label={namesIn(users, shown) + (hidden.length > 0 ? `, and ${hidden.length} more` : '')}
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        tabIndex={tabIndex}
        className="group/stack inline-flex cursor-pointer items-center rounded-full"
      >
        {avatars}
        {/* Underlined as the `link` look is, whichever part of the button is
            hovered, as they are all pressed together. */}
        {hidden.length > 0 && (
          <span className={`${moreClasses} contrast-underline group-hover/stack:underline`}>
            and {hidden.length} more
          </span>
        )}
      </ActionButton>
      {open && (
        <StackList id={listId} popoverRef={popoverRef} popoverElementRef={popoverElementRef} onClose={close}>
          <PeopleList userKeys={userKeys} users={users} viewerKey={viewerKey} label={ariaLabel} keyboard="tab" />
        </StackList>
      )}
    </span>
  );
}

interface StackListProps {
  id: string;
  /** `usePopover`'s, for the bubble. */
  popoverRef: RefCallback<HTMLElement>;
  /** `usePopover`'s, which holds the bubble. */
  popoverElementRef: RefObject<HTMLElement | null>;
  /** Puts it away. */
  onClose: () => void;
  children: ReactNode;
}

/**
 * The bubble, while it is open. A component of its own, as React removes the
 * elements of a component's children before the component's own effects
 * clean up, so only the bubble's own can give the focus back from it (see
 * `useBubbleFocus`) while it is still in the page.
 */
function StackList({ id, popoverRef, popoverElementRef, onClose, children }: StackListProps) {
  const focusProps = useBubbleFocus(popoverElementRef, true);
  return (
    <div
      ref={popoverRef}
      id={id}
      popover="auto"
      {...focusProps}
      // Rendered beside the button, inside whatever holds that, such as a line
      // that a press anywhere follows, so it keeps its presses to itself. A
      // click puts it away, as nothing in it can be pressed.
      onPointerDown={stopPropagation}
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
      className={`${bubble} max-w-[min(30rem,calc(100vw-1rem))]`}
    >
      {children}
    </div>
  );
}
