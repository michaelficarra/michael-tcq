/**
 * A dialog that asks for confirmation of an action that deletes or overwrites
 * something. It opens with its title focused (see `DialogHeader`), so a
 * stray Enter doesn't confirm it. As focus is then past nothing that says what
 * it asks, the question describes the dialog, for screen readers to read out.
 */

import { useId, type ReactNode } from 'react';
import { ActionButton } from './ActionButton.js';
import { Dialog } from './Dialog.js';
import { DialogHeader } from './DialogHeader.js';
import type { Unavailable } from '../../lib/unavailable.js';

interface ConfirmDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  /** How the button that confirms looks: whether it deletes something, or overwrites it. */
  confirmLook: 'danger' | 'overwrite';
  /** Why the action can't be confirmed at the moment, if it can't. The dialog stays open for when it can. */
  unavailable?: Unavailable;
  /** Called on Cancel, and on Esc, the back gesture, or a click outside the dialog. */
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  confirmLook,
  unavailable,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const bodyId = useId();

  return (
    <Dialog open={open} onClose={onCancel} label={title} describedBy={bodyId} size="sm">
      <DialogHeader title={title} />
      <p id={bodyId} className="text-sm text-body mb-4 wrap-anywhere">
        {body}
      </p>
      <div className="flex gap-3 justify-end">
        <ActionButton onClick={onCancel} look="text">
          Cancel
        </ActionButton>
        <ActionButton look={confirmLook} onClick={onConfirm} unavailable={unavailable}>
          {confirmLabel}
        </ActionButton>
      </div>
    </Dialog>
  );
}
