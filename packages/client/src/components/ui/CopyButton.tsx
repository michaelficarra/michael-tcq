/**
 * A button that copies text to the clipboard and shows a brief floating
 * "Copied" confirmation just above (or below) itself (see
 * useCopyConfirmation). Before this, the copy buttons wrote silently, so a
 * click gave no sign anything had happened.
 */

import { useRef, type ReactNode } from 'react';
import { useCopyConfirmation } from '../../hooks/useCopyConfirmation.js';
import type { MenuSide } from '../../lib/menuPosition.js';
import { ActionButton } from './ActionButton.js';
import type { ButtonStyle } from './buttonStyles.js';

type CopyButtonProps = ButtonStyle & {
  /** Produces the text to copy, evaluated at click time (from live state). */
  getText: () => string;
  /** Which side of the button the confirmation appears on, if there is room. Defaults to above. */
  confirmationPlacement?: MenuSide;
  /** The button's place. */
  className?: string;
  /** The ID of what tells the button from others with the same label, where there are several. */
  'aria-describedby'?: string;
  /** The button label. */
  children: ReactNode;
};

export function CopyButton({
  getText,
  confirmationPlacement,
  'aria-describedby': describedBy,
  children,
  ...style
}: CopyButtonProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const { copy, confirmation } = useCopyConfirmation(confirmationPlacement);

  return (
    <>
      <ActionButton
        {...style}
        ref={buttonRef}
        onClick={() => copy(getText(), buttonRef.current)}
        aria-describedby={describedBy}
      >
        {children}
      </ActionButton>
      {confirmation}
    </>
  );
}
