import { useId, type ReactNode } from 'react';

interface SettingSwitchProps {
  /** The setting's name, and the switch's accessible name. */
  label: string;
  /** A short line under the label saying what the setting does. */
  description: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}

/**
 * One on/off setting in a dialog: its name and current state ("Keyboard
 * shortcuts: On"), a line describing it, and a switch on the right. The
 * switch takes effect at once, as every setting in the app does.
 *
 * The state is spelt out beside the name because a switch's position alone
 * doesn't say which way is on. It is hidden from assistive technology, which
 * announces the switch's own checked state, and it sits outside the <label>
 * so the accessible name stays the setting's name rather than changing as
 * the switch flips.
 */
export function SettingSwitch({ label, description, checked, onChange, disabled = false }: SettingSwitchProps) {
  const id = useId();
  const descriptionId = useId();
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className={`text-sm text-stone-800 dark:text-stone-200 ${disabled ? 'opacity-60' : ''}`}>
          <label htmlFor={id} className={disabled ? 'cursor-not-allowed' : 'cursor-pointer'}>
            {label}
          </label>
          <span aria-hidden="true">
            : <span className="font-semibold">{checked ? 'On' : 'Off'}</span>
          </span>
        </p>
        <p id={descriptionId} className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">
          {description}
        </p>
      </div>
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        aria-describedby={descriptionId}
        className="tcq-switch"
      />
    </div>
  );
}
