/**
 * The forms for an agenda item: one for adding an item, shown in the agenda list
 * where the item will go, and one for editing an item, shown in its row. On
 * phones, both are in a sheet instead (see `EditorForm`). They hold the same
 * fields (`useAgendaItemFields`).
 *
 * Fields: name (required), presenter(s) — chip input backed by the
 * user-selector autocomplete, zero or more (optional), estimated duration
 * in minutes (optional). Enter submits and Escape cancels.
 */

import { useState } from 'react';
import type { AgendaEditPayload, AgendaItem, User, UserKey } from '@tcq/shared';
import { useFormsInSheet } from '../contexts/FormSheetContext.js';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { UserCombobox, toUserSelection, type SelectedUser } from './UserCombobox.js';
import { parseMinutes } from '../lib/minutes.js';
import { isolate, MAX_AGENDA_ITEM_NAME_LENGTH, MAX_PRESENTERS_PER_ITEM, roundToMinutes } from '@tcq/shared';
import { EditorForm } from './EditorForm.js';
import { EntryNameField } from './EntryNameField.js';
import { MinutesField } from './MinutesField.js';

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
  return {
    name,
    setName,
    presenters,
    setPresenters,
    // What the presenters' input starts with if the form is drawn again
    // elsewhere, as when a phone is turned on its side.
    typedPresenter: typedPresenter && 'handle' in typedPresenter ? typedPresenter.handle : undefined,
    setTypedPresenter,
    duration,
    setDuration,
    trimmedName: name.trim(),
    namedPresenters: typedPresenter ? [...presenters, typedPresenter] : presenters,
    minutes: parseMinutes(duration),
  };
}

interface PresentersFieldProps {
  fields: ReturnType<typeof useAgendaItemFields>;
  meetingId: string | undefined;
}

/** The field for an item's presenters: a chip for each, and an input with suggestions for adding more. */
function PresentersField({ fields, meetingId }: PresentersFieldProps) {
  return (
    <UserCombobox
      mode="multi"
      values={fields.presenters}
      initialText={fields.typedPresenter}
      onChange={fields.setPresenters}
      onTypedChange={fields.setTypedPresenter}
      maxValues={MAX_PRESENTERS_PER_ITEM}
      meetingId={meetingId}
      ariaLabel="Presenters"
      placeholder="Add presenters…"
    />
  );
}

interface AgendaFormProps {
  /**
   * Where the item goes: just after the entry with this id, first when
   * null, or appended when undefined.
   */
  afterId?: string | null;
  /** The name of that entry, for the sheet to say, as it covers where the item goes. */
  below?: string;
  onCancel: () => void;
  /** Called once the server has accepted the item. */
  onSubmit: () => void;
}

export function AgendaForm({ afterId, below, onCancel, onSubmit }: AgendaFormProps) {
  const { submit, error } = useSubmission({ inDialog: useFormsInSheet() });
  const { meeting } = useMeetingState();
  const fields = useAgendaItemFields({ name: '', presenters: [], duration: '' });

  function handleSubmit() {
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
    <EditorForm
      title="Add agenda item"
      note={below !== undefined ? `Below “${isolate(below)}”` : undefined}
      label="Add agenda item"
      submitLabel="Add"
      error={error}
      grownBy={fields.presenters}
      onSubmit={handleSubmit}
      onCancel={onCancel}
    >
      <div className="flex flex-col gap-2 max-sm:gap-3">
        <EntryNameField
          value={fields.name}
          onChange={fields.setName}
          maxLength={MAX_AGENDA_ITEM_NAME_LENGTH}
          label="Agenda item name"
          placeholder="Agenda item name"
          className="w-full"
        />

        <div className="flex flex-wrap items-start gap-2 max-sm:flex-col max-sm:items-stretch max-sm:gap-3">
          <div className="sm:min-w-[14rem] sm:flex-1">
            <PresentersField fields={fields} meetingId={meeting?.id} />
          </div>

          <MinutesField
            value={fields.duration}
            onChange={fields.setDuration}
            label="Estimate"
            placeholder="Estimate"
            min={0}
          />
        </div>
      </div>
    </EditorForm>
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

/** The form for editing `item`, opened on the item as it is. */
export function AgendaItemEditor({ item, users, meetingId, isPast, onClose }: AgendaItemEditorProps) {
  const { submit, error } = useSubmission({ inDialog: useFormsInSheet() });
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
  function handleSubmit() {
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
    <EditorForm
      title="Edit agenda item"
      submitLabel="Save"
      error={error}
      grownBy={fields.presenters}
      className="flex-1"
      onSubmit={handleSubmit}
      onCancel={onClose}
    >
      <div className="flex flex-wrap items-start gap-2 max-sm:flex-col max-sm:items-stretch max-sm:gap-3">
        <EntryNameField
          value={fields.name}
          onChange={fields.setName}
          maxLength={MAX_AGENDA_ITEM_NAME_LENGTH}
          label="Agenda item name"
          className="sm:min-w-[120px] sm:flex-1"
        />
        <div className="sm:max-w-[24rem] sm:min-w-[10rem]">
          <PresentersField fields={fields} meetingId={meetingId} />
        </div>
        <MinutesField
          value={fields.duration}
          onChange={fields.setDuration}
          label={isPast ? 'Duration in minutes' : 'Estimate in minutes'}
          placeholder={isPast ? 'Duration' : 'Estimate'}
          min={0}
        />
      </div>
    </EditorForm>
  );
}
