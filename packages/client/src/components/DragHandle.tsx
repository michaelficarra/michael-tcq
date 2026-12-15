import type { useSortable } from '@dnd-kit/sortable';
import { useReasonOnPress } from '../hooks/useReasonHint.js';

interface DragHandleProps extends Pick<ReturnType<typeof useSortable>, 'attributes' | 'listeners'> {
  /** The handle's accessible name, which says what it moves. */
  label: string;
  /** Which way the item can go, as the cursor shows. Both, by default. */
  directions?: 'both' | 'up' | 'down';
  /**
   * Why the item can't be dragged at the moment, if it can't, for whoever
   * presses the handle. The item must then be `disabled` in `useSortable`,
   * which leaves out the listeners that would start a drag.
   */
  unavailable?: string;
  className?: string;
}

const CURSORS = { both: 'cursor-ns-resize', up: 'cursor-n-resize', down: 'cursor-s-resize' };

/** The ⠿ that an item of a sortable list is dragged by, given what `useSortable` returns for the item. */
export function DragHandle({
  label,
  directions = 'both',
  unavailable,
  className = '',
  attributes,
  listeners,
}: DragHandleProps) {
  const { pressProps, hint } = useReasonOnPress(unavailable);
  return (
    <>
      <span
        className={`select-none text-sm leading-none ${
          unavailable
            ? `cursor-not-allowed text-stone-300 dark:text-stone-600 contrast-more:dark:text-stone-400 contrast-more:not-focus-visible:outline
               contrast-more:not-focus-visible:outline-dashed contrast-more:not-focus-visible:outline-current`
            : `text-stone-500 hover:text-label dark:text-stone-400 ${CURSORS[directions]}`
        } ${className}`}
        aria-label={label}
        title={unavailable}
        {...attributes}
        {...listeners}
        {...pressProps}
      >
        ⠿
      </span>
      {hint}
    </>
  );
}
