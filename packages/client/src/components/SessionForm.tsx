/**
 * Inline form for adding a session header, shown in the agenda list where
 * the session will go.
 *
 * Fields: name (required) and capacity in minutes (required, positive
 * integer). Laid out like `AgendaForm`; Enter saves and Escape cancels.
 */

import { useState, useRef, useEffect, type FormEvent } from 'react';
import { useSubmission } from '../hooks/useSubmission.js';
import { inputValidation } from '../lib/inputStyles.js';
import { cancelOnEscape, inlineInputClasses } from '../lib/inlineForm.js';
import { MAX_AGENDA_MINUTES, MAX_SESSION_NAME_LENGTH } from '@tcq/shared';
import { InlineFormActions } from './InlineFormActions.js';

interface SessionFormProps {
  /**
   * Where the session goes: just after the entry with this id, first when
   * null, or appended when undefined.
   */
  afterId?: string | null;
  onCancel: () => void;
  /** Called once the server has accepted the session. */
  onSubmit: () => void;
}

export function SessionForm({ afterId, onCancel, onSubmit }: SessionFormProps) {
  const { submit } = useSubmission();

  const [name, setName] = useState('');
  const [capacity, setCapacity] = useState('');

  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();

    const trimmedName = name.trim();
    const capacityMinutes = parseInt(capacity, 10);
    if (!trimmedName || !(capacityMinutes > 0)) return;

    submit(
      'session:add',
      {
        name: trimmedName,
        capacity: capacityMinutes,
        ...(afterId !== undefined ? { afterId } : {}),
      },
      onSubmit,
    );
  }

  return (
    <form
      onSubmit={handleSubmit}
      onKeyDown={cancelOnEscape(onCancel)}
      aria-label="New session"
      className="flex flex-col gap-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="session-name" className="sr-only">
          Session Name
        </label>
        <input
          ref={nameRef}
          id="session-name"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={MAX_SESSION_NAME_LENGTH}
          placeholder="Session name"
          className={`${inlineInputClasses} flex-1 min-w-[14rem] text-base ${inputValidation}`}
        />
        <span className="flex items-center gap-1.5 text-sm text-stone-600 dark:text-stone-300">
          <input
            type="number"
            min="1"
            max={MAX_AGENDA_MINUTES}
            value={capacity}
            onChange={(e) => setCapacity(e.target.value)}
            required
            aria-label="Capacity"
            placeholder="Capacity"
            className={`${inlineInputClasses} w-24 ${inputValidation}`}
          />
          min
        </span>
      </div>

      <InlineFormActions onCancel={onCancel} />
    </form>
  );
}
