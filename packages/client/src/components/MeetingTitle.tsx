/**
 * The meeting's title, shown in the nav beside the logo. Every meeting has
 * one; it is the meeting's ID until a chair gives it another.
 *
 * Participants see the title as plain text. Chairs see it as a button that
 * opens the Rename dialog. It truncates when the nav runs out of room, as on
 * a phone.
 *
 * Either way it is the page's `<h1>`, as it names the page, so that a screen
 * reader that lists the headings, or jumps to the main one, learns which
 * meeting this is. The heading is the item in the nav's grid, so it is what
 * must be able to shrink (`min-w-0`) for the title in it to be cut short.
 */

import { useState } from 'react';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { ActionButton } from './ui/ActionButton.js';
import { RenameMeetingDialog } from './RenameMeetingDialog.js';

export function MeetingTitle() {
  const { meeting } = useMeetingState();
  const isChair = useIsChair();
  const disconnected = useDisconnectedReason();
  const [renaming, setRenaming] = useState(false);

  // A chair who loses chair status mid-rename can no longer save, so the
  // dialog goes away rather than reopening if they become a chair again.
  if (renaming && !isChair) setRenaming(false);

  if (!meeting) return null;
  const { title } = meeting;

  if (!isChair) {
    return (
      <h1 className="min-w-0">
        <bdi title={title} className="block truncate text-base font-semibold text-title">
          {title}
        </bdi>
      </h1>
    );
  }

  return (
    <>
      <h1 className="flex min-w-0">
        <ActionButton
          look="custom"
          onClick={() => setRenaming(true)}
          unavailable={disconnected}
          title={title}
          // Named explicitly rather than with visually hidden text: Chromium
          // puts a space between flex items when it computes a name, which
          // would read "TC39 plenary , rename meeting". The name begins with
          // the visible title, so speech input finds it.
          aria-label={`${title}, rename meeting`}
          // The title takes exactly the room a participant's does, so the tabs
          // after it don't move for chairs: the negative margins cancel the
          // padding that holds the hover background. It isn't greyed out while
          // it can't be used, as it is still the title.
          className="tcq-meeting-title inline-flex min-w-0 items-center rounded-control px-1.5 py-1 -mx-1.5
                     text-base font-semibold text-title
                     cursor-pointer transition-colors not-aria-disabled:hover:bg-stone-100
                     dark:not-aria-disabled:hover:bg-stone-800 aria-disabled:cursor-not-allowed
                     focus-visible:bg-stone-100 dark:focus-visible:bg-stone-800"
        >
          <bdi className="truncate">{title}</bdi>
        </ActionButton>
      </h1>
      <RenameMeetingDialog
        open={renaming}
        meetingId={meeting.id}
        currentTitle={title}
        onClose={() => setRenaming(false)}
      />
    </>
  );
}
