/**
 * The contents of the dialog that the chair dock's agenda step opens:
 * **Next Agenda Item**, or **Conclude meeting** on the last item. It is the
 * chair's last look before the meeting moves on, so it says what the step
 * does before asking them to take it:
 *
 * - **Ending / Starting**: the item that confirming finishes, and the one it
 *   makes current, each with its presenters. On the last item nothing
 *   starts, so only the ending item is named, and the dialog and its button
 *   read "Conclude meeting" instead.
 * - **Conclusion**: a field, focused on open, for what the ending item
 *   decided. Ctrl/Cmd+Enter in it confirms, as the button does.
 * - **The queue it clears**: while entries are queued, an amber warning
 *   says how many will go, with a Copy Queue button beside it, so that a
 *   chair who wants to keep them can copy them in the dock's Copy Queue
 *   format, without first cancelling and finding that action in the
 *   dock's menu.
 *
 * Confirming is a routine step rather than a destructive one, so the
 * button takes the teal primary style; red stays reserved for Point of
 * Order.
 *
 * MeetingFooter owns the `<dialog>` element and its lifecycle, below every
 * tab with the chair dock that opens it, and chooses the items this names
 * (its `advanceItems`).
 */

import { useId } from 'react';
import type { AgendaItem, User, UserKey } from '@tcq/shared';
import { MAX_CONCLUSION_LENGTH, userDisplayName } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { dialogAutoFocus } from '../hooks/useNativeDialog.js';
import { CopyButton } from './CopyButton.js';
import { DialogError } from './DialogError.js';
import { InlineMarkdown } from './InlineMarkdown.js';

interface AdvanceAgendaConfirmProps {
  /** The current item, which confirming finishes. */
  ending: AgendaItem;
  /** The item confirming makes current, or undefined on the last item, where confirming concludes the meeting. */
  starting: AgendaItem | undefined;
  /** The conclusion being written for the ending item. */
  conclusion: string;
  onConclusionChange: (conclusion: string) => void;
  /** Record the conclusion and take the step. */
  onConfirm: () => void;
  /** Why the server refused the step, if it did. */
  error: string | null;
  onCancel: () => void;
  /** How many entries are queued, all of which confirming clears. */
  queueCount: number;
  /** The queue as Copy Queue's clipboard text, read at copy time. */
  getQueueText: () => string;
}

export function AdvanceAgendaConfirm({
  ending,
  starting,
  conclusion,
  onConclusionChange,
  onConfirm,
  error,
  onCancel,
  queueCount,
  getQueueText,
}: AdvanceAgendaConfirmProps) {
  const { meeting } = useMeetingState();
  const warningId = useId();
  const users = meeting?.users ?? {};
  const action = starting ? 'Next Agenda Item' : 'Conclude meeting';

  return (
    <>
      <h3 className="text-lg font-semibold text-stone-800 dark:text-stone-200 mb-3">{action}</h3>

      {/* The tinted band and small uppercase labels are the now card's, which
          names the current item the same way. */}
      <dl
        className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3 mb-4 rounded-lg border
                   border-stone-200 dark:border-stone-700 bg-stone-50 dark:bg-stone-800/60 px-4 py-3 text-sm"
      >
        <ItemSummary label="Ending" item={ending} users={users} />
        {starting && <ItemSummary label="Starting" item={starting} users={users} />}
      </dl>

      <label htmlFor="agenda-conclusion" className="block text-xs font-medium text-stone-600 dark:text-stone-400 mb-1">
        Conclusion (optional)
      </label>
      <textarea
        id="agenda-conclusion"
        // Focus on open so the chair can start typing immediately
        // without having to click into the field.
        ref={dialogAutoFocus}
        value={conclusion}
        onChange={(e) => onConclusionChange(e.target.value)}
        maxLength={MAX_CONCLUSION_LENGTH}
        onKeyDown={(e) => {
          // Ctrl/Cmd+Enter submits the dialog — the chair can advance
          // without leaving the keyboard. A bare Enter keeps inserting
          // newlines so multi-line conclusions still work.
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            onConfirm();
          }
        }}
        placeholder="What was decided or concluded for this item?"
        rows={4}
        className="w-full border border-field rounded px-3 py-2 text-sm mb-3
                   dark:bg-stone-700 dark:text-stone-100"
      />

      {queueCount > 0 && (
        // The chrome of PollSetup's notice, the other amber warning that
        // carries its own way out.
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-4 rounded border border-amber-300 dark:border-amber-700
                     bg-amber-50 dark:bg-amber-900/30 px-3 py-2 text-sm text-amber-900 dark:text-amber-200"
        >
          <span aria-hidden="true">⚠</span>
          <span id={warningId} className="min-w-0 flex-1">
            {queueCount} {queueCount === 1 ? 'entry' : 'entries'} will be cleared from the queue
          </span>
          <CopyButton
            getText={getQueueText}
            className="text-sm font-medium border border-amber-400 dark:border-amber-600 rounded px-2 py-0.5
                       hover:bg-amber-100 dark:hover:bg-amber-800/50 transition-colors cursor-pointer"
          >
            Copy Queue
          </CopyButton>
        </div>
      )}

      <DialogError error={error} />

      <div className="flex gap-3 justify-end">
        <button
          type="button"
          onClick={onCancel}
          className="text-sm text-stone-600 dark:text-stone-300 hover:text-stone-800 dark:hover:text-stone-100
                     transition-colors cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={onConfirm}
          // A screen reader hears what confirming clears with the button.
          aria-describedby={queueCount > 0 ? warningId : undefined}
          className="bg-teal-700 hover:bg-teal-800 text-white px-4 py-1.5 rounded text-sm font-medium
                     transition-colors cursor-pointer"
        >
          {starting ? 'Advance' : action}
        </button>
      </div>
    </>
  );
}

interface ItemSummaryProps {
  /** "Ending" or "Starting". */
  label: string;
  item: AgendaItem;
  users: Record<UserKey, User>;
}

/**
 * One row of the dialog's summary, a term and its definition in the
 * enclosing `<dl>`'s grid: the item's name, and its presenters, if it has
 * any, beneath it.
 */
function ItemSummary({ label, item, users }: ItemSummaryProps) {
  const presenters = item.presenterIds.map((pid) => {
    // The meeting may hold no record of a presenter, as the now card allows.
    const user: User | undefined = users[pid];
    return user ? userDisplayName(user) : 'unknown';
  });
  return (
    <>
      <dt className="text-xs font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400 select-none">
        {label}
      </dt>
      <dd className="min-w-0">
        <InlineMarkdown className="font-semibold text-stone-800 dark:text-stone-100">{item.name}</InlineMarkdown>
        {presenters.length > 0 && <p className="text-stone-600 dark:text-stone-300">{presenters.join(', ')}</p>}
      </dd>
    </>
  );
}
