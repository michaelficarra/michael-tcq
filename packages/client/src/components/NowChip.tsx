import { CHIP_CLASSES } from './entryTypes.js';

/**
 * Marks the agenda item under discussion, in words, wherever a list shows
 * it among others: before its name on the Agenda, and after it in the Log's
 * heading. Both also mark it in the teal of the now card's progress bar, the
 * Agenda by tinting its row and the Log by colouring its times, but colour
 * alone doesn't tell everyone which item is current, so the chip says it.
 *
 * Outlined rather than filled, so it stands out on the current row's teal
 * tint as well as on a plain background. The dot is decoration.
 */
export function NowChip({ className = '' }: { className?: string }) {
  return (
    <span
      className={`${CHIP_CLASSES} border border-teal-600 bg-white text-teal-800
                  dark:border-teal-400 dark:bg-transparent dark:text-teal-200 ${className}`}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full print-fill bg-teal-600 dark:bg-teal-400" />
      Now
    </span>
  );
}
