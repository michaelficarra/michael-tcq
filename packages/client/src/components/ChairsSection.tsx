/**
 * The meeting's chairs, at the top of the Agenda tab: a compact stack of
 * their avatars for everyone, and for chairs and admins a "Manage" button
 * opening a dialog to add and remove chairs.
 *
 * The avatars carry each chair's name as alternative and hover text. The
 * dialog lists them in full, and is the only place chairs can be removed,
 * which keeps destructive controls out of the agenda itself.
 */

import { useState } from 'react';
import type { User, UserKey } from '@tcq/shared';
import { MAX_CHAIRS, userDisplayName, userKey } from '@tcq/shared';
import { useAuth } from '../contexts/AuthContext.js';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { dialogTitleFocus, useNativeDialog } from '../hooks/useNativeDialog.js';
import { AvatarStack } from './AvatarStack.js';
import { UserBadge } from './UserBadge.js';
import { UserCombobox, toUserSelection, type SelectedUser } from './UserCombobox.js';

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
        size={24}
        maxVisible={8}
      />
      {canEditChairs && (
        <button
          type="button"
          onClick={() => setManaging(true)}
          aria-label="Manage chairs"
          className="text-sm font-medium text-teal-700 dark:text-teal-400 hover:text-teal-800 dark:hover:text-teal-300
                     hover:underline cursor-pointer presentation-hidden"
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
 */
function ManageChairsDialog({ open, onClose }: ManageChairsDialogProps) {
  const { meeting } = useMeetingState();
  const { user, isAdmin } = useAuth();
  const socket = useSocket();
  const { dialogRef, renderContents } = useNativeDialog(open, onClose);
  // The chair whose removal awaits confirmation.
  const [confirming, setConfirming] = useState<UserKey | null>(null);

  if (!meeting) return null;
  const chairsFull = meeting.chairIds.length >= MAX_CHAIRS;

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
    <dialog
      ref={dialogRef}
      aria-label="Chairs"
      className="tcq-dialog w-[min(28rem,calc(100vw-2rem))] max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-lg
                 border border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 p-6 text-left
                 shadow-lg dark:shadow-stone-950/50"
    >
      {renderContents && (
        <>
          <h2
            {...dialogTitleFocus}
            className="text-lg font-semibold text-stone-800 dark:text-stone-200 mb-4 outline-none"
          >
            Chairs
          </h2>
          <ul className="mb-5 divide-y divide-stone-100 dark:divide-stone-800">
            {meeting.chairIds.map((chairId) => {
              const chair = meeting.users[chairId];
              return (
                <li key={chairId} className="flex items-center gap-3 py-1.5 min-h-10 text-sm">
                  {confirming === chairId ? (
                    <>
                      <span className="flex-1 text-stone-700 dark:text-stone-300">
                        Remove {chair ? userDisplayName(chair) : chairId} as a chair?
                      </span>
                      <button
                        type="button"
                        onClick={() => remove(chair)}
                        className="bg-red-600 hover:bg-red-700 text-white px-3 py-1 rounded font-medium cursor-pointer"
                      >
                        Remove
                      </button>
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
                        <button
                          type="button"
                          onClick={() => setConfirming(chairId)}
                          aria-label={`Remove chair ${chair?.handle ?? chairId}`}
                          className="text-stone-600 dark:text-stone-300 hover:text-red-700 dark:hover:text-red-400 cursor-pointer"
                        >
                          Remove
                        </button>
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
            wrapperClassName="w-full"
            inputClassName="w-full border border-field rounded px-2 py-1 text-sm
                            dark:bg-stone-700 dark:text-stone-100 disabled:opacity-50"
          />
          {chairsFull && <p className="text-xs text-stone-600 dark:text-stone-300 mt-1">{CHAIRS_FULL_MESSAGE}</p>}

          <div className="flex justify-end mt-5">
            <button
              type="button"
              onClick={onClose}
              className="bg-teal-700 hover:bg-teal-800 text-white px-4 py-1.5 rounded text-sm font-medium cursor-pointer"
            >
              Done
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
