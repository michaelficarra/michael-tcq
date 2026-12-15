/**
 * Key hints: a control with a single-key shortcut shows its key, so the
 * shortcut is learnt by using the control.
 *
 * Hints appear only while shortcuts are enabled, since otherwise the key
 * does nothing. They are left out on devices whose primary pointer is coarse
 * (phones and tablets), which seldom have a keyboard, and in the phone layout,
 * which is short of space.
 */

import { usePreferences } from '../../contexts/PreferencesContext.js';

/**
 * The key, drawn as a small keycap inside its control. It takes the
 * control's text colour, so it reads on any button, if one with a fill of its
 * own sets `--tcq-surface` to it, for the keycap's edge. Decorative: the control
 * names its shortcut to assistive technology with `aria-keyshortcuts` (see
 * `useKeyShortcutProps`), so its accessible name stays its label.
 */
export function KeyHint({ shortcut }: { shortcut: string }) {
  const { shortcutsEnabled } = usePreferences();
  if (!shortcutsEnabled) return null;
  return (
    <kbd
      aria-hidden="true"
      className="pointer-coarse:hidden max-sm:hidden ml-0.5 inline-block min-w-4 rounded-chip border border-quiet px-1
                 contrast-more:border-current font-mono text-tiny leading-4 text-center"
    >
      {shortcut.toUpperCase()}
    </kbd>
  );
}
