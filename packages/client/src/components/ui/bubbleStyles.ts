/**
 * The look of a dark bubble beside what it is about, in the top layer: the
 * reason that a control can't be used (`ReasonHint`), a `Tooltip`, or the list
 * that a stack of avatars opens (`AvatarStack`). Its maximum width is the
 * caller's. `useMenuPlacement` places it. Its pointer is the arrow, rather than
 * whatever it would take from what it is in, such as a row that can be
 * pressed, as a press on it only puts it away.
 */
export const bubble =
  'tcq-popover w-max cursor-default rounded-panel border border-stone-800 bg-stone-800 px-3 py-2 text-left text-sm ' +
  'font-normal tracking-normal text-pretty whitespace-normal text-stone-50 normal-case shadow-lg select-none ' +
  'dark:border-stone-600 dark:bg-stone-700 dark:text-stone-100';
