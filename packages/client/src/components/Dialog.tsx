/**
 * The modal dialog every one of the app's dialogs is drawn in: a native
 * `<dialog>` driven by `open` (see `useNativeDialog`, which explains what the
 * platform provides), with the shared frame, and a height that always leaves
 * some of the page in view, within which it scrolls.
 *
 * Always render it, closed or not, as its closing animation needs an element
 * to play on. Its children are mounted only while it is open or closing.
 */

import type { ReactNode } from 'react';
import { useNativeDialog, type ClosedBy } from '../hooks/useNativeDialog.js';

/**
 * How wide each size of dialog is, where the window allows: 24rem, 28rem,
 * 32rem, 36rem, and 40rem. `xl` is on the spacing scale, so that the running
 * poll grows with everything else in presentation mode.
 */
const WIDTHS = {
  sm: 'w-[min(24rem,calc(100vw-2rem))]',
  md: 'w-[min(28rem,calc(100vw-2rem))]',
  lg: 'w-[min(32rem,calc(100vw-2rem))]',
  xl: 'w-[min(calc(var(--spacing)*144),calc(100vw-2rem))]',
  '2xl': 'w-[min(40rem,calc(100vw-2rem))]',
};

interface DialogProps {
  open: boolean;
  /** Called however the user dismisses the dialog: Esc, the back gesture, or a click outside it. */
  onClose: () => void;
  /** The dialog's accessible name. */
  label: string;
  /** The ID of an element in it that says what it is about, for screen readers to read out with its name as it opens. */
  describedBy?: string;
  size: keyof typeof WIDTHS;
  /** Padding around the contents; pass an empty string for contents that pad themselves. */
  padding?: string;
  /** Which of the ways above to dismiss it work. All of them do unless this says otherwise. */
  closedBy?: ClosedBy;
  className?: string;
  children: ReactNode;
}

export function Dialog({
  open,
  onClose,
  label,
  describedBy,
  size,
  padding = 'p-6',
  closedBy,
  className = '',
  children,
}: DialogProps) {
  const { dialogRef, renderContents } = useNativeDialog(open, onClose, { closedBy });
  return (
    <dialog
      ref={dialogRef}
      aria-label={label}
      aria-describedby={describedBy}
      data-focus-home=""
      className={`tcq-dialog ${WIDTHS[size]} max-h-[calc(100dvh-6rem)] overflow-y-auto rounded-lg border
                  contrast-more:border-2 border-stone-200 bg-white text-left shadow-lg dark:border-stone-700 dark:bg-stone-900
                  dark:shadow-stone-950/50 ${padding} ${className}`}
    >
      {renderContents && children}
    </dialog>
  );
}
