/**
 * Form for adding a new agenda item.
 *
 * Fields: name (required), presenter(s) — chip input backed by the
 * user-selector autocomplete, zero or more (optional), estimated duration
 * in minutes (optional). Matches the layout from the original screenshots:
 * a horizontal row of labelled inputs with Create/Cancel buttons.
 */

import { useState, useRef, useEffect, type FormEvent } from 'react';
import { useSocket } from '../contexts/SocketContext.js';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { UserCombobox, toUserSelection, type SelectedUser } from './UserCombobox.js';
import { inputValidation } from '../lib/inputStyles.js';
import { MAX_AGENDA_ITEM_NAME_LENGTH, MAX_PRESENTERS_PER_ITEM } from '@tcq/shared';

interface AgendaFormProps {
  onCancel: () => void;
  onSubmit: () => void;
}

export function AgendaForm({ onCancel, onSubmit }: AgendaFormProps) {
  const socket = useSocket();
  const { meeting } = useMeetingState();

  const [name, setName] = useState('');
  const [presenters, setPresenters] = useState<SelectedUser[]>([]);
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

    socket?.emit('agenda:add', {
      name: trimmedName,
      presenters: presenters.map(toUserSelection),
      duration: durationValue,
    });

    onSubmit();
  }

  return (
    <form onSubmit={handleSubmit} className="border-t border-stone-200 dark:border-stone-700 pt-4">
      <h3 className="text-sm font-semibold text-stone-700 dark:text-stone-300 mb-3">New Agenda Item</h3>

      <div className="flex flex-wrap gap-3 items-start">
        {/* Name field */}
        <div className="flex-1 min-w-[200px]">
          <label htmlFor="agenda-name" className="block text-xs font-medium text-stone-600 dark:text-stone-400 mb-1">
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
            className={`w-full border border-stone-300 dark:border-stone-600 rounded px-3 py-1.5 text-sm
                       dark:bg-stone-700 dark:text-stone-100
                       focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 ${inputValidation}`}
          />
        </div>

        {/* Presenters field — chip input with autocomplete */}
        <div className="min-w-[240px] flex-1">
          <label className="block text-xs font-medium text-stone-600 dark:text-stone-400 mb-1">Presenters</label>
          <UserCombobox
            mode="multi"
            values={presenters}
            onChange={setPresenters}
            maxValues={MAX_PRESENTERS_PER_ITEM}
            meetingId={meeting?.id}
            ariaLabel="Presenters"
            placeholder="username"
          />
          <p className="text-xs text-stone-600 dark:text-stone-300 mt-0.5">
            Pick from suggestions, or type a name and press Enter for people without an account.
          </p>
        </div>

        {/* Estimate field */}
        <div className="w-24">
          <label
            htmlFor="agenda-estimate"
            className="block text-xs font-medium text-stone-600 dark:text-stone-400 mb-1"
          >
            Estimate
          </label>
          <input
            id="agenda-estimate"
            type="number"
            min="0"
            max="999"
            value={estimate}
            onChange={(e) => setEstimate(e.target.value)}
            placeholder=""
            className={`w-full border border-stone-300 dark:border-stone-600 rounded px-3 py-1.5 text-sm
                       dark:bg-stone-700 dark:text-stone-100
                       focus:outline-none focus:ring-2 focus:ring-teal-500 focus:border-teal-500 ${inputValidation}`}
          />
          <p className="text-xs text-stone-600 dark:text-stone-300 mt-0.5">Minutes</p>
        </div>

        {/* Buttons — vertically centred relative to the input row */}
        <div className="flex gap-2 self-center">
          <button
            type="submit"
            className="bg-teal-700 text-white px-4 py-1.5 rounded text-sm font-medium
                       hover:bg-teal-800 transition-colors cursor-pointer
                       focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 dark:focus:ring-offset-stone-900"
          >
            Create
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="bg-rose-600 text-white px-4 py-1.5 rounded text-sm font-medium
                       hover:bg-rose-700 transition-colors cursor-pointer
                       focus:outline-none focus:ring-2 focus:ring-rose-400 focus:ring-offset-2 dark:focus:ring-offset-stone-900"
          >
            Cancel
          </button>
        </div>
      </div>
    </form>
  );
}
