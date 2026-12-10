import { dialogTitleFocus } from '../hooks/useNativeDialog.js';

interface DialogHeaderProps {
  title: string;
  onClose: () => void;
}

/**
 * The title row of the settings dialogs (Preferences and the keyboard
 * shortcuts list): the dialog's heading, and a ✕ that closes it.
 *
 * The heading is where focus starts as the dialog opens (see
 * `dialogTitleFocus`), so it never starts on a setting that a stray Space or
 * Enter would change.
 */
export function DialogHeader({ title, onClose }: DialogHeaderProps) {
  return (
    <div className="flex items-center justify-between gap-4 mb-2">
      <h2 {...dialogTitleFocus} className="text-lg font-semibold text-stone-800 outline-none dark:text-stone-200">
        {title}
      </h2>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="-mr-1.5 flex size-8 items-center justify-center rounded-md text-lg leading-none cursor-pointer
                   text-stone-500 dark:text-stone-400 hover:bg-stone-100 hover:text-stone-800
                   dark:hover:bg-stone-800 dark:hover:text-stone-100 transition-colors"
      >
        ✕
      </button>
    </div>
  );
}
