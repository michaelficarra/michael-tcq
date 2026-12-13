/**
 * Asks before an agenda item or session is deleted, from its ⋯ menu, once the
 * meeting has started: from then on everyone is working from the agenda, and
 * nothing brings an entry back. It names the entry, so that a chair who opened
 * the wrong row's menu, or whose thumb slipped in it, can tell before
 * confirming.
 */

import { useState } from 'react';
import { isSession, type AgendaEntry } from '@tcq/shared';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ConfirmDialog } from './ConfirmDialog.js';

interface DeleteAgendaEntryDialogProps {
  /** The entry to ask about, as the agenda now has it, or null while the dialog is closed. */
  entry: AgendaEntry | null;
  onConfirm: () => void;
  /** Called however the dialog is dismissed without deleting the entry. */
  onCancel: () => void;
}

export function DeleteAgendaEntryDialog({ entry, onConfirm, onCancel }: DeleteAgendaEntryDialogProps) {
  const disconnected = useDisconnectedReason();

  // The last entry asked about, which the dialog goes on naming through its
  // closing animation. Adjusted while rendering.
  const [shown, setShown] = useState(entry);
  if (entry !== null && entry !== shown) setShown(entry);

  return (
    <ConfirmDialog
      open={entry !== null}
      title={shown && isSession(shown) ? 'Delete Session' : 'Delete Agenda Item'}
      body={shown && question(shown)}
      confirmLabel="Delete"
      confirmVariant="red"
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
  const name = `“${plainDisplayText(entry.name)}”`;
  const consequence = 'This removes it from the agenda for everyone, and can’t be undone.';
  return isSession(entry)
    ? `Delete the session ${name}? ${consequence} Any items in it stay on the agenda.`
    : `Delete ${name}? ${consequence}`;
}
