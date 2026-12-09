import { usePreferences } from '../contexts/PreferencesContext.js';

/**
 * Props that name a control's single-key shortcut to assistive technology,
 * while shortcuts are enabled. The visible counterpart is `KeyHint`.
 */
export function useKeyShortcutProps(shortcut: string): { 'aria-keyshortcuts'?: string } {
  const { shortcutsEnabled } = usePreferences();
  return shortcutsEnabled ? { 'aria-keyshortcuts': shortcut } : {};
}
