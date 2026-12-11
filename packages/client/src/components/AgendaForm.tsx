/**
 * Inline form for adding an agenda item, shown in the agenda list where the
 * item will go.
 *
 * Fields: name (required), presenter(s) — chip input backed by the
 * user-selector autocomplete, zero or more (optional), estimated duration
 * in minutes (optional). Enter saves and Escape cancels.
 */

import { useState, useRef, useEffect, type FormEvent } from 'react';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { UserCombobox, toUserSelection, type SelectedUser } from './UserCombobox.js';
import { inputValidation, textField } from '../lib/inputStyles.js';
import { cancelOnEscape } from '../lib/inlineForm.js';
import { MAX_AGENDA_ITEM_NAME_LENGTH, MAX_AGENDA_MINUTES, MAX_PRESENTERS_PER_ITEM } from '@tcq/shared';
import { InlineFormActions } from './InlineFormActions.js';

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

  const [name, setName] = useState('');
  const [presenters, setPresenters] = useState<SelectedUser[]>([]);
  // A presenter typed into the input, but not yet added to the list.
  const [typedPresenter, setTypedPresenter] = useState<SelectedUser | null>(null);
  const [estimate, setEstimate] = useState('');

  // Focus the name input when the form opens
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();

    const trimmedName = name.trim();
    if (!trimmedName) return;

    // Parse estimate: empty string or non-positive = no estimate
    const estimateMinutes = parseInt(estimate, 10);
    const durationValue = estimateMinutes > 0 ? estimateMinutes : undefined;

    submit(
      'agenda:add',
      {
        name: trimmedName,
        presenters: [...presenters, ...(typedPresenter ? [typedPresenter] : [])].map(toUserSelection),
        duration: durationValue,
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
        value={name}
        onChange={(e) => setName(e.target.value)}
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
            values={presenters}
            onChange={setPresenters}
            onTypedChange={setTypedPresenter}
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
            value={estimate}
            onChange={(e) => setEstimate(e.target.value)}
            aria-label="Estimate"
            placeholder="Estimate"
            className={`${textField} px-2 py-1 w-24 ${inputValidation}`}
          />
          min
        </span>
      </div>

      <InlineFormActions onCancel={onCancel} />
    </form>
  );
}
