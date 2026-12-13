/**
 * The conclusion of a finished agenda item, below its heading in the Log tab.
 * Chairs can correct it, remove it, or add one that is missing, in place.
 *
 * The log keeps every version, so beneath one that has been changed is who
 * changed it last, and, for anybody who asks, what it said before.
 */

import { useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import type { User, UserKey } from '@tcq/shared';
import { MAX_CONCLUSION_LENGTH } from '@tcq/shared';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { textField } from '../lib/inputStyles.js';
import { CONCLUSION_CHANGE_LABELS, conclusionHistory, type ConclusionVersion } from '../lib/logSections.js';
import { nameIn } from '../lib/userNames.js';
import { ActionButton } from './ActionButton.js';
import { ClockTime } from './ClockTime.js';
import { EditActions } from './EditActions.js';
import { InlineMarkdown } from './InlineMarkdown.js';

/** The callout that a conclusion is in, and its editor. */
const CALLOUT =
  'mt-2 flex gap-x-3 rounded-r-md border-l-4 border-teal-600 bg-teal-50 px-3 py-2 dark:border-teal-400 dark:bg-teal-950/50';

/** Muted text on the callout's tint, for who wrote what. */
const MUTED = 'text-xs text-stone-600 dark:text-stone-300';

/** The callout's small text buttons, which presentation mode hides. */
const CONTROL =
  'presentation-hidden shrink-0 cursor-pointer text-xs font-medium text-teal-700 not-aria-disabled:hover:text-teal-800 ' +
  'aria-disabled:cursor-not-allowed aria-disabled:opacity-50 dark:text-teal-400 dark:not-aria-disabled:hover:text-teal-300 ' +
  'contrast-more:underline contrast-more:underline-offset-3';

interface LogConclusionProps {
  /** Every version of the conclusion, oldest first (see `ConclusionVersion`). */
  versions: readonly ConclusionVersion[];
  users: Record<UserKey, User>;
  /** Whether the viewer chairs the meeting, and so can change it. */
  isChair: boolean;
  /** Whether the meeting is being presented, which puts an open editor out of sight. */
  presenting: boolean;
  /** The ID of the item's heading, which tells its controls from those of every other item. */
  headingId: string;
}

export function LogConclusion({ versions, users, isChair, presenting, headingId }: LogConclusionProps) {
  const [editing, setEditing] = useState(false);
  // Whether the button that opens the editor should have the focus as it
  // comes back, because the editor had it.
  const [returnFocus, setReturnFocus] = useState(false);
  // Someone who stops being a chair loses the editor; without this it would
  // reappear, or its button take the focus, were they made a chair again.
  if (!isChair && (editing || returnFocus)) {
    setEditing(false);
    setReturnFocus(false);
  }

  const { latest, change, earlier } = conclusionHistory(versions);
  const inCallout = latest.text !== undefined || change !== undefined;

  const closeEditor = (hadFocus: boolean) => {
    setReturnFocus(hadFocus);
    setEditing(false);
  };

  const editButton = isChair && !editing && (
    <EditButton
      label={latest.text ? 'Edit conclusion' : 'Add conclusion'}
      headingId={headingId}
      autoFocus={returnFocus}
      onClick={() => setEditing(true)}
    />
  );

  return (
    <>
      {/* The editor takes the conclusion's place, except in presentation mode,
          which hides the editor, but keeps it for afterwards. */}
      {(!editing || presenting) && (inCallout || editButton) && (
        // The same element with and without a conclusion, so that the button
        // stays as it is, and keeps the focus if it has it, when the first one
        // arrives. The callout wraps only where it must: a short conclusion
        // shares its line with the button, and a long one has the whole width.
        <div className={inCallout ? `${CALLOUT} flex-wrap items-baseline gap-y-1` : 'mt-1 flex'}>
          {latest.text && (
            <p className={`min-w-0 text-sm text-stone-800 dark:text-stone-100 ${change ? 'basis-full' : ''}`}>
              <span className="sr-only">Conclusion: </span>
              <InlineMarkdown>{latest.text}</InlineMarkdown>
            </p>
          )}
          {change && (
            <span className={MUTED}>
              {CONCLUSION_CHANGE_LABELS[change]} {nameIn(users, latest.chairId)}
            </span>
          )}
          <EarlierVersions versions={earlier} users={users} headingId={headingId}>
            {editButton && <span className={`text-xs ${inCallout ? 'ml-auto' : ''}`}>{editButton}</span>}
          </EarlierVersions>
        </div>
      )}
      {editing && (
        <ConclusionEditor
          finishedId={versions[0].id}
          latest={latest}
          users={users}
          headingId={headingId}
          onClose={closeEditor}
        />
      )}
    </>
  );
}

interface EditButtonProps {
  label: string;
  headingId: string;
  autoFocus: boolean;
  onClick: () => void;
}

/** A component of its own, so that a lost connection renders only it again, and not its whole section of the log. */
function EditButton({ label, headingId, autoFocus, onClick }: EditButtonProps) {
  return (
    <ActionButton
      unavailable={useDisconnectedReason()}
      onClick={onClick}
      autoFocus={autoFocus}
      aria-describedby={headingId}
      className={CONTROL}
    >
      {label}
    </ActionButton>
  );
}

interface EarlierVersionsProps {
  versions: readonly ConclusionVersion[];
  users: Record<UserKey, User>;
  headingId: string;
  /** What follows the button, ahead of the list that it opens. */
  children: ReactNode;
}

/** A button that shows and hides the conclusion's earlier versions, if it has any, and their list while it is open. */
function EarlierVersions({ versions, users, headingId, children }: EarlierVersionsProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const what = versions.length === 1 ? 'original' : 'earlier versions';
  return (
    <>
      {versions.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-describedby={headingId}
          className={CONTROL}
        >
          {open ? 'Hide' : 'Show'} {what}
        </button>
      )}
      {children}
      {open && versions.length > 0 && (
        <ol
          id={listId}
          aria-label="Earlier versions"
          className="mt-1 basis-full space-y-2 border-t border-teal-600/25 pt-2 dark:border-teal-400/25
                     contrast-more:border-teal-600 contrast-more:dark:border-teal-400"
        >
          {versions.map((version) => (
            <li key={version.id}>
              <p className="text-sm text-stone-700 dark:text-stone-200">
                <InlineMarkdown>{version.text ?? ''}</InlineMarkdown>
              </p>
              <p className={MUTED}>
                {nameIn(users, version.chairId)}, <ClockTime iso={version.timestamp} />
              </p>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

interface ConclusionEditorProps {
  /** The ID of the log entry that ended the item. */
  finishedId: string;
  /** The conclusion as it stands, which the editor opens on, and which another chair may change meanwhile. */
  latest: ConclusionVersion;
  users: Record<UserKey, User>;
  headingId: string;
  /**
   * Close the editor: once the server has accepted the conclusion, or on
   * Cancel. `hadFocus` is whether the focus was still in it.
   */
  onClose: (hadFocus: boolean) => void;
}

/**
 * The field for a conclusion, with Save and Cancel. Ctrl/Cmd+Enter saves, and
 * Enter starts a new line, as in the dialog that first asks for it. Escape
 * does nothing, as a conclusion can be long.
 *
 * If another chair changes the conclusion meanwhile, the editor keeps what was
 * typed, and says so, with what theirs says. Saving then replaces it without
 * asking again, as the log keeps theirs too.
 */
function ConclusionEditor({ finishedId, latest, users, headingId, onClose }: ConclusionEditorProps) {
  const { submit } = useSubmission();
  const formRef = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState(latest.text ?? '');
  const [openedOn] = useState(latest.id);

  // A change to the same text as the draft leaves nothing to replace: it may
  // be this editor's own, saved as the connection dropped.
  const overtaken = latest.id !== openedOn && (latest.text ?? '') !== draft.trim();

  const close = () => onClose(formRef.current?.contains(document.activeElement) ?? false);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    submit('conclusion:edit', { finishedId, latestId: latest.id, conclusion: draft.trim() }, close);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      // Presses Save, which says why if it can't be used.
      e.currentTarget.form?.querySelector<HTMLButtonElement>('[type="submit"]')?.click();
    }
  }

  return (
    <form ref={formRef} onSubmit={handleSubmit} className={`${CALLOUT} presentation-hidden flex-col gap-y-2`}>
      <textarea
        ref={focusAtEnd}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={handleKeyDown}
        maxLength={MAX_CONCLUSION_LENGTH}
        aria-label="Conclusion"
        aria-describedby={headingId}
        placeholder="What was decided or concluded for this item?"
        rows={3}
        // Grows with its text, where the browser can do that by itself.
        className={`${textField} field-sizing-content max-h-96 min-h-18 w-full bg-white px-3 py-2`}
      />
      {overtaken && (
        <p role="alert" className="text-sm text-amber-900 dark:text-amber-200">
          {nameIn(users, latest.chairId)} has {latest.text ? 'changed' : 'removed'} this conclusion since you started.{' '}
          {latest.text ? (
            <>
              Saving will replace their version: <InlineMarkdown>{latest.text}</InlineMarkdown>
            </>
          ) : (
            'Saving will put yours in its place.'
          )}
        </p>
      )}
      <div className="flex items-center gap-3">
        <EditActions onCancel={close} />
        <span className={MUTED}>Ctrl/Cmd+Enter to save</span>
      </div>
    </form>
  );
}

/** Focus a field as it appears, with the caret after its text, to carry on from there. */
function focusAtEnd(field: HTMLTextAreaElement | null): void {
  field?.focus();
  field?.setSelectionRange(field.value.length, field.value.length);
}
