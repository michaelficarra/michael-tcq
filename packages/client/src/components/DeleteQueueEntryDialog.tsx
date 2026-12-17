/**
 * Asks before a queue entry is deleted, from its ⋯ menu, since an entry holds
 * something its author wrote, and nothing brings it back. It says whose entry
 * it is, and what it says, so that a chair who opened the wrong row's menu, or
 * whose thumb slipped in it, can tell before confirming.
 */

import { isolate, type QueueEntry, type User, type UserKey } from '@tcq/shared';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useLastShown } from '../hooks/useLastShown.js';
import { nameIn } from '../lib/userNames.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ConfirmDialog } from './ui/ConfirmDialog.js';

interface DeleteQueueEntryDialogProps {
  /** The entry to ask about, as the queue now has it, or null while the dialog is closed. */
  entry: QueueEntry | null;
  /** The viewer, whose own entry is called "your entry"; null when no one is signed in. */
  viewerKey: UserKey | null;
  /** The meeting's users, to name the entry's author. */
  users: Readonly<Record<UserKey, User>>;
  onConfirm: () => void;
  /** Called however the dialog is dismissed without deleting the entry. */
  onCancel: () => void;
}

export function DeleteQueueEntryDialog({ entry, viewerKey, users, onConfirm, onCancel }: DeleteQueueEntryDialogProps) {
  const disconnected = useDisconnectedReason();
  const shown = useLastShown(entry);

  return (
    <ConfirmDialog
      open={entry !== null}
      title="Delete queue entry"
      body={
        shown && (
          <>
            {question(shown, shown.userId === viewerKey, nameIn(users, shown.userId))} This removes it from the queue
            for everyone. You can’t undo it.
          </>
        )
      }
      confirmLabel="Delete"
      confirmLook="danger"
      unavailable={disconnected}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

/**
 * What the dialog asks about `entry`. Its topic is given as plain text, as a
 * link in it would be a control in the dialog, and the first that Tab reaches.
 * An entry still being composed has only a placeholder for a topic, which the
 * queue doesn't show either.
 */
function question(entry: QueueEntry, isOwn: boolean, name: string): string {
  const author = isolate(name);
  if (entry.pending) return `Delete the entry that ${isOwn ? 'you’re' : `${author} is`} still writing?`;
  return `Delete ${isOwn ? 'your' : `${author}’s`} entry, “${isolate(plainDisplayText(entry.topic))}”?`;
}
