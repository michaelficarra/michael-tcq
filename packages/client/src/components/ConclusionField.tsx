/**
 * The field that an agenda item's conclusion is written in, in a form of its
 * own (see `EditorForm`): in the Log, and on phones, from the dialog that ends
 * the item. In a wider window, that dialog has its own field, beside the rest of
 * what it asks.
 */

import { MAX_CONCLUSION_LENGTH } from '@tcq/shared';
import { dialogAutoFocusAtEnd } from '../hooks/useNativeDialog.js';
import { phoneField, textField } from '../lib/inputStyles.js';

interface ConclusionFieldProps {
  value: string;
  onChange: (value: string) => void;
  /** The ID of what says which item it is for, unless the form is in the phone's sheet, whose note does. */
  describedBy?: string;
  /**
   * The ID of the heading of the Log's section that the conclusion is in, for
   * `KeepSectionInPlace` to find that by while the field is in the sheet.
   */
  sectionHeadingId?: string;
}

export function ConclusionField({ value, onChange, describedBy, sectionHeadingId }: ConclusionFieldProps) {
  return (
    <textarea
      ref={dialogAutoFocusAtEnd}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      maxLength={MAX_CONCLUSION_LENGTH}
      aria-label="Conclusion"
      aria-describedby={describedBy}
      data-section-heading={sectionHeadingId}
      placeholder="What was decided or concluded for this item?"
      rows={3}
      // Grows with its text, where the browser can do that by itself.
      className={`${textField} ${phoneField} field-sizing-content max-h-96 min-h-18 w-full bg-white px-3 py-2
                  max-sm:resize-none`}
    />
  );
}
