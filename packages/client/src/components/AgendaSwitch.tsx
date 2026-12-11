import { useKeyShortcutProps } from '../hooks/useKeyShortcutProps.js';
import { AGENDA_SHORTCUT_KEY } from '../lib/shortcutKeys.js';
import { SidebarIcon } from './icons.js';

interface AgendaSwitchProps {
  /** Whether the panel is open, so that the button closes it. */
  open: boolean;
  onToggle: () => void;
}

/** Whether the switch being replaced, if one is, had the focus. */
let passingFocusOn = false;

/**
 * The switch's ref. There is 1 switch at a time, on whichever line of the page
 * says where the agenda is, and React replaces it as it moves from one to
 * another: as the panel opens or closes, and as the meeting starts. Keyboard
 * focus follows it, so that pressing again undoes it, but without scrolling
 * the queue back up to the now card.
 */
function keepFocus(button: HTMLButtonElement) {
  if (passingFocusOn) button.focus({ preventScroll: true });
  return () => {
    passingFocusOn = document.activeElement === button;
    // React adds the new one in the same task as it removes the old. If it
    // hasn't, the switch has gone, and the next one isn't its replacement.
    queueMicrotask(() => (passingFocusOn = false));
  };
}

/**
 * Opens and closes the agenda beside the queue (see `useAgendaBeside`). It
 * begins the now card's agenda line (or, before the meeting starts, the line
 * saying so) while the panel is closed, as big as the speaker's picture below
 * it, and the panel's header, smaller, while it is open.
 *
 * A pseudo-element stretches it over the whole of its nearest positioned
 * ancestor, so the line or header it begins can be clicked anywhere.
 */
export function AgendaSwitch({ open, onToggle }: AgendaSwitchProps) {
  const label = open ? 'Hide the agenda' : 'Show the agenda';
  return (
    <button
      type="button"
      ref={keepFocus}
      onClick={onToggle}
      aria-expanded={open}
      aria-label={label}
      title={label}
      {...useKeyShortcutProps(AGENDA_SHORTCUT_KEY)}
      className={`flex shrink-0 cursor-pointer items-center justify-center border after:absolute after:inset-0 ${
        open
          ? `size-8.5 rounded-md border-teal-600 bg-teal-50 text-teal-800 dark:border-teal-500 dark:bg-teal-950/60
             dark:text-teal-200`
          : `size-12 rounded-lg border-stone-300 bg-white text-stone-700 dark:border-stone-600 dark:bg-stone-900
             dark:text-stone-200`
      }`}
    >
      <SidebarIcon className={open ? 'size-5' : 'size-7'} />
    </button>
  );
}
