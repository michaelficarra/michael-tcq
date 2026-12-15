/**
 * Modal dialog in which a chair chooses what to add from an agenda that has
 * been read, before any of it is. An agenda is often imported again as late
 * items come in, so whatever is on the meeting's agenda already starts unticked,
 * below what is new. It also shows what TCQ made of the document.
 *
 * Reading takes a while, so the chair may have opened another dialog by then.
 * This one waits for that to close.
 */

import { useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  formatShortDuration,
  MAX_AGENDA_ENTRIES,
  type AgendaDocumentEntry,
  type AgendaEntry,
  type ImportAgendaBody,
} from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useTabHidden } from '../contexts/TabDraftsContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useLastShown } from '../hooks/useLastShown.js';
import { dialogTitleFocus, useOpenInTurn } from '../hooks/useNativeDialog.js';
import {
  alreadyOnAgenda,
  countEntries,
  importSummary,
  requestImport,
  type AgendaReading,
} from '../lib/agendaImport.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';
import { AGENDA_FULL } from '../lib/unavailable.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ActionButton } from './ActionButton.js';
import { Dialog } from './Dialog.js';
import { DialogError } from './DialogError.js';

/** The dialog's title, and its accessible name. */
const TITLE = 'Import agenda';

/** Why nothing can be added while nothing is ticked. */
const NOTHING_TICKED = 'Tick what you want to add';

/** Says that the connection failed as entries were being added, by when the server may have added them. */
const NO_ANSWER = 'The server didn’t answer, so this may not have been added. Check your agenda before trying again.';

interface ImportAgendaDialogProps {
  /** What to choose from, or null while the dialog is closed. */
  reading: AgendaReading | null;
  /** Called however the dialog is dismissed without adding anything. */
  onCancel: () => void;
  /** Called once what was chosen has been added. */
  onAdded: () => void;
}

export function ImportAgendaDialog({ reading, onCancel, onAdded }: ImportAgendaDialogProps) {
  const { meeting } = useMeetingState();
  const open = reading !== null;
  const shown = useLastShown(reading);
  // The dialog closes while its tab is hidden, as a modal that nobody could see
  // would still hold the rest of the page, but what has been ticked is kept.
  const hidden = useTabHidden();
  const onShow = useOpenInTurn(open && !hidden);
  const summaryId = useId();

  // The entries that the chair has ticked or unticked. The rest are ticked if
  // they are new.
  const [choices, setChoices] = useState<ReadonlyMap<AgendaDocumentEntry, boolean>>(new Map());
  // Which entries were on the agenda already as the chair pressed Add, from then
  // until the server refuses. What was added joins them before the dialog has
  // closed, and its rows shouldn't change as it goes.
  const [sentWith, setSentWith] = useState<readonly boolean[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController>(null);

  // Each opening starts afresh. Adjusted while rendering.
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setChoices(new Map());
      setSentWith(null);
      setError(null);
    }
  }

  function handleCancel() {
    request.current?.abort();
    onCancel();
  }

  async function handleAdd(entries: AgendaDocumentEntry[], already: readonly boolean[]) {
    if (!meeting || !reading) return;
    setSentWith(already);
    setError(null);
    const { signal } = (request.current = new AbortController());
    const body: ImportAgendaBody = { entries, slotIntoSessions: reading.slotIntoSessions };
    const result = await requestImport(meeting.id, 'import-agenda', body, { noAnswer: NO_ANSWER, signal });
    if (signal.aborted) return;
    if (result.error === undefined) {
      onAdded();
      return;
    }
    setSentWith(null);
    setError(result.error);
  }

  return (
    <Dialog
      open={onShow}
      // It also reports closing when it is the tab that closed it.
      onClose={() => {
        if (onShow) handleCancel();
      }}
      label={TITLE}
      describedBy={summaryId}
      size="lg"
    >
      {shown && meeting && (
        <Choices
          entries={shown.entries}
          agenda={meeting.agenda}
          choices={choices}
          onChoose={(entry, ticked) => setChoices(new Map(choices).set(entry, ticked))}
          sentWith={sentWith}
          error={error}
          summaryId={summaryId}
          onAdd={handleAdd}
          onCancel={handleCancel}
        />
      )}
    </Dialog>
  );
}

interface ChoicesProps {
  entries: readonly AgendaDocumentEntry[];
  /** The meeting's agenda, as it now is. */
  agenda: readonly AgendaEntry[];
  choices: ReadonlyMap<AgendaDocumentEntry, boolean>;
  onChoose: (entry: AgendaDocumentEntry, ticked: boolean) => void;
  /** While what was chosen is being added: which entries were on the agenda already before that. */
  sentWith: readonly boolean[] | null;
  /** Why the server refused to add what was chosen, if it did. */
  error: string | null;
  /** The ID to give the summary, which describes the dialog. */
  summaryId: string;
  /** Add `chosen`, given which of all the entries are on the agenda `already`. */
  onAdd: (chosen: AgendaDocumentEntry[], already: readonly boolean[]) => void;
  onCancel: () => void;
}

/**
 * The dialog's contents. A component of their own so that the entries are
 * compared with the agenda only while there is somebody to see it.
 */
function Choices({ entries, agenda, choices, onChoose, sentWith, error, summaryId, onAdd, onCancel }: ChoicesProps) {
  const disconnected = useDisconnectedReason('add this');
  const now = useMemo(() => alreadyOnAgenda(entries, agenda), [entries, agenda]);
  const already = sentWith ?? now;
  const isTicked = (i: number) => choices.get(entries[i]) ?? !already[i];

  // In the document's order, as they are to be on the agenda, unlike the rows.
  const chosen = entries.filter((_, i) => isTicked(i));
  const rows = [...entries.keys()].sort((a, b) => Number(already[a]) - Number(already[b]));
  const { lead, rest } = importSummary(entries, already);
  const someAlready = already.includes(true);

  const tooMany = agenda.length + chosen.length > MAX_AGENDA_ENTRIES;
  const unavailable =
    disconnected ?? (sentWith !== null || (tooMany ? AGENDA_FULL : chosen.length === 0 ? NOTHING_TICKED : undefined));

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onAdd(chosen, already);
  }

  return (
    <form onSubmit={handleSubmit}>
      <h2 {...dialogTitleFocus} className="mb-2 text-lg font-semibold text-stone-800 outline-none dark:text-stone-200">
        {TITLE}
      </h2>
      <p id={summaryId} className="mb-3 text-sm text-pretty text-stone-600 dark:text-stone-300">
        <strong className="font-semibold text-stone-800 dark:text-stone-100">{lead}</strong> {rest}
      </p>

      {/* Only the list scrolls, to keep the buttons in view. It is `relative` so
          that its rows' absolutely positioned (`sr-only`) text scrolls with
          them, rather than making the dialog taller. */}
      <fieldset
        className="relative mb-4 max-h-[calc(100dvh-20rem)] min-h-24 min-w-0 divide-y divide-stone-200 overflow-y-auto
                   rounded-control border border-stone-200 dark:divide-stone-700 dark:border-stone-700"
      >
        <legend className="sr-only">What to add</legend>
        {rows.map((i) => (
          <ChoiceRow
            key={i}
            entry={entries[i]}
            already={already[i]}
            highlighted={someAlready && !already[i]}
            ticked={isTicked(i)}
            onTick={(ticked) => onChoose(entries[i], ticked)}
          />
        ))}
      </fieldset>

      <DialogError error={error} />

      <div className="flex justify-end gap-3">
        <button type="button" onClick={onCancel} className={textButton}>
          Cancel
        </button>
        <ActionButton type="submit" unavailable={unavailable} className={`${primaryButton} px-4 py-1.5`}>
          {sentWith ? 'Adding…' : `Add ${countEntries(chosen)}`.trim()}
        </ActionButton>
      </div>
    </form>
  );
}

interface ChoiceRowProps {
  entry: AgendaDocumentEntry;
  /** Whether it is on the agenda already. */
  already: boolean;
  /** Whether to mark it as new, among others that aren't. */
  highlighted: boolean;
  ticked: boolean;
  onTick: (ticked: boolean) => void;
}

/**
 * An entry to choose, with its time and, if it is new, its presenters. Its name
 * is plain text, as most items of a TC39 agenda are links, and pressing one
 * would open it rather than tick it.
 */
function ChoiceRow({ entry, already, highlighted, ticked, onTick }: ChoiceRowProps) {
  const isSession = entry.type === 'session';
  const minutes = isSession ? entry.capacity : entry.duration;
  const details = [
    ...(isSession || already ? [] : [entry.presenters?.join(', ')]),
    minutes === undefined ? '' : formatShortDuration(Math.round(minutes)),
  ].filter(Boolean);
  return (
    <label
      className={`flex cursor-pointer items-baseline gap-2.5 px-3 py-2 text-sm ${
        highlighted
          ? 'bg-teal-50 hover:bg-teal-100 dark:bg-teal-950/50 dark:hover:bg-teal-900/50'
          : 'hover:bg-stone-50 dark:hover:bg-stone-800/60'
      }`}
    >
      <input
        type="checkbox"
        checked={ticked}
        onChange={(e) => onTick(e.target.checked)}
        className="shrink-0 translate-y-0.5"
      />
      {/* Where they don't fit on 1 line, as on a phone, the details go below the name. */}
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
        <span
          className={`min-w-0 wrap-anywhere ${
            already ? 'text-stone-600 dark:text-stone-400' : 'text-stone-800 dark:text-stone-100'
          } ${highlighted || isSession ? 'font-semibold' : ''}`}
        >
          {isSession && <span className="sr-only">Session: </span>}
          {plainDisplayText(entry.name)}
        </span>
        <span className="text-stone-600 tabular-nums dark:text-stone-400">{details.join(' · ')}</span>
      </span>
      {already && <span className="sr-only">, on your agenda already</span>}
    </label>
  );
}
