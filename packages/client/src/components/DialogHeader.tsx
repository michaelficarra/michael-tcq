import type { ReactNode } from 'react';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';

interface DialogHeaderProps {
  title: ReactNode;
  onClose: () => void;
  /**
   * Start focus on the title as the dialog opens (see `dialogTitleFocus`), so
   * it never starts on a control that a stray Space or Enter would press. A
   * dialog that starts in a field of its own passes false.
   */
  focusTitle?: boolean;
  /** Space below the header. */
  className?: string;
}

/** The title row of a dialog: its heading, and a ✕ that closes it. */
export function DialogHeader({ title, onClose, focusTitle = true, className = 'mb-2' }: DialogHeaderProps) {
  return (
    // A title that wraps leaves the ✕ beside its first line.
    <div className={`flex items-start justify-between gap-4 ${className}`}>
      <h2
        {...(focusTitle && dialogTitleFocus)}
        className="pt-0.5 text-lg font-semibold text-stone-800 outline-none dark:text-stone-200"
      >
        {title}
      </h2>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="-mr-1.5 flex size-8 shrink-0 items-center justify-center rounded-control text-lg leading-none cursor-pointer
                   text-stone-500 dark:text-stone-400 hover:bg-stone-100 hover:text-stone-800
                   dark:hover:bg-stone-800 dark:hover:text-stone-100 transition-colors"
      >
        ✕
      </button>
    </div>
  );
}
