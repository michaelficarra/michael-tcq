/**
 * The meeting's title, shown in the nav beside the logo. Every meeting has
 * one; it is the meeting's ID until a chair gives it another.
 *
 * Participants see the title as plain text. Chairs see it as a button that
 * opens the Rename dialog. Hidden below `sm`, where the nav has no room for
 * it.
 */

import { useState } from 'react';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { RenameMeetingDialog } from './RenameMeetingDialog.js';

export function MeetingTitle() {
  const { meeting } = useMeetingState();
  const isChair = useIsChair();
  const socket = useSocket();
  const [renaming, setRenaming] = useState(false);

  // A chair who loses chair status mid-rename can no longer save, so the
  // dialog goes away rather than reopening if they become a chair again.
  if (renaming && !isChair) setRenaming(false);

  if (!meeting) return null;
  const { title } = meeting;

  if (!isChair) {
    return (
      <span
        title={title}
        className="hidden sm:block min-w-0 max-w-64 truncate text-base font-semibold text-stone-800 dark:text-stone-200"
      >
        {title}
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setRenaming(true)}
        title={title}
        // Named explicitly rather than with visually hidden text: Chromium
        // puts a space between flex items when it computes a name, which
        // would read "TC39 plenary , rename meeting". The name begins with
        // the visible title, so speech input finds it.
        aria-label={`${title}, rename meeting`}
        // The title takes exactly the room a participant's does, so the tabs
        // after it don't move for chairs: the negative margins cancel the
        // padding that holds the hover background, and the cap is
        // `max-w-64` plus that padding (the 3 in 67).
        className="hidden sm:inline-flex min-w-0 max-w-67 items-center rounded px-1.5 py-1 -mx-1.5
                   text-base font-semibold text-stone-800 dark:text-stone-200
                   cursor-pointer transition-colors hover:bg-stone-100 dark:hover:bg-stone-800
                   focus-visible:bg-stone-100 dark:focus-visible:bg-stone-800"
      >
        <span className="truncate">{title}</span>
      </button>
      <RenameMeetingDialog
        open={renaming}
        meetingId={meeting.id}
        currentTitle={title}
        onSave={(next) => socket?.emit('meeting:setTitle', { title: next })}
        onClose={() => setRenaming(false)}
      />
    </>
  );
}
