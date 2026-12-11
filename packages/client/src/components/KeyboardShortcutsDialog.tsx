/**
 * Modal dialog showing all available keyboard shortcuts. Triggered by
 * pressing '?'. Lists the shortcuts by category, each a grid of keycaps and
 * labels, and ends with a labelled switch that enables or disables them,
 * persisted to localStorage.
 */

import { useId } from 'react';
import type { Shortcut } from '../hooks/useKeyboardShortcuts.js';
import { Dialog } from './Dialog.js';
import { DialogHeader } from './DialogHeader.js';
import { SettingSwitch } from './SettingSwitch.js';

interface KeyboardShortcutsDialogProps {
  open: boolean;
  shortcuts: Shortcut[];
  enabled: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onClose: () => void;
}

/** Group shortcuts by category, preserving insertion order. */
function groupByCategory(shortcuts: Shortcut[]): [string, Shortcut[]][] {
  const groups = new Map<string, Shortcut[]>();
  for (const shortcut of shortcuts) {
    const category = shortcut.category ?? '';
    let group = groups.get(category);
    if (!group) {
      group = [];
      groups.set(category, group);
    }
    group.push(shortcut);
  }
  return [...groups.entries()];
}

export function KeyboardShortcutsDialog({
  open,
  shortcuts,
  enabled,
  onEnabledChange,
  onClose,
}: KeyboardShortcutsDialogProps) {
  const groups = groupByCategory(shortcuts);

  return (
    <Dialog open={open} onClose={onClose} label="Keyboard shortcuts" size="lg">
      <DialogHeader title="Keyboard shortcuts" onClose={onClose} />

      {/* A container rather than the viewport decides the column count,
              since the dialog is narrower than the window it sits in. The
              keys and labels take their colour from here, which mutes them
              while shortcuts are off. */}
      <div
        className={`@container flex flex-col gap-4 select-none ${
          enabled ? 'text-stone-700 dark:text-stone-300' : 'text-stone-500 dark:text-stone-400'
        }`}
      >
        {groups.map(([category, groupShortcuts]) => (
          <ShortcutGroup key={category} category={category} shortcuts={groupShortcuts} />
        ))}
      </div>

      <div className="mt-5 pt-4 border-t border-stone-200 dark:border-stone-700">
        <KeyboardShortcutsSwitch enabled={enabled} onChange={onEnabledChange} />
      </div>
    </Dialog>
  );
}

/**
 * One category of shortcuts under its heading: a keycap and a short label
 * for each, in one column on a narrow screen and two on a wider one.
 */
function ShortcutGroup({ category, shortcuts }: { category: string; shortcuts: Shortcut[] }) {
  const headingId = useId();
  const list = (
    <dl className="grid gap-x-6 gap-y-2 @md:grid-cols-2">
      {shortcuts.map((shortcut) => (
        <div key={shortcut.key} className="flex items-center gap-3">
          <dt>
            <kbd
              className="inline-flex min-w-6 justify-center rounded border border-stone-300 dark:border-stone-600 px-1.5
                         font-mono text-xs leading-5 uppercase"
            >
              {shortcut.key === ' ' ? '␣' : shortcut.key}
            </kbd>
          </dt>
          <dd className="text-sm">{shortcut.description}</dd>
        </div>
      ))}
    </dl>
  );
  if (!category) return list;
  return (
    <section aria-labelledby={headingId}>
      <h3
        id={headingId}
        className="mb-2 text-xs font-semibold uppercase tracking-wider text-stone-500 dark:text-stone-400"
      >
        {category}
      </h3>
      {list}
    </section>
  );
}

/**
 * The setting that turns keyboard shortcuts on and off. Shared with the
 * Preferences dialog, so the same setting reads the same in both places.
 */
export function KeyboardShortcutsSwitch({
  enabled,
  onChange,
}: {
  enabled: boolean;
  onChange: (enabled: boolean) => void;
}) {
  return (
    <SettingSwitch
      label="Keyboard shortcuts"
      description="Ignored while you type in a text field."
      checked={enabled}
      onChange={onChange}
    />
  );
}
