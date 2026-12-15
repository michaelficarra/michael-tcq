import { useId, type ReactNode } from 'react';
import { fieldLabel } from '../lib/inputStyles.js';

interface FieldProps {
  label: string;
  /** Whether to say, beside the label, that the field can be left empty. */
  optional?: boolean;
  /** Something about what is in the field, at the other end of the label's line. */
  aside?: ReactNode;
  /** What to know about the field, or why it can't be used, below it. */
  hint?: ReactNode;
  /** Space below it all. */
  className?: string;
  /**
   * Draws the field itself, which must take these props: the ID that its label
   * is for, and those of what else describes it, for screen readers to read out.
   */
  children: (props: { id: string; 'aria-describedby': string | undefined }) => ReactNode;
}

/**
 * A field of a dialog or form, with its label above it and any hint below. Both
 * are clear of its focus ring, which reaches 4px out. A form with no room for
 * labels, such as an agenda item's, uses placeholders and `aria-label` instead.
 */
export function Field({ label, optional = false, aside, hint, className = 'mb-4', children }: FieldProps) {
  const id = useId();
  const asideId = useId();
  const hintId = useId();
  const describedBy = [aside && asideId, hint && hintId].filter(Boolean).join(' ') || undefined;
  return (
    // As a flex item, a field has no space below it for the descenders of a line.
    <div className={`flex flex-col ${className}`}>
      <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3">
        <label htmlFor={id} className={fieldLabel}>
          {label} {optional && <span className="font-normal text-stone-500 dark:text-stone-400">(optional)</span>}
        </label>
        {aside && (
          <span id={asideId} className="text-xs">
            {aside}
          </span>
        )}
      </div>
      {children({ id, 'aria-describedby': describedBy })}
      {hint && (
        <p id={hintId} className="mt-2 text-xs text-stone-600 dark:text-stone-400">
          {hint}
        </p>
      )}
    </div>
  );
}
