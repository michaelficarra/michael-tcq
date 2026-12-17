/**
 * Asks before an agenda item or session is deleted, from its ⋯ menu, once the
 * meeting has started: from then on everyone is working from the agenda, and
 * nothing brings an entry back. It names the entry, so that a chair who opened
 * the wrong row's menu, or whose thumb slipped in it, can tell before
 * confirming.
 */

import { isolate, isSession, type AgendaEntry } from '@tcq/shared';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useLastShown } from '../hooks/useLastShown.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ConfirmDialog } from './ui/ConfirmDialog.js';

interface DeleteAgendaEntryDialogProps {
  /** The entry to ask about, as the agenda now has it, or null while the dialog is closed. */
  entry: AgendaEntry | null;
  onConfirm: () => void;
  /** Called however the dialog is dismissed without deleting the entry. */
  onCancel: () => void;
}

export function DeleteAgendaEntryDialog({ entry, onConfirm, onCancel }: DeleteAgendaEntryDialogProps) {
  const disconnected = useDisconnectedReason();
  const shown = useLastShown(entry);

  return (
    <ConfirmDialog
      open={entry !== null}
      title={shown && isSession(shown) ? 'Delete session' : 'Delete agenda item'}
      body={shown && question(shown)}
      confirmLabel="Delete"
      confirmLook="danger"
      unavailable={disconnected}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

/**
 * What the dialog asks about `entry`. Its name is given as plain text, as a
 * link in it would be a control in the dialog, and the first that Tab reaches.
 * A session looks as if it holds the items below it, so the dialog says that
 * they stay.
 */
function question(entry: AgendaEntry): string {
  const name = `“${isolate(plainDisplayText(entry.name))}”`;
  return isSession(entry)
    ? `Delete the session ${name}? This removes it from the agenda for everyone, but not the items in it. You can’t undo it.`
    : `Delete ${name}? This removes it from the agenda for everyone. You can’t undo it.`;
}
