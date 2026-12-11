/**
 * The chairs' controls at the foot of the agenda, below the list, where the
 * things they add appear: a new entry's form opens at the end of the list
 * just above, and the epilogue just below.
 *
 *   - "Add item" opens the form for a new item at the end of the agenda,
 *     and hides while it is open, as the form takes its place. Its attached
 *     ▾ menu adds a session there instead, or imports an agenda from a URL
 *     or a file.
 *   - "Epilogue" opens the editor for the epilogue while it is unset.
 *
 * Adding at a particular row is offered by that row's ⋯ menu instead (see
 * `AgendaPanel`). The URL import form and any import error appear just
 * below the bar.
 *
 * An empty agenda, as a new meeting has, gets "Start the agenda" in place of
 * the split button (`StartOptions`): adding an item, importing a TC39 agenda,
 * and importing a JSON file, side by side, each saying what it takes, so that
 * a chair with an agenda already written finds the imports at once. They
 * hide while the form for a first entry is open, as the split button does,
 * and the import form and any error follow them. A "+ Session" beside
 * "+ Epilogue" stands in for the ▾ menu's Add session. Once the agenda has an
 * entry, the split button returns.
 */

import { useId, useRef, useState, type ReactNode } from 'react';
import { isSession, MAX_AGENDA_ENTRIES, MAX_AGENDA_FILE_BYTES, MAX_IMPORT_URL_LENGTH } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useTabDraft } from '../contexts/TabDraftsContext.js';
import { inputValidation } from '../lib/inputStyles.js';
import { ADD_LINK_CLASSES, AddSectionButton } from './AddSectionButton.js';
import { DropdownMenu } from './DropdownMenu.js';
import { ChevronDownIcon, DocumentTextIcon, LinkIcon, PlusIcon } from './icons.js';

/** Why nothing more can be added to the agenda. */
export const AGENDA_FULL_MESSAGE = `The agenda can have at most ${MAX_AGENDA_ENTRIES} entries`;

interface AgendaAddBarProps {
  /** Opens the form for a new item or session at the end of the agenda. */
  onAdd: (kind: 'item' | 'session') => void;
  /** Whether that form is open. */
  appendFormOpen: boolean;
  /** Opens the epilogue editor; omitted while the epilogue is set or being edited. */
  onAddEpilogue?: () => void;
}

export function AgendaAddBar({ onAdd, appendFormOpen, onAddEpilogue }: AgendaAddBarProps) {
  const { meeting } = useMeetingState();
  const [showImport, setShowImport] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importSlotIntoSessions, setImportSlotIntoSessions] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Also while importing and after it fails, so that the result isn't missed.
  useTabDraft(showImport || importing || importError !== null);

  if (!meeting) return null;
  const agendaFull = meeting.agenda.length >= MAX_AGENDA_ENTRIES;
  const empty = meeting.agenda.length === 0;
  const showStartOptions = empty && !appendFormOpen;
  // Slotting into sessions needs a session to slot into.
  const hasSessions = meeting.agenda.some(isSession);

  function openUrlImport() {
    setShowImport(true);
    setImportError(null);
  }

  function chooseImportFile() {
    setImportError(null);
    fileInputRef.current?.click();
  }

  function closeImport() {
    setShowImport(false);
    setImportUrl('');
    setImportSlotIntoSessions(false);
  }

  async function handleUrlImport() {
    const trimmed = importUrl.trim();
    if (!trimmed || importing || !meeting) return;
    setImporting(true);
    setImportError(null);
    try {
      const res = await fetch(`/api/meetings/${meeting.id}/import-agenda`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: trimmed,
          ...(importSlotIntoSessions && hasSessions ? { slotIntoSessions: true } : {}),
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setImportError(body.error || 'Import failed');
      } else {
        closeImport();
      }
    } catch {
      setImportError('Network error');
    } finally {
      setImporting(false);
    }
  }

  async function handleFileImport(file: File) {
    if (!meeting || importing) return;
    setImportError(null);
    // Checked here too (the server refuses it anyway) to save uploading a
    // file that can't be imported. The server measures the trimmed text,
    // so this can only be stricter by the file's leading and trailing
    // whitespace.
    if (file.size > MAX_AGENDA_FILE_BYTES) {
      setImportError(`Agenda file is too large (limit: ${MAX_AGENDA_FILE_BYTES / 1024} KB)`);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }
    setImporting(true);
    try {
      const source = await file.text();

      const res = await fetch(`/api/meetings/${meeting.id}/import-agenda-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ source }),
      });
      const body = await res.json();
      if (!res.ok) {
        setImportError(body.error || 'Import failed');
      } else {
        closeImport();
      }
    } catch {
      setImportError('Network error');
    } finally {
      setImporting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  const controls = (
    <div
      role="group"
      aria-label="Add to the agenda"
      className={`flex flex-wrap items-center gap-x-4 gap-y-2 ${showStartOptions ? 'mt-4' : ''}`}
    >
      {appendFormOpen ? null : empty ? (
        <button type="button" onClick={() => onAdd('session')} aria-label="Add session" className={ADD_LINK_CLASSES}>
          <PlusIcon className="w-4 h-4" />
          Session
        </button>
      ) : (
        // Split button: the common case on the left, the rest behind ▾.
        <div className="inline-flex rounded shadow-sm">
          <button
            type="button"
            onClick={() => onAdd('item')}
            disabled={agendaFull}
            title={agendaFull ? AGENDA_FULL_MESSAGE : undefined}
            // Raised while focused, so that its ring isn't painted over by
            // the ▾ beside it, which comes later.
            className="inline-flex items-center gap-1.5 bg-teal-700 text-white pl-3 pr-3.5 py-1.5 rounded-l text-sm font-medium
                       enabled:hover:bg-teal-800 transition-colors cursor-pointer
                       disabled:opacity-50 disabled:cursor-not-allowed focus-visible:relative focus-visible:z-10"
          >
            <PlusIcon className="w-4 h-4" />
            Add item
          </button>
          <DropdownMenu
            label="More ways to add"
            align="start"
            items={[
              {
                label: 'Add session',
                onSelect: () => onAdd('session'),
                disabled: agendaFull,
                title: agendaFull ? AGENDA_FULL_MESSAGE : undefined,
              },
              'separator',
              { label: 'Import from URL…', onSelect: openUrlImport, disabled: importing },
              { label: 'Import from file…', onSelect: chooseImportFile, disabled: importing },
            ]}
            triggerClassName="inline-flex items-center bg-teal-700 text-white px-1.5 rounded-r border-l border-teal-900/40
                              hover:bg-teal-800 transition-colors cursor-pointer"
          >
            <ChevronDownIcon />
          </DropdownMenu>
        </div>
      )}

      {onAddEpilogue && <AddSectionButton kind="epilogue" onClick={onAddEpilogue} />}

      <span aria-live="polite" className="text-sm text-stone-600 dark:text-stone-300">
        {importing ? 'Importing…' : ''}
      </span>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="sr-only"
        aria-label="Agenda file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleFileImport(file);
        }}
      />
    </div>
  );

  const importForm = (
    <>
      {showImport && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleUrlImport();
          }}
          className="flex flex-wrap items-center gap-2 mt-3"
        >
          <input
            type="url"
            value={importUrl}
            onChange={(e) => setImportUrl(e.target.value)}
            placeholder="https://github.com/tc39/agendas/blob/main/YYYY/MM.md"
            pattern="https://(github\.com/tc39/agendas/blob/main|raw\.githubusercontent\.com/tc39/agendas/refs/heads/main)/\d{4}/\d{2}\.md"
            title="URL must point to a TC39 agenda markdown file, e.g. https://github.com/tc39/agendas/blob/main/2026/03.md"
            required
            maxLength={MAX_IMPORT_URL_LENGTH}
            autoFocus
            aria-label="Agenda markdown URL"
            className={`border border-field rounded px-2 py-1 text-sm flex-1 min-w-[200px]
                       dark:bg-stone-700 dark:text-stone-100 ${inputValidation}`}
          />
          <button
            type="submit"
            disabled={importing}
            className="bg-teal-700 text-white px-3 py-1 rounded text-sm font-medium
                       enabled:hover:bg-teal-800 transition-colors cursor-pointer
                       disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {importing ? 'Importing…' : 'Import'}
          </button>
          <button
            type="button"
            onClick={() => {
              closeImport();
              setImportError(null);
            }}
            className="text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100 transition-colors cursor-pointer"
          >
            Cancel
          </button>
          {hasSessions && (
            <label className="flex items-center gap-2 text-sm text-stone-600 dark:text-stone-300 w-full">
              <input
                type="checkbox"
                checked={importSlotIntoSessions}
                onChange={(e) => setImportSlotIntoSessions(e.target.checked)}
                className="rounded border-stone-300 dark:border-stone-600"
              />
              Slot into sessions with available capacity
            </label>
          )}
        </form>
      )}

      {importError && (
        <p className="text-red-700 dark:text-red-400 text-sm mt-2" role="alert">
          {importError}
        </p>
      )}
    </>
  );

  // The import form and any error follow whatever opened the import: an
  // empty agenda's options, or the controls below the list.
  return (
    <div className="mb-4 presentation-hidden">
      {showStartOptions ? (
        <>
          <StartOptions
            importing={importing}
            urlImportOpen={showImport}
            onAddItem={() => onAdd('item')}
            onImportUrl={openUrlImport}
            onImportFile={chooseImportFile}
          />
          {importForm}
          {controls}
        </>
      ) : (
        <>
          {controls}
          {importForm}
        </>
      )}
    </div>
  );
}

interface StartOptionsProps {
  /** Whether an import is under way, which disables starting another. */
  importing: boolean;
  /** Whether the URL import form is open. */
  urlImportOpen: boolean;
  onAddItem: () => void;
  onImportUrl: () => void;
  onImportFile: () => void;
}

/** "Start the agenda": an empty agenda's 3 ways to begin, side by side, or stacked on a phone. */
function StartOptions({ importing, urlImportOpen, onAddItem, onImportUrl, onImportFile }: StartOptionsProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="font-semibold text-stone-800 dark:text-stone-100">
        Start the agenda
      </h2>
      <p className="text-sm text-stone-600 dark:text-stone-300">
        No items yet. Begin with one, or bring in an agenda you already have.
      </p>
      <ul className="mt-3 grid gap-3 sm:grid-cols-3">
        <StartOption
          icon={<PlusIcon />}
          title="Add an item"
          description="Type a name, its presenters, and an estimate."
          action="Add item"
          onClick={onAddItem}
        />
        <StartOption
          icon={<LinkIcon />}
          title="Import a TC39 agenda"
          description="Paste the link to a meeting's agenda on GitHub."
          action="Import from URL"
          onClick={onImportUrl}
          disabled={importing}
          expanded={urlImportOpen}
        />
        <StartOption
          icon={<DocumentTextIcon />}
          title="Import a JSON file"
          description="Load an agenda exported from another TCQ meeting."
          action="Choose file"
          onClick={onImportFile}
          disabled={importing}
        />
      </ul>
    </section>
  );
}

interface StartOptionProps {
  icon: ReactNode;
  title: string;
  /** What the option takes, which also describes its button to assistive technology. */
  description: string;
  /** The button's label. */
  action: string;
  onClick: () => void;
  disabled?: boolean;
  /** For an option that opens a form in place: whether that form is open. */
  expanded?: boolean;
}

/**
 * One of an empty agenda's ways to begin: a card ending in a button that
 * takes clicks anywhere on the card, through a pseudo-element stretched over
 * it, so that the card's title can stay a heading rather than become part of
 * the button's name. The card draws the button's focus ring.
 */
function StartOption({ icon, title, description, action, onClick, disabled, expanded }: StartOptionProps) {
  const descriptionId = useId();
  return (
    <li
      className="relative flex flex-col rounded-lg border border-stone-200 bg-white p-4 shadow-sm transition-colors
                 has-enabled:hover:border-teal-600 has-focus-visible:focus-ring has-disabled:opacity-50
                 dark:border-stone-700 dark:bg-stone-900 dark:has-enabled:hover:border-teal-500"
    >
      <span
        aria-hidden="true"
        className="mb-3 inline-flex size-9 items-center justify-center rounded-md border border-teal-200 bg-teal-50
                   text-teal-700 dark:border-teal-800 dark:bg-teal-950 dark:text-teal-300"
      >
        {icon}
      </span>
      <h3 className="font-semibold text-stone-800 dark:text-stone-100">{title}</h3>
      <p id={descriptionId} className="mt-1 mb-4 text-sm text-stone-600 dark:text-stone-300">
        {description}
      </p>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-describedby={descriptionId}
        aria-expanded={expanded}
        className="mt-auto self-start text-sm font-medium text-teal-700 enabled:hover:text-teal-800 dark:text-teal-400
                   dark:enabled:hover:text-teal-300 cursor-pointer disabled:cursor-not-allowed focus-visible:outline-none
                   after:absolute after:inset-0 after:rounded-lg"
      >
        {action} <span aria-hidden="true">→</span>
      </button>
    </li>
  );
}
