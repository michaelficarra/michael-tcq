/**
 * A button that copies text to the clipboard and shows a brief floating
 * "Copied" confirmation just above itself (see useCopyConfirmation). Before
 * this, the copy buttons wrote silently, so a click gave no sign anything had
 * happened.
 */

import { useRef, type ReactNode } from 'react';
import { useCopyConfirmation } from '../hooks/useCopyConfirmation.js';

interface CopyButtonProps {
  /** Produces the text to copy, evaluated at click time (from live state). */
  getText: () => string;
  /** Tailwind chrome for the button; varies per call site. */
  className?: string;
  /** The button label. */
  children: ReactNode;
}

export function CopyButton({ getText, className, children }: CopyButtonProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { copy, confirmation } = useCopyConfirmation();

  return (
    <>
      <button ref={buttonRef} type="button" onClick={() => copy(getText(), buttonRef.current)} className={className}>
        {children}
      </button>
      {confirmation}
    </>
  );
}
