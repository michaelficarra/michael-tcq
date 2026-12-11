import type { useSortable } from '@dnd-kit/sortable';

interface DragHandleProps extends Pick<ReturnType<typeof useSortable>, 'attributes' | 'listeners'> {
  /** The handle's accessible name, which says what it moves. */
  label: string;
  /** Which way the item can go, as the cursor shows. Both, by default. */
  directions?: 'both' | 'up' | 'down';
  className?: string;
}

const CURSORS = { both: 'cursor-ns-resize', up: 'cursor-n-resize', down: 'cursor-s-resize' };

/** The ⠿ that an item of a sortable list is dragged by, given what `useSortable` returns for the item. */
export function DragHandle({ label, directions = 'both', className = '', attributes, listeners }: DragHandleProps) {
  return (
    <span
      className={`text-stone-500 dark:text-stone-400 hover:text-stone-700 dark:hover:text-stone-200
                  ${CURSORS[directions]} select-none text-sm leading-none ${className}`}
      aria-label={label}
      {...attributes}
      {...listeners}
    >
      ⠿
    </span>
  );
}
