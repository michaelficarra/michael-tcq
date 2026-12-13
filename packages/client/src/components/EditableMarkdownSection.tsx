/**
 * The agenda's prologue or epilogue, which chairs can edit and delete.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MAX_PROLOGUE_EPILOGUE_LENGTH } from '@tcq/shared';
import { useFormsInSheet } from '../contexts/FormSheetContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { dialogAutoFocusAtEnd } from '../hooks/useNativeDialog.js';
import { menuButtonIn, useReturnFocus } from '../hooks/useReturnFocus.js';
import { useSubmission, type Submission } from '../hooks/useSubmission.js';
import { useToast } from '../contexts/ToastContext.js';
import { phoneField, textField } from '../lib/inputStyles.js';
import { ActionButton } from './ActionButton.js';
import { ConfirmDialog } from './ConfirmDialog.js';
import { EditorForm } from './EditorForm.js';
import { BlockMarkdown } from './BlockMarkdown.js';
import { DropdownMenu } from './DropdownMenu.js';
import { EllipsisHorizontalIcon } from './icons.js';
import { ROW_ACTIONS_TRIGGER_CLASSES } from './AgendaRowMenu.js';

interface EditableMarkdownSectionProps {
  /** Distinguishes prologue from epilogue for aria-labels and section ids. */
  kind: 'prologue' | 'epilogue';
  /** Current value from `meeting.prologue` / `meeting.epilogue`. */
  value: string | undefined;
  isChair: boolean;
  /** Accessible label for the section and its textarea. */
  ariaLabel: string;
}

/** Title-cased section name used in dialogue copy ("Prologue" / "Epilogue"). */
const SECTION_TITLES = { prologue: 'Prologue', epilogue: 'Epilogue' } as const;

/** Send a section's new value through `submit`. The server treats an empty one as clearing the section. */
function saveSection(
  submit: Submission['submit'],
  kind: EditableMarkdownSectionProps['kind'],
  next: string,
  onAccepted: () => void,
) {
  if (kind === 'prologue') submit('agenda:setPrologue', { prologue: next }, onAccepted);
  else submit('agenda:setEpilogue', { epilogue: next }, onAccepted);
}

/**
 * Chair-editable, sanitised-block-markdown section. Two resting states:
 *
 *   - **empty**: for chairs, a dashed box the width of the agenda, marking
 *     where the section would go, which opens its editor; nothing for
 *     anyone else.
 *   - **populated**: rendered `<BlockMarkdown>` with a chair-only ⋯ menu
 *     (Edit, Delete…) in the top-right.
 *
 * The third state, **editing**, is chairs-only, and replaces the section with
 * its editor (`MarkdownSectionEditor`), except on phones, where that is in a
 * sheet over the section as it was.
 *
 * Choosing Delete… opens a "Delete Prologue" confirmation dialog
 * (`ConfirmDialog`); the delete only fires after confirmation.
 */
export function EditableMarkdownSection({ kind, value, isChair, ariaLabel }: EditableMarkdownSectionProps) {
  // Deleting sends no text, so holds no form open.
  const { submit } = useSubmission({ open: false });
  const disconnected = useDisconnectedReason();
  const inSheet = useFormsInSheet();
  const [editing, setEditing] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  // Someone who stops being a chair loses the editor; without this it would
  // reappear were they made a chair again.
  if (editing && !isChair) {
    setEditing(false);
  }
  const placeRef = useRef<HTMLElement>(null);
  const returnFocus = useReturnFocus(editing, () => menuButtonIn(placeRef.current) ?? placeRef.current);
  const startEditing = () => {
    returnFocus();
    setEditing(true);
  };
  // A deletion confirmation outlives neither the content it would delete,
  // which another chair may clear first, nor its chair's role. Without this
  // it would open again when the section next has content, or for a chair.
  if (deleteConfirm && (!isChair || !value)) {
    setDeleteConfirm(false);
  }

  const kindTitle = SECTION_TITLES[kind];

  let resting: ReactNode;
  if (value === undefined || value.length === 0) {
    // --- Empty ---
    resting = isChair && (
      <ActionButton
        ref={(button) => {
          placeRef.current = button;
        }}
        // The server accepts a first save just before it sends the section.
        data-focus-home=""
        onClick={startEditing}
        unavailable={disconnected}
        className="mb-4 w-full border-2 border-dashed contrast-more:border-solid border-stone-300 dark:border-stone-600 rounded p-4 text-center
                   text-sm text-stone-600 dark:text-stone-300 not-aria-disabled:hover:bg-stone-100
                   dark:not-aria-disabled:hover:bg-stone-800 transition-colors cursor-pointer
                   aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      >
        Add an agenda {kind}
      </ActionButton>
    );
  } else {
    // --- Populated display ---
    resting = (
      <section ref={placeRef} aria-label={ariaLabel} data-focus-home="" className="tcq-row mb-4 relative">
        <BlockMarkdown className={`text-sm text-stone-700 dark:text-stone-300 ${isChair ? 'pr-9' : ''}`}>
          {value}
        </BlockMarkdown>
        {isChair && (
          <span className="absolute top-0 right-0">
            <DropdownMenu
              label={`${kindTitle} actions`}
              items={[
                { label: 'Edit', onSelect: startEditing },
                'separator',
                { label: 'Delete…', variant: 'danger', onSelect: () => setDeleteConfirm(true) },
              ]}
              unavailable={disconnected}
              triggerClassName={ROW_ACTIONS_TRIGGER_CLASSES}
            >
              <EllipsisHorizontalIcon />
            </DropdownMenu>
          </span>
        )}

        <ConfirmDialog
          open={deleteConfirm}
          title={`Delete ${kindTitle}`}
          body={
            <>
              Delete the {kind}? This clears it for everyone. You can re-add it later, but the current content will be
              lost.
            </>
          }
          confirmLabel="Delete"
          confirmVariant="red"
          unavailable={disconnected}
          onCancel={() => setDeleteConfirm(false)}
          onConfirm={() => {
            setDeleteConfirm(false);
            saveSection(submit, kind, '', () => {});
          }}
        />
      </section>
    );
  }

  // The editor is always the second of these, so that React keeps it, and what
  // is typed in it, as the first comes and goes. Turning a phone on its side
  // does that, as it takes the editor out of the sheet, or puts it back.
  return (
    <>
      {(!editing || inSheet) && resting}
      {editing && (
        <MarkdownSectionEditor kind={kind} value={value} ariaLabel={ariaLabel} onClose={() => setEditing(false)} />
      )}
    </>
  );
}

interface MarkdownSectionEditorProps {
  kind: EditableMarkdownSectionProps['kind'];
  /** The section's value, which the editor opens on, and which another chair may change meanwhile. */
  value: string | undefined;
  ariaLabel: string;
  /** Close the editor: once the server has accepted the save, or on Cancel. */
  onClose: () => void;
}

/**
 * The editor of a prologue or epilogue: a textarea + Save/Cancel, opened on
 * the section's value. Ctrl/Cmd+Enter saves. Saving with an empty textarea
 * is equivalent to deleting.
 *
 * Concurrent edits surface a persistent warning: if the value arriving via
 * socket changes while the editor is open, a toast says so until it is
 * dismissed — chairs can finish their thought, read the warning, and then
 * decide to Save/Cancel/dismiss. In the phone's sheet, it is above the buttons
 * instead, as nothing outside an open modal can be read or dismissed. The local
 * `conflict` flag is what actually gates Save: an active conflict turns Save
 * into an "Overwrite Prologue" confirmation dialog (`ConfirmDialog`), while
 * without one, Save submits directly. The warning is just its presentation.
 */
function MarkdownSectionEditor({ kind, value, ariaLabel, onClose }: MarkdownSectionEditorProps) {
  const { showToast, dismissToast } = useToast();
  const inSheet = useFormsInSheet();
  const { submit, error } = useSubmission({ inDialog: inSheet });
  const disconnected = useDisconnectedReason('save this');
  const [initial] = useState(value ?? '');
  const [draft, setDraft] = useState(initial);
  const [conflict, setConflict] = useState(false);
  const [overwriteConfirm, setOverwriteConfirm] = useState(false);
  // The value the editor last knew of: the value it opened on, then each
  // later value it has flagged as another chair's change.
  const [baseline, setBaseline] = useState(value);

  // A change to the value means another chair just modified the same
  // section. The conflict is sticky: once flagged, it stays until the user
  // dismisses, cancels, or saves — but the baseline follows the value, so a
  // *further* remote change doesn't re-flash it (its presence already
  // conveys the condition). Adjusted while rendering.
  if (value !== baseline) {
    // A value the same as the draft leaves nothing to overwrite: it may be
    // this editor's own, saved as the connection dropped.
    if ((value ?? '') !== draft.trim()) setConflict(true);
    setBaseline(value);
  }

  // Mirror the `conflict` flag onto a persistent warning toast, for as long as
  // the editor is open in place. A manual close of the toast clears `conflict`
  // too (via onDismiss), so a subsequent Save no longer warns.
  const warning = `Another chair has updated the ${kind} while you were editing. Saving will overwrite their changes.`;
  const warnsInToast = conflict && !inSheet;
  useEffect(() => {
    if (!warnsInToast) return;
    let takenDown = false;
    const id = showToast({
      message: warning,
      variant: 'warning',
      durationMs: null,
      onDismiss: () => {
        if (!takenDown) setConflict(false);
      },
    });
    return () => {
      takenDown = true;
      dismissToast(id);
    };
  }, [warnsInToast, warning, showToast, dismissToast]);

  /** Actually commit the current draft, closing the editor once the server accepts it. */
  function commitDraft() {
    setOverwriteConfirm(false);
    saveSection(submit, kind, draft.trim(), onClose);
  }

  function handleSubmit() {
    // If a conflict is active, the chair is about to knowingly overwrite
    // another chair's changes — confirm first. Without a conflict signal,
    // Save commits directly.
    if (conflict) {
      setOverwriteConfirm(true);
      return;
    }
    commitDraft();
  }

  return (
    <section aria-label={inSheet ? undefined : ariaLabel} className={inSheet ? '' : 'mb-4'}>
      <EditorForm
        title={SECTION_TITLES[kind]}
        submitLabel="Save"
        multiline
        changed={draft !== initial}
        error={error}
        onSubmit={handleSubmit}
        onCancel={onClose}
      >
        <textarea
          ref={dialogAutoFocusAtEnd}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={MAX_PROLOGUE_EPILOGUE_LENGTH}
          aria-label={ariaLabel}
          // In the sheet, it grows with its text, where the browser can do that
          // by itself, and gives up height to keep the buttons in view.
          className={`${textField} ${phoneField} px-2 py-1 w-full min-h-[6rem] font-mono max-sm:field-sizing-content
                      max-sm:resize-none`}
        />
        {conflict && inSheet && (
          <p role="alert" className="shrink-0 text-sm text-amber-900 dark:text-amber-200">
            {warning}
          </p>
        )}
      </EditorForm>

      <ConfirmDialog
        open={overwriteConfirm}
        title={`Overwrite ${SECTION_TITLES[kind]}`}
        body={
          <>
            Another chair has updated the {kind} while you were editing. Saving will overwrite their changes with yours.
          </>
        }
        confirmLabel="Save anyway"
        confirmVariant="amber"
        unavailable={disconnected}
        onCancel={() => setOverwriteConfirm(false)}
        onConfirm={commitDraft}
      />
    </section>
  );
}
