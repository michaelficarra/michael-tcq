/**
 * The chairs' controls for adding to the end of the agenda, below the list,
 * where a new entry's form opens. "Add item" opens the form for a new item,
 * and hides while it is open, as the form takes its place. Its attached ▾
 * menu adds a session there instead, or imports an agenda from a URL or a
 * file. Once an agenda has been read, a dialog asks which of its entries to add
 * (see `ImportAgendaDialog`).
 *
 * Adding at a particular row is offered by that row's ⋯ menu instead (see
 * `AgendaPanel`). The URL import form, and why a document couldn't be read,
 * appear just below the bar.
 *
 * An empty agenda, as a new meeting has, gets "Start the agenda" in place of
 * the split button (`StartOptions`): adding an item, importing a TC39 agenda,
 * and importing a JSON file, side by side, each saying what it takes, so that
 * a chair with an agenda already written finds the imports at once. They
 * hide while the form for a first entry is open, as the split button does,
 * and the import form and any error follow them. A "+ Session" below stands
 * in for the ▾ menu's Add session. Once the agenda has an entry, the split
 * button returns.
 */

import { useId, useRef, useState, type ReactNode } from 'react';
import {
  isSession,
  MAX_AGENDA_ENTRIES,
  MAX_AGENDA_FILE_BYTES,
  MAX_IMPORT_URL_LENGTH,
  type ReadAgendaBody,
  type ReadAgendaFileBody,
  type ReadAgendaResponse,
} from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useTabDraft } from '../contexts/TabDraftsContext.js';
import { useToast } from '../contexts/ToastContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { requestImport, type AgendaReading } from '../lib/agendaImport.js';
import { inputValidation, textField } from '../lib/inputStyles.js';
import { ActionButton } from './ActionButton.js';
import { DropdownMenu } from './DropdownMenu.js';
import { ChevronDownIcon, DocumentTextIcon, LinkIcon, PlusIcon } from './icons.js';
import { ImportAgendaDialog } from './ImportAgendaDialog.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';
import { AGENDA_FULL } from '../lib/unavailable.js';

interface AgendaAddBarProps {
  /** Opens the form for a new item or session at the end of the agenda. */
  onAdd: (kind: 'item' | 'session') => void;
  /** Whether that form is open there, rather than in the phone's sheet. */
  appendFormOpen: boolean;
}

export function AgendaAddBar({ onAdd, appendFormOpen }: AgendaAddBarProps) {
  const { meeting } = useMeetingState();
  const [showImport, setShowImport] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importSlotIntoSessions, setImportSlotIntoSessions] = useState(false);
  // Whether a document is being read, and what was read from the last one, until
  // the chair has chosen from it.
  const [importing, setImporting] = useState(false);
  const [reading, setReading] = useState<AgendaReading | null>(null);
  const readRequest = useRef<AbortController>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // An import is sent over HTTP, and may get through even so, but the agenda
  // itself comes over the connection: what is on it already, for the chair to
  // choose by, and what they then add to it.
  const disconnected = useDisconnectedReason();
  const { showToast } = useToast();
  // Also while a document is read, so that what comes of it isn't missed.
  useTabDraft(showImport || importing || importError !== null || reading !== null);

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

  /** Have the server read a document, then ask what to add from it. */
  async function readAgenda(endpoint: 'read-agenda' | 'read-agenda-file', body: ReadAgendaBody | ReadAgendaFileBody) {
    if (!meeting) return;
    setImporting(true);
    setImportError(null);
    const { signal } = (readRequest.current = new AbortController());
    const { answer, error } = await requestImport<ReadAgendaResponse>(meeting.id, endpoint, body, {
      noAnswer: 'Network error',
      signal,
    });
    if (signal.aborted) return;
    setImporting(false);
    if (answer) {
      setReading({
        entries: answer.entries,
        slotIntoSessions: endpoint === 'read-agenda' && importSlotIntoSessions && hasSessions,
      });
    } else setImportError(error);
  }

  function cancelUrlImport() {
    readRequest.current?.abort();
    setImporting(false);
    setImportError(null);
    closeImport();
  }

  function handleUrlImport() {
    const url = importUrl.trim();
    if (url && !importing) void readAgenda('read-agenda', { url });
  }

  async function handleFileImport(file: File) {
    // Clearing the field lets the same file be chosen again.
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (importing) return;
    // The file may have been chosen in a dialog that was open as the
    // connection went.
    if (disconnected) {
      showToast({ message: disconnected });
      return;
    }
    // Checked here too (the server refuses it anyway) to save uploading a
    // file that can't be imported. The server measures the trimmed text,
    // so this can only be stricter by the file's leading and trailing
    // whitespace.
    if (file.size > MAX_AGENDA_FILE_BYTES) {
      setImportError(`Agenda file is too large (limit: ${MAX_AGENDA_FILE_BYTES / 1024} KB)`);
      return;
    }
    let source: string;
    try {
      source = await file.text();
    } catch {
      // As when it has been moved or deleted since it was chosen.
      setImportError('The file could not be read');
      return;
    }
    await readAgenda('read-agenda-file', { source });
  }

  const fullReason = disconnected ?? (agendaFull ? AGENDA_FULL : undefined);
  const importingReason = disconnected ?? (importing ? 'An import is under way' : undefined);

  const controls = (
    <div
      role="group"
      aria-label="Add to the agenda"
      className={`flex flex-wrap items-center gap-x-4 gap-y-2 ${showStartOptions ? 'mt-4' : ''}`}
    >
      {appendFormOpen ? null : empty ? (
        <ActionButton
          onClick={() => onAdd('session')}
          unavailable={fullReason}
          aria-label="Add session"
          className="inline-flex items-center gap-1 text-sm font-medium text-teal-700 dark:text-teal-400
                     not-aria-disabled:hover:text-teal-800 dark:not-aria-disabled:hover:text-teal-300
                     not-aria-disabled:hover:underline contrast-underline cursor-pointer aria-disabled:cursor-not-allowed
                     aria-disabled:opacity-50"
        >
          <PlusIcon className="w-4 h-4" />
          Session
        </ActionButton>
      ) : (
        // Split button: the common case on the left, the rest behind ▾.
        <div className="inline-flex rounded shadow-sm">
          <ActionButton
            onClick={() => onAdd('item')}
            unavailable={fullReason}
            // Raised while focused, so that its ring isn't painted over by
            // the ▾ beside it, which comes later.
            className="inline-flex items-center gap-1.5 bg-teal-700 text-on-accent pl-3 pr-3.5 py-1.5 rounded-l text-sm font-medium
                       not-aria-disabled:hover:bg-teal-800 transition-colors cursor-pointer
                       aria-disabled:opacity-50 aria-disabled:cursor-not-allowed focus-visible:relative focus-visible:z-10"
          >
            <PlusIcon className="w-4 h-4" />
            Add item
          </ActionButton>
          <DropdownMenu
            label="More ways to add"
            align="start"
            items={[
              { label: 'Add session', onSelect: () => onAdd('session'), unavailable: fullReason },
              'separator',
              { label: 'Import from URL…', onSelect: openUrlImport, unavailable: importingReason },
              { label: 'Import from file…', onSelect: chooseImportFile, unavailable: importingReason },
            ]}
            triggerClassName="inline-flex items-center bg-teal-700 text-on-accent px-1.5 rounded-r border-l border-teal-900/40
                              hover:bg-teal-800 transition-colors cursor-pointer"
          >
            <ChevronDownIcon />
          </DropdownMenu>
        </div>
      )}

      <span aria-live="polite" className="text-sm text-stone-600 dark:text-stone-300">
        {importing ? 'Reading the agenda…' : ''}
      </span>
    </div>
  );

  const importForm = (
    <>
      {showImport && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleUrlImport();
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
            className={`${textField} px-2 py-1 flex-1 min-w-[200px] ${inputValidation}`}
          />
          <ActionButton type="submit" unavailable={importingReason} className={`${primaryButton} px-3 py-1`}>
            {importing ? 'Reading…' : 'Import'}
          </ActionButton>
          <button type="button" onClick={cancelUrlImport} className={textButton}>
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
    <div className="mb-4">
      {showStartOptions ? (
        <>
          <StartOptions
            addUnavailable={fullReason}
            importUnavailable={importingReason}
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
      {/* Both layouts share this field, so that it stays the same element as the
          agenda gets its first entry, or loses its last. A file picker gives
          the file to the field that opened it, however long ago that was. */}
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
      {/* Cancelling leaves the form open, as its URL may need correcting. */}
      <ImportAgendaDialog
        reading={reading}
        onCancel={() => setReading(null)}
        onAdded={() => {
          setReading(null);
          closeImport();
        }}
      />
    </div>
  );
}

interface StartOptionsProps {
  /** Why an item can't be added at the moment, if it can't. */
  addUnavailable: string | undefined;
  /** Why an import can't be started, as while another is under way. */
  importUnavailable: string | undefined;
  /** Whether the URL import form is open. */
  urlImportOpen: boolean;
  onAddItem: () => void;
  onImportUrl: () => void;
  onImportFile: () => void;
}

/** "Start the agenda": an empty agenda's 3 ways to begin, side by side, or stacked on a phone. */
function StartOptions({
  addUnavailable,
  importUnavailable,
  urlImportOpen,
  onAddItem,
  onImportUrl,
  onImportFile,
}: StartOptionsProps) {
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
          unavailable={addUnavailable}
        />
        <StartOption
          icon={<LinkIcon />}
          title="Import a TC39 agenda"
          description="Paste the link to a meeting's agenda on GitHub."
          action="Import from URL"
          onClick={onImportUrl}
          unavailable={importUnavailable}
          expanded={urlImportOpen}
        />
        <StartOption
          icon={<DocumentTextIcon />}
          title="Import a JSON file"
          description="Load an agenda exported from another TCQ meeting."
          action="Choose file"
          onClick={onImportFile}
          unavailable={importUnavailable}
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
  /** Why the option can't be chosen at the moment, if it can't. */
  unavailable?: string;
  /** For an option that opens a form in place: whether that form is open. */
  expanded?: boolean;
}

/**
 * One of an empty agenda's ways to begin: a card ending in a button that
 * takes clicks anywhere on the card, through a pseudo-element stretched over
 * it, so that the card's title can stay a heading rather than become part of
 * the button's name. The card draws the button's focus ring.
 */
function StartOption({ icon, title, description, action, onClick, unavailable, expanded }: StartOptionProps) {
  const descriptionId = useId();
  return (
    <li
      className="relative flex flex-col rounded-lg border border-stone-200 bg-white p-4 shadow-sm transition-colors
                 not-has-aria-disabled:hover:border-teal-600 has-focus-visible:focus-ring has-aria-disabled:opacity-50
                 contrast-more:has-aria-disabled:border-dashed contrast-more:has-aria-disabled:opacity-100
                 dark:border-stone-700 dark:bg-stone-900 dark:not-has-aria-disabled:hover:border-teal-500"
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
      <ActionButton
        onClick={onClick}
        unavailable={unavailable}
        aria-describedby={descriptionId}
        aria-expanded={expanded}
        className="mt-auto self-start text-sm font-medium text-teal-700 not-aria-disabled:hover:text-teal-800
                   dark:text-teal-400 dark:not-aria-disabled:hover:text-teal-300 cursor-pointer
                   contrast-underline aria-disabled:cursor-not-allowed focus-visible:outline-none
                   after:absolute after:inset-0 after:rounded-lg"
      >
        {action} <span aria-hidden="true">→</span>
      </ActionButton>
    </li>
  );
}
