import { MAX_AGENDA_MINUTES } from '@tcq/shared';
import { inputValidation, phoneField, textField } from '../lib/inputStyles.js';

interface MinutesFieldProps {
  /** The number of minutes, as typed. */
  value: string;
  onChange: (value: string) => void;
  /** The field's accessible name. */
  label: string;
  placeholder: string;
  /** The fewest minutes it takes. */
  min: 0 | 1;
  required?: boolean;
}

/** The field for how long an agenda item or session takes, with its unit after it. */
export function MinutesField({ value, onChange, label, placeholder, min, required }: MinutesFieldProps) {
  return (
    <span className="flex items-center gap-1.5">
      <input
        type="number"
        min={min}
        max={MAX_AGENDA_MINUTES}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required={required}
        aria-label={label}
        placeholder={placeholder}
        className={`${textField} ${phoneField} w-24 px-2 py-1 ${inputValidation}`}
      />
      <span className="text-sm text-stone-600 dark:text-stone-300">min</span>
    </span>
  );
}
