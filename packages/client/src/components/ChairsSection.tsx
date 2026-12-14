/**
 * The meeting's chairs, at the top of the Agenda tab: a compact stack of
 * their avatars for everyone, and for chairs and admins a "Manage" button
 * opening a dialog to add and remove chairs.
 *
 * The avatars carry each chair's name as alternative and hover text. The
 * dialog lists them in full, and is the only place chairs can be removed,
 * which keeps destructive controls out of the agenda itself.
 */

import { useId, useState } from 'react';
import type { User, UserKey } from '@tcq/shared';
import { MAX_CHAIRS, userKey } from '@tcq/shared';
import { useAuth } from '../contexts/AuthContext.js';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';
import { textField } from '../lib/inputStyles.js';
import { spacing } from '../lib/spacing.js';
import { nameIn } from '../lib/userNames.js';
import { ActionButton } from './ActionButton.js';
import { Dialog } from './Dialog.js';
import { AvatarStack } from './AvatarStack.js';
import { UserBadge } from './UserBadge.js';
import { UserCombobox, toUserSelection, type SelectedUser } from './UserCombobox.js';
import { primaryButton } from '../lib/buttonStyles.js';

/** Why no more chairs can be added. */
const CHAIRS_FULL_MESSAGE = `A meeting can have at most ${MAX_CHAIRS} chairs`;

export function ChairsSection() {
  const { meeting } = useMeetingState();
  const { user, isAdmin } = useAuth();
  const isChair = useIsChair();
  const canEditChairs = isChair || isAdmin;
  const [managing, setManaging] = useState(false);

  // Someone who stops being able to edit the chairs (another chair removed
  // them) loses the dialog too; without this it would reopen were they
  // made a chair again.
  if (managing && !canEditChairs) setManaging(false);

  if (!meeting) return null;

  return (
    <section className="flex flex-wrap items-center gap-3" aria-label="Meeting chairs">
      <h2 className="text-sm font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">Chairs</h2>
      <AvatarStack
        userKeys={meeting.chairIds}
        users={meeting.users}
        viewerKey={user ? userKey(user) : null}
        ariaLabel="Chairs"
        size={spacing(6)}
        maxVisible={8}
      />
      {canEditChairs && (
        <button
          type="button"
          onClick={() => setManaging(true)}
          aria-label="Manage chairs"
          className="text-sm font-medium text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300
                     hover:underline contrast-more:underline contrast-more:underline-offset-3 cursor-pointer
                     presentation-hidden"
        >
          Manage
        </button>
      )}
      {canEditChairs && <ManageChairsDialog open={managing} onClose={() => setManaging(false)} />}
    </section>
  );
}

interface ManageChairsDialogProps {
  open: boolean;
  onClose: () => void;
}

/**
 * Lists the chairs, each with a Remove button where the viewer may remove
 * them, and takes new chairs through the username combobox. Removing asks
 * for confirmation in place, on the chair's own row.
 *
 * Regular chairs can't remove themselves, and the server keeps at least one
 * chair; admins may remove anyone, themselves included, even leaving no
 * chairs.
 *
 * Without a connection, the dialog still lists the chairs, but changes none.
 */
function ManageChairsDialog({ open, onClose }: ManageChairsDialogProps) {
  const { meeting } = useMeetingState();
  const { user, isAdmin } = useAuth();
  const socket = useSocket();
  const disconnected = useDisconnectedReason();
  const reasonId = useId();
  // The chair whose removal awaits confirmation.
  const [confirming, setConfirming] = useState<UserKey | null>(null);

  if (!meeting) return null;
  const chairsFull = meeting.chairIds.length >= MAX_CHAIRS;
  const addUnavailable = disconnected ?? (chairsFull ? CHAIRS_FULL_MESSAGE : undefined);

  function canRemove(chairId: UserKey): boolean {
    return isAdmin || !user || userKey(user) !== chairId;
  }

  function remove({ provider, accountId }: User) {
    socket?.emit('meeting:removeChair', { provider, accountId });
    setConfirming(null);
  }

  function add(selection: SelectedUser) {
    socket?.emit('meeting:addChair', { user: toUserSelection(selection) });
  }

  return (
    <Dialog open={open} onClose={onClose} label="Chairs" size="md">
      <h2 {...dialogTitleFocus} className="text-lg font-semibold text-stone-800 dark:text-stone-200 mb-4 outline-none">
        Chairs
      </h2>
      <ul className="mb-5 divide-y divide-stone-100 dark:divide-stone-800">
        {meeting.chairIds.map((chairId) => {
          const chair = meeting.users[chairId];
          return (
            <li key={chairId} data-focus-home="" className="flex items-center gap-3 py-1.5 min-h-10 text-sm">
              {confirming === chairId ? (
                <>
                  <span className="flex-1 text-stone-700 dark:text-stone-300">
                    Remove {nameIn(meeting.users, chairId)} as a chair?
                  </span>
                  <ActionButton
                    onClick={() => remove(chair)}
                    unavailable={disconnected}
                    className="bg-red-600 not-aria-disabled:hover:bg-red-700 text-on-accent px-3 py-1 rounded font-medium
                               cursor-pointer aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                  >
                    Remove
                  </ActionButton>
                  <button
                    type="button"
                    onClick={() => setConfirming(null)}
                    className="text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100 cursor-pointer"
                  >
                    Keep
                  </button>
                </>
              ) : (
                <>
                  <UserBadge user={chair} size={24} className="flex-1 min-w-0" />
                  {canRemove(chairId) && (
                    <ActionButton
                      onClick={() => setConfirming(chairId)}
                      unavailable={disconnected}
                      aria-label={`Remove chair ${chair?.handle ?? nameIn(meeting.users, chairId)}`}
                      className="text-stone-600 dark:text-stone-300 not-aria-disabled:hover:text-red-700
                                 dark:not-aria-disabled:hover:text-red-400 cursor-pointer
                                 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                    >
                      Remove
                    </ActionButton>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>

      <p className="text-xs font-medium text-stone-600 dark:text-stone-400 mb-1">Add a chair</p>
      <UserCombobox
        mode="single"
        meetingId={meeting.id}
        placeholder="username"
        ariaLabel="New chair username"
        onCommit={add}
        disabled={chairsFull}
        // Not disabled, which would take the focus from whoever is typing.
        held={disconnected !== undefined}
        describedBy={addUnavailable && reasonId}
        wrapperClassName="w-full"
        inputClassName={`${textField} w-full px-2 py-1 disabled:opacity-50`}
      />
      {addUnavailable && (
        <p id={reasonId} className="text-xs text-stone-600 dark:text-stone-300 mt-1">
          {addUnavailable}
        </p>
      )}

      <div className="flex justify-end mt-5">
        <button type="button" onClick={onClose} className={`${primaryButton} px-4 py-1.5`}>
          Done
        </button>
      </div>
    </Dialog>
  );
}
