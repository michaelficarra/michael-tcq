/**
 * The meeting's chairs, at the top of the Agenda tab: a compact stack of
 * their avatars for everyone, and for chairs and admins a "Manage" button
 * opening a dialog to add and remove chairs.
 *
 * The avatars carry each chair's name as alternative and hover text, and
 * pressing them lists every chair (see `AvatarStack`). The dialog is the only
 * place chairs can be removed, which keeps destructive controls out of the
 * agenda itself.
 */

import { useState } from 'react';
import type { User, UserKey } from '@tcq/shared';
import { MAX_CHAIRS, userKey } from '@tcq/shared';
import { useAuth } from '../contexts/AuthContext.js';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { sectionHeading } from './ui/headingStyles.js';
import { fieldSize, textField } from './ui/inputStyles.js';
import { spacing } from '../lib/spacing.js';
import { nameIn } from '../lib/userNames.js';
import { ActionButton } from './ui/ActionButton.js';
import { Dialog } from './ui/Dialog.js';
import { DialogHeader } from './ui/DialogHeader.js';
import { AvatarStack } from './AvatarStack.js';
import { Field } from './ui/Field.js';
import { RemoveButton } from './ui/RemoveButton.js';
import { UserBadge } from './UserBadge.js';
import { UserCombobox, toUserSelection, type SelectedUser } from './UserCombobox.js';

/** Why no more chairs can be added. */
const CHAIRS_FULL_MESSAGE = `A meeting can have at most ${MAX_CHAIRS} chairs.`;

/** `presenting`: whether the agenda is on the presentation stage, where there is nothing to act on. */
export function ChairsSection({ presenting = false }: { presenting?: boolean }) {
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
      <h2 className={sectionHeading}>Chairs</h2>
      <AvatarStack
        userKeys={meeting.chairIds}
        users={meeting.users}
        viewerKey={user ? userKey(user) : null}
        ariaLabel="Chairs"
        size={spacing(6)}
        maxVisible={8}
        pressable={!presenting}
      />
      {canEditChairs && (
        <ActionButton
          look="link"
          onClick={() => setManaging(true)}
          aria-label="Manage chairs"
          className="presentation-hidden"
        >
          Manage
        </ActionButton>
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
 * Lists the chairs, each with a ✕ where the viewer may remove them, and takes
 * new chairs through the username combobox. Removing asks for confirmation in
 * place, on the chair's own row.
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
      <DialogHeader title="Chairs" />
      <ul className="mb-5 divide-y divide-stone-100 dark:divide-stone-800">
        {meeting.chairIds.map((chairId) => {
          const chair = meeting.users[chairId];
          return (
            <li key={chairId} data-focus-home="" className="flex items-center gap-3 py-0.5 min-h-10 text-sm">
              {confirming === chairId ? (
                <>
                  <span className="flex-1 text-label">
                    Remove <bdi>{nameIn(meeting.users, chairId)}</bdi> as a chair?
                  </span>
                  <ActionButton look="text" onClick={() => setConfirming(null)}>
                    Cancel
                  </ActionButton>
                  <ActionButton
                    // Takes the focus from the ✕ that it replaces.
                    autoFocus
                    onClick={(e) => {
                      // It takes the ✕'s place too, so the second press of a
                      // double press on the ✕ would land on it without asking.
                      if (e.detail <= 1) remove(chair);
                    }}
                    unavailable={disconnected}
                    look="danger"
                  >
                    Remove
                  </ActionButton>
                </>
              ) : (
                <>
                  <UserBadge user={chair} size={24} className="flex-1 min-w-0" />
                  {canRemove(chairId) && (
                    <RemoveButton
                      onClick={() => setConfirming(chairId)}
                      unavailable={disconnected}
                      aria-label={`Remove chair ${chair?.handle ?? nameIn(meeting.users, chairId)}`}
                      // Wider still on touch, as there is room for it on both sides.
                      className="pointer-coarse:-mx-3 pointer-coarse:w-13"
                    />
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>

      <Field label="Add a chair" hint={addUnavailable}>
        {({ id, 'aria-describedby': describedBy }) => (
          <UserCombobox
            mode="single"
            id={id}
            meetingId={meeting.id}
            placeholder="username"
            onCommit={add}
            disabled={chairsFull}
            // Not disabled, which would take the focus from whoever is typing.
            held={disconnected !== undefined}
            describedBy={describedBy}
            wrapperClassName="w-full"
            inputClassName={`${textField} ${fieldSize} w-full disabled:opacity-50`}
          />
        )}
      </Field>

      <div className="flex justify-end">
        <ActionButton onClick={onClose} look="primary">
          Done
        </ActionButton>
      </div>
    </Dialog>
  );
}
