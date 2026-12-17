import { dialogAutoFocusAtEnd } from '../hooks/useNativeDialog.js';
import { fieldSize, inputValidation, textField } from './ui/inputStyles.js';

interface EntryNameFieldProps {
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  /** The field's accessible name. */
  label: string;
  placeholder?: string;
  /** Classes that say how wide it is. */
  className: string;
}

/** The field for the name of an agenda item or session, which its form starts in. */
export function EntryNameField({ value, onChange, maxLength, label, placeholder, className }: EntryNameFieldProps) {
  return (
    <input
      ref={dialogAutoFocusAtEnd}
      type="text"
      dir="auto"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      required
      maxLength={maxLength}
      aria-label={label}
      placeholder={placeholder}
      className={`${textField} ${fieldSize} ${className} ${inputValidation}`}
    />
  );
}
