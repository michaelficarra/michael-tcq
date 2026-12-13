/**
 * A dialog that asks for confirmation of an action that deletes or overwrites
 * something. It opens with its title focused (see `dialogTitleFocus`), so a
 * stray Enter doesn't confirm it. As focus is then past nothing that says what
 * it asks, the question describes the dialog, for screen readers to read out.
 */

import { useId, type ReactNode } from 'react';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';
import { ActionButton } from './ActionButton.js';
import { Dialog } from './Dialog.js';
import { textButton } from '../lib/buttonStyles.js';
import type { Unavailable } from '../lib/unavailable.js';

interface ConfirmDialogProps {
  /** Whether the dialog is open. */
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  /** Background colour for the confirm button — red for destructive, amber for overwrite. */
  confirmVariant: 'red' | 'amber';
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
  confirmVariant,
  unavailable,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const bodyId = useId();
  const confirmClasses =
    confirmVariant === 'red'
      ? 'bg-red-600 not-aria-disabled:hover:bg-red-700'
      : // The high contrast dark theme's amber-800 is a tint, for text to be read on.
        'bg-amber-700 not-aria-disabled:hover:bg-amber-800 contrast-more:dark:not-aria-disabled:hover:bg-amber-100';
  return (
    <Dialog open={open} onClose={onCancel} label={title} describedBy={bodyId} size="sm">
      <h3 {...dialogTitleFocus} className="text-lg font-semibold text-stone-800 dark:text-stone-200 mb-2 outline-none">
        {title}
      </h3>
      <p id={bodyId} className="text-sm text-stone-600 dark:text-stone-400 mb-4 wrap-anywhere">
        {body}
      </p>
      <div className="flex gap-3 justify-end">
        <button type="button" onClick={onCancel} className={textButton}>
          Cancel
        </button>
        <ActionButton
          onClick={onConfirm}
          unavailable={unavailable}
          className={`${confirmClasses} text-on-accent px-4 py-1.5 rounded text-sm font-medium transition-colors
                      cursor-pointer aria-disabled:cursor-not-allowed aria-disabled:opacity-50`}
        >
          {confirmLabel}
        </ActionButton>
      </div>
    </Dialog>
  );
}
