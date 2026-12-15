import type { ReactNode, RefCallback } from 'react';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';

interface DialogHeaderProps {
  title: ReactNode;
  /**
   * Closes the dialog, for one with nothing to confirm, which has a ✕ for that
   * beside its title. Any other has Cancel or Done at its foot instead, so that
   * there is only ever 1 button to leave it by.
   */
  onClose?: () => void;
  /**
   * Start focus on the title as the dialog opens (see `dialogTitleFocus`), so
   * it never starts on a control that a stray Space or Enter would press. A
   * dialog that starts in a field of its own passes false.
   */
  focusTitle?: boolean;
  /** Takes the place of the ref that does that, for a dialog that decides by itself when to. */
  titleRef?: RefCallback<HTMLElement>;
}

/** What heads a dialog: its title, and sometimes a ✕. The space below is the same in every dialog. */
export function DialogHeader({
  title,
  onClose,
  focusTitle = true,
  titleRef = dialogTitleFocus.ref,
}: DialogHeaderProps) {
  return (
    // A title that wraps leaves the ✕ beside its first line.
    <div className="mb-3 flex items-start justify-between gap-4">
      <h2
        {...(focusTitle && { ...dialogTitleFocus, ref: titleRef })}
        className="min-w-0 text-lg font-semibold text-stone-800 outline-none dark:text-stone-200"
      >
        {title}
      </h2>
      {onClose && (
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          // Taller than the title's line, which the margins hide, so that the
          // space below the title is the same without it.
          className="-my-0.5 -mr-1.5 flex size-8 shrink-0 items-center justify-center rounded-control text-lg leading-none
                     cursor-pointer text-stone-500 dark:text-stone-400 hover:bg-stone-100 hover:text-stone-800
                     dark:hover:bg-stone-800 dark:hover:text-stone-100 transition-colors"
        >
          ✕
        </button>
      )}
    </div>
  );
}
