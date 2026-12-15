/**
 * The ✕ that takes something off a list, such as a chair, an option of a poll,
 * or a saved topic. It is the same wherever there is such a list, so that it is
 * known for what it does: grey, so as not to outshine what it is beside, and red
 * under the pointer.
 *
 * On touch, it takes presses a little beyond the room that it has in the row. A
 * negative margin makes up for that, so that nothing around it moves.
 */

import { ActionButton, type ActionButtonProps } from './ActionButton.js';
import { XMarkIcon } from '../icons.js';

/** The button, and the ✕ in it. The small one fits in a pill within a text field. */
const SIZES = {
  normal: { button: 'size-7 pointer-coarse:-m-1 pointer-coarse:size-9', icon: 'size-4.5' },
  small: { button: 'size-4 pointer-coarse:-m-1 pointer-coarse:size-6', icon: 'size-3.5' },
};

interface RemoveButtonProps extends Omit<ActionButtonProps, 'children' | 'look' | 'size'> {
  /** Says what it removes, as a ✕ can't. */
  'aria-label': string;
  size?: keyof typeof SIZES;
}

export function RemoveButton({ size = 'normal', className = '', ...props }: RemoveButtonProps) {
  return (
    <ActionButton
      {...props}
      look="custom"
      className={`${SIZES[size].button} inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full
                  text-stone-500 transition-colors not-aria-disabled:hover:text-red-600 aria-disabled:cursor-not-allowed
                  aria-disabled:opacity-50 dark:text-stone-400 dark:not-aria-disabled:hover:text-red-400 ${className}`}
    >
      <XMarkIcon className={SIZES[size].icon} />
    </ActionButton>
  );
}
