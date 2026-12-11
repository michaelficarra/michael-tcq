/**
 * A dialog that asks for confirmation of an action that deletes or overwrites
 * something. It opens with its title focused (see `dialogTitleFocus`), so a
 * stray Enter doesn't confirm it.
 */

import type { ReactNode } from 'react';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';
import { Dialog } from './Dialog.js';

interface ConfirmDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  /** Background colour for the confirm button — red for destructive, amber for overwrite. */
  confirmVariant: 'red' | 'amber';
  /** Called on Cancel, and on Esc, the back gesture, or a click outside the dialog. */
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  confirmVariant,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const confirmClasses = confirmVariant === 'red' ? 'bg-red-600 hover:bg-red-700' : 'bg-amber-700 hover:bg-amber-800';
  return (
    <Dialog open={open} onClose={onCancel} label={title} size="sm">
      <h3 {...dialogTitleFocus} className="text-lg font-semibold text-stone-800 dark:text-stone-200 mb-2 outline-none">
        {title}
      </h3>
      <p className="text-sm text-stone-600 dark:text-stone-400 mb-4">{body}</p>
      <div className="flex gap-3 justify-end">
        <button
          type="button"
          onClick={onCancel}
          className="text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100
                         transition-colors cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          className={`${confirmClasses} text-white px-4 py-1.5 rounded text-sm font-medium transition-colors cursor-pointer`}
        >
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}
