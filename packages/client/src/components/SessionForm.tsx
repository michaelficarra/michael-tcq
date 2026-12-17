/**
 * The forms for a session header: one for adding a session, shown in the agenda
 * list where the session will go, and one for editing a session, shown in its
 * row. On phones, both are in a sheet instead (see `EditorForm`). They hold the
 * same fields (`useSessionFields`).
 *
 * Fields: name (required) and capacity in minutes (required, positive
 * integer). Laid out like `AgendaForm`; Enter submits and Escape cancels.
 */

import { useState } from 'react';
import type { Session, SessionEditPayload } from '@tcq/shared';
import { useFormsInSheet } from '../contexts/FormSheetContext.js';
import { useSubmission } from '../hooks/useSubmission.js';
import { parseMinutes } from '../lib/minutes.js';
import { isolate, MAX_SESSION_NAME_LENGTH } from '@tcq/shared';
import { EditorForm } from './EditorForm.js';
import { EntryNameField } from './EntryNameField.js';
import { MinutesField } from './MinutesField.js';

/**
 * The fields of a form for a session, starting with `name` and `capacity`
 * as typed, and what they say: the name, trimmed, and the capacity in whole
 * minutes, if it is a positive number. The form needs both.
 */
function useSessionFields(initial: { name: string; capacity: string }) {
  const [name, setName] = useState(initial.name);
  const [capacity, setCapacity] = useState(initial.capacity);
  return {
    name,
    setName,
    capacity,
    setCapacity,
    trimmedName: name.trim(),
    minutes: parseMinutes(capacity),
  };
}

interface SessionFormProps {
  /**
   * Where the session goes: just after the entry with this id, first when
   * null, or appended when undefined.
   */
  afterId?: string | null;
  /** The name of that entry, for the sheet to say, as it covers where the session goes. */
  below?: string;
  onCancel: () => void;
  /** Called once the server has accepted the session. */
  onSubmit: () => void;
}

export function SessionForm({ afterId, below, onCancel, onSubmit }: SessionFormProps) {
  const { submit, error } = useSubmission({ inDialog: useFormsInSheet() });
  const fields = useSessionFields({ name: '', capacity: '' });

  function handleSubmit() {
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
    <EditorForm
      title="Add session"
      note={below !== undefined ? `Below “${isolate(below)}”` : undefined}
      label="Add session"
      submitLabel="Add"
      error={error}
      onSubmit={handleSubmit}
      onCancel={onCancel}
    >
      <div className="flex flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch max-sm:gap-3">
        <EntryNameField
          value={fields.name}
          onChange={fields.setName}
          maxLength={MAX_SESSION_NAME_LENGTH}
          label="Session name"
          placeholder="Session name"
          className="sm:min-w-[14rem] sm:flex-1"
        />
        <MinutesField
          value={fields.capacity}
          onChange={fields.setCapacity}
          label="Capacity"
          placeholder="Capacity"
          min={1}
          required
        />
      </div>
    </EditorForm>
  );
}

interface SessionEditorProps {
  session: Session;
  /** Close the editor: once the server has accepted the edit, or on Cancel. */
  onClose: () => void;
}

/** The form for editing `session`, opened on the session as it is. */
export function SessionEditor({ session, onClose }: SessionEditorProps) {
  const { submit, error } = useSubmission({ inDialog: useFormsInSheet() });
  // The session as it was when the form opened, for the same reason as an
  // agenda item's editor keeps the item's (see `AgendaItemEditor`).
  const [initial] = useState(session);
  const fields = useSessionFields({ name: session.name, capacity: String(session.capacity) });

  function handleSubmit() {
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
    <EditorForm
      title="Edit session"
      submitLabel="Save"
      error={error}
      className="flex-1"
      onSubmit={handleSubmit}
      onCancel={onClose}
    >
      <div className="flex flex-wrap items-center gap-2 max-sm:flex-col max-sm:items-stretch max-sm:gap-3">
        <EntryNameField
          value={fields.name}
          onChange={fields.setName}
          maxLength={MAX_SESSION_NAME_LENGTH}
          label="Session name"
          className="sm:min-w-[120px] sm:flex-1"
        />
        <MinutesField
          value={fields.capacity}
          onChange={fields.setCapacity}
          label="Session capacity in minutes"
          placeholder="Capacity"
          min={1}
          required
        />
      </div>
    </EditorForm>
  );
}
