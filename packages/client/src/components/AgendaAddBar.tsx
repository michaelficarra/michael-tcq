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
 */

import { useRef, useState } from 'react';
import { MAX_AGENDA_ENTRIES, MAX_AGENDA_FILE_BYTES, MAX_IMPORT_URL_LENGTH } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { inputValidation } from '../lib/inputStyles.js';
import { AddSectionButton } from './AddSectionButton.js';
import { DropdownMenu } from './DropdownMenu.js';
import { ChevronDownIcon, PlusIcon } from './icons.js';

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

  if (!meeting) return null;
  const agendaFull = meeting.agenda.length >= MAX_AGENDA_ENTRIES;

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
          ...(importSlotIntoSessions ? { slotIntoSessions: true } : {}),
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

  return (
    <div className="mb-4 presentation-hidden">
      <div role="group" aria-label="Add to the agenda" className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {/* Split button: the common case on the left, the rest behind ▾. */}
        {!appendFormOpen && (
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
                {
                  label: 'Import from URL…',
                  onSelect: () => {
                    setShowImport(true);
                    setImportError(null);
                  },
                  disabled: importing,
                },
                {
                  label: 'Import from file…',
                  onSelect: () => {
                    setImportError(null);
                    fileInputRef.current?.click();
                  },
                  disabled: importing,
                },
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
            className={`border border-stone-300 dark:border-stone-600 rounded px-2 py-1 text-sm flex-1 min-w-[200px]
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
          <label className="flex items-center gap-2 text-sm text-stone-600 dark:text-stone-300 w-full">
            <input
              type="checkbox"
              checked={importSlotIntoSessions}
              onChange={(e) => setImportSlotIntoSessions(e.target.checked)}
              className="rounded border-stone-300 dark:border-stone-600"
            />
            Slot into sessions with available capacity
          </label>
        </form>
      )}

      {importError && (
        <p className="text-red-700 dark:text-red-400 text-sm mt-2" role="alert">
          {importError}
        </p>
      )}
    </div>
  );
}
