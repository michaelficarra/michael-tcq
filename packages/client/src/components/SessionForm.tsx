/**
 * The inline forms for a session header: one for adding a session, shown in
 * the agenda list where the session will go, and one for editing a session,
 * shown in its row. They hold the same fields (`useSessionFields`).
 *
 * Fields: name (required) and capacity in minutes (required, positive
 * integer). Laid out like `AgendaForm`; Enter saves and Escape cancels.
 */

import { useState, useRef, useEffect, type FormEvent } from 'react';
import type { Session, SessionEditPayload } from '@tcq/shared';
import { useSubmission } from '../hooks/useSubmission.js';
import { inputValidation, textField } from '../lib/inputStyles.js';
import { cancelOnEscape } from '../lib/inlineForm.js';
import { MAX_AGENDA_MINUTES, MAX_SESSION_NAME_LENGTH } from '@tcq/shared';
import { EditActions } from './EditActions.js';
import { InlineFormActions } from './InlineFormActions.js';

/**
 * The fields of a form for a session, starting with `name` and `capacity`
 * as typed, and what they say: the name, trimmed, and the capacity in whole
 * minutes, if it is a positive number. The form needs both.
 */
function useSessionFields(initial: { name: string; capacity: string }) {
  const [name, setName] = useState(initial.name);
  const [capacity, setCapacity] = useState(initial.capacity);
  const minutes = parseInt(capacity, 10);
  return {
    name,
    setName,
    capacity,
    setCapacity,
    trimmedName: name.trim(),
    minutes: minutes > 0 ? minutes : undefined,
  };
}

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
  const fields = useSessionFields({ name: '', capacity: '' });

  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!fields.trimmedName || fields.minutes === undefined) return;
    submit(
      'session:add',
      {
        name: fields.trimmedName,
        capacity: fields.minutes,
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
          value={fields.name}
          onChange={(e) => fields.setName(e.target.value)}
          required
          maxLength={MAX_SESSION_NAME_LENGTH}
          placeholder="Session name"
          className={`${textField} px-2 py-1 flex-1 min-w-[14rem] text-base ${inputValidation}`}
        />
        <span className="flex items-center gap-1.5 text-sm text-stone-600 dark:text-stone-300">
          <input
            type="number"
            min="1"
            max={MAX_AGENDA_MINUTES}
            value={fields.capacity}
            onChange={(e) => fields.setCapacity(e.target.value)}
            required
            aria-label="Capacity"
            placeholder="Capacity"
            className={`${textField} px-2 py-1 w-24 ${inputValidation}`}
          />
          min
        </span>
      </div>

      <InlineFormActions submitLabel="Create" onCancel={onCancel} />
    </form>
  );
}

interface SessionEditorProps {
  session: Session;
  /** Close the editor: once the server has accepted the edit, or on Cancel. */
  onClose: () => void;
}

/** The form for editing `session`, in its row, opened on the session as it is. */
export function SessionEditor({ session, onClose }: SessionEditorProps) {
  const { submit } = useSubmission();
  // The session as it was when the form opened, for the same reason as an
  // agenda item's editor keeps the item's (see `AgendaItemEditor`).
  const [initial] = useState(session);
  const fields = useSessionFields({ name: session.name, capacity: String(session.capacity) });

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!fields.trimmedName || fields.minutes === undefined) return;
    const changes: Omit<SessionEditPayload, 'id'> = {};
    if (fields.trimmedName !== initial.name) changes.name = fields.trimmedName;
    if (fields.minutes !== initial.capacity) changes.capacity = fields.minutes;
    if (Object.keys(changes).length === 0) {
      onClose();
      return;
    }
    submit('session:edit', { id: session.id, ...changes }, onClose);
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
        maxLength={MAX_SESSION_NAME_LENGTH}
        autoFocus
        aria-label="Session name"
        className={`${textField} px-2 py-0.5 flex-1 min-w-[120px] ${inputValidation}`}
      />
      <input
        type="number"
        value={fields.capacity}
        onChange={(e) => fields.setCapacity(e.target.value)}
        min="1"
        max={MAX_AGENDA_MINUTES}
        required
        aria-label="Session capacity in minutes"
        className={`${textField} px-2 py-0.5 w-20 ${inputValidation}`}
      />
      <EditActions onCancel={onClose} />
    </form>
  );
}
