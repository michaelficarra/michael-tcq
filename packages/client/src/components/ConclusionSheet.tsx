/**
 * On phones, where a chair writes the conclusion of the agenda item that they
 * are ending: in the sheet, over the dialog that ends it (see
 * `AdvanceAgendaConfirm`), which would otherwise have the keyboard over its
 * buttons. Saving only hands the text to the dialog, which sends it as the item
 * ends.
 */

import { useLayoutEffect, useState } from 'react';
import { useFormsInSheet } from '../contexts/FormSheetContext.js';
import { ConclusionField } from './ConclusionField.js';
import { EditorForm } from './EditorForm.js';

interface ConclusionSheetProps {
  /** The conclusion as the dialog has it, which can change until the chair has changed it here. */
  conclusion: string;
  /** The item that is ending, in words. */
  item: string;
  /** Have the dialog take a changed conclusion. */
  onSave: (conclusion: string) => void;
  /** Close the sheet, whether or not the conclusion was saved. */
  onClose: () => void;
}

export function ConclusionSheet({ conclusion, item, onSave, onClose }: ConclusionSheetProps) {
  const inSheet = useFormsInSheet();
  // What the chair has written, or null until they have typed anything.
  const [draft, setDraft] = useState<string | null>(null);

  const finish = (text = conclusion) => {
    if (text !== conclusion) onSave(text);
    onClose();
  };

  // Turning the phone on its side takes the sheet away, and gives the dialog a
  // field, which carries on from what was typed here. In a layout effect, the
  // field is never drawn without it.
  useLayoutEffect(() => {
    if (!inSheet) finish(draft ?? undefined);
  });
  if (!inSheet) return null;

  return (
    <EditorForm
      title="Conclusion"
      note={<bdi>{item}</bdi>}
      submitLabel="Save"
      multiline
      changed={draft !== null && draft !== conclusion}
      error={null}
      forDialog
      onSubmit={() => finish(draft?.trim())}
      onCancel={onClose}
    >
      <ConclusionField value={draft ?? conclusion} onChange={setDraft} />
    </EditorForm>
  );
}
