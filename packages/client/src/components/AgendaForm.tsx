/**
 * The inline forms for an agenda item: one for adding an item, shown in the
 * agenda list where the item will go, and one for editing an item, shown in
 * its row. They hold the same fields (`useAgendaItemFields`).
 *
 * Fields: name (required), presenter(s) — chip input backed by the
 * user-selector autocomplete, zero or more (optional), estimated duration
 * in minutes (optional). Enter saves and Escape cancels.
 */

import { useState, useRef, useEffect, type FormEvent } from 'react';
import type { AgendaEditPayload, AgendaItem, User, UserKey } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { UserCombobox, toUserSelection, type SelectedUser } from './UserCombobox.js';
import { inputValidation, textField } from '../lib/inputStyles.js';
import { cancelOnEscape } from '../lib/inlineForm.js';
import { MAX_AGENDA_ITEM_NAME_LENGTH, MAX_AGENDA_MINUTES, MAX_PRESENTERS_PER_ITEM, roundToMinutes } from '@tcq/shared';
import { EditActions } from './EditActions.js';
import { InlineFormActions } from './InlineFormActions.js';

/** What an agenda item's form holds, as typed. */
interface AgendaItemDraft {
  name: string;
  presenters: SelectedUser[];
  /** The duration in minutes, or empty for none. */
  duration: string;
}

/**
 * The fields of a form for an agenda item, starting as `initial`, and what
 * they say: the name, trimmed; everyone named as a presenter, including one
 * typed into the input but not yet added to the list, which is `presenters`
 * itself while there is none; and the duration in whole minutes, if any.
 */
function useAgendaItemFields(initial: AgendaItemDraft) {
  const [name, setName] = useState(initial.name);
  const [presenters, setPresenters] = useState(initial.presenters);
  const [typedPresenter, setTypedPresenter] = useState<SelectedUser | null>(null);
  const [duration, setDuration] = useState(initial.duration);
  const minutes = parseInt(duration, 10);
  return {
    name,
    setName,
    presenters,
    setPresenters,
    setTypedPresenter,
    duration,
    setDuration,
    trimmedName: name.trim(),
    namedPresenters: typedPresenter ? [...presenters, typedPresenter] : presenters,
    minutes: minutes > 0 ? minutes : undefined,
  };
}

interface AgendaFormProps {
  /**
   * Where the item goes: just after the entry with this id, first when
   * null, or appended when undefined.
   */
  afterId?: string | null;
  onCancel: () => void;
  /** Called once the server has accepted the item. */
  onSubmit: () => void;
}

export function AgendaForm({ afterId, onCancel, onSubmit }: AgendaFormProps) {
  const { submit } = useSubmission();
  const { meeting } = useMeetingState();
  const fields = useAgendaItemFields({ name: '', presenters: [], duration: '' });

  // Focus the name input when the form opens
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!fields.trimmedName) return;
    submit(
      'agenda:add',
      {
        name: fields.trimmedName,
        presenters: fields.namedPresenters.map(toUserSelection),
        duration: fields.minutes,
        ...(afterId !== undefined ? { afterId } : {}),
      },
      onSubmit,
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      onKeyDown={cancelOnEscape(onCancel)}
      aria-label="New agenda item"
      className="flex flex-col gap-2"
    >
      <label htmlFor="agenda-name" className="sr-only">
        Agenda Item Name
      </label>
      <input
        ref={nameRef}
        id="agenda-name"
        type="text"
        value={fields.name}
        onChange={(e) => fields.setName(e.target.value)}
        required
        maxLength={MAX_AGENDA_ITEM_NAME_LENGTH}
        placeholder="Agenda item name"
        className={`${textField} px-2 py-1 w-full text-base ${inputValidation}`}
      />

      <div className="flex flex-wrap items-start gap-2">
        {/* Presenters — chip input with autocomplete */}
        <div className="flex-1 min-w-[14rem]">
          <UserCombobox
            mode="multi"
            values={fields.presenters}
            onChange={fields.setPresenters}
            onTypedChange={fields.setTypedPresenter}
            maxValues={MAX_PRESENTERS_PER_ITEM}
            meetingId={meeting?.id}
            ariaLabel="Presenters"
            placeholder="Add presenters…"
          />
        </div>

        <span className="flex items-center gap-1.5 text-sm text-stone-600 dark:text-stone-300">
          <input
            type="number"
            min="0"
            max={MAX_AGENDA_MINUTES}
            value={fields.duration}
            onChange={(e) => fields.setDuration(e.target.value)}
            aria-label="Estimate"
            placeholder="Estimate"
            className={`${textField} px-2 py-1 w-24 ${inputValidation}`}
          />
          min
        </span>
      </div>

      <InlineFormActions submitLabel="Create" onCancel={onCancel} />
    </form>
  );
}

interface AgendaItemEditorProps {
  item: AgendaItem;
  /** The meeting's users, by key, whom the item's presenters are among. */
  users: Record<UserKey, User>;
  meetingId: string;
  /** Whether the item is past, whose duration is then what it took rather than an estimate. */
  isPast: boolean;
  /** Close the editor: once the server has accepted the edit, or on Cancel. */
  onClose: () => void;
}

/** The form for editing `item`, in its row, opened on the item as it is. */
export function AgendaItemEditor({ item, users, meetingId, isPast, onClose }: AgendaItemEditorProps) {
  const { submit } = useSubmission();
  // The fields as they were when the form opened. Saving leaves out whichever
  // are still the same, so it neither undoes what another chair has changed
  // meanwhile, nor replaces a completed item's exact realised duration by its
  // rounded display.
  const [initial] = useState((): AgendaItemDraft => ({
    name: item.name,
    // A key that resolves to a known user becomes a `{user}` chip (so the
    // avatar renders during edit); an unresolved key (rare — a free-text
    // presenter the directory never matched) degrades to a `{handle}` chip
    // carrying the raw key.
    presenters: item.presenterIds.map((k): SelectedUser => {
      const u = users[k];
      return u ? { user: u } : { handle: k };
    }),
    duration: item.durationMs != null && item.durationMs > 0 ? String(roundToMinutes(item.durationMs)) : '',
  }));
  const fields = useAgendaItemFields(initial);

  /** Submit the edit, closing the form once the server accepts it. */
  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!fields.trimmedName) return;
    const changes: Omit<AgendaEditPayload, 'id'> = {};
    if (fields.trimmedName !== initial.name) changes.name = fields.trimmedName;
    if (fields.namedPresenters !== initial.presenters) changes.presenters = fields.namedPresenters.map(toUserSelection);
    if (fields.duration !== initial.duration) changes.duration = fields.minutes ?? null;
    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    submit('agenda:edit', { id: item.id, ...changes }, onClose);
  }

  return (
    <form
      onSubmit={handleSubmit}
      onKeyDown={cancelOnEscape(onClose)}
      className="flex-1 flex flex-wrap items-center gap-2"
    >
      <input
        type="text"
        value={fields.name}
        onChange={(e) => fields.setName(e.target.value)}
        required
        maxLength={MAX_AGENDA_ITEM_NAME_LENGTH}
        autoFocus
        aria-label="Agenda item name"
        className={`${textField} px-2 py-0.5 flex-1 min-w-[120px] ${inputValidation}`}
      />
      <div className="min-w-[10rem] max-w-[24rem]">
        <UserCombobox
          mode="multi"
          values={fields.presenters}
          onChange={fields.setPresenters}
          onTypedChange={fields.setTypedPresenter}
          maxValues={MAX_PRESENTERS_PER_ITEM}
          meetingId={meetingId}
          ariaLabel="Presenters"
          placeholder="presenters"
        />
      </div>
      <input
        type="number"
        value={fields.duration}
        onChange={(e) => fields.setDuration(e.target.value)}
        min="0"
        max={MAX_AGENDA_MINUTES}
        placeholder="min"
        aria-label={isPast ? 'Duration in minutes' : 'Estimate in minutes'}
        className={`${textField} px-2 py-0.5 w-16 ${inputValidation}`}
      />
      <EditActions onCancel={onClose} />
    </form>
  );
}
