/**
 * The contents of the dialog that the chair dock's agenda step opens:
 * **Next Agenda Item**, **Conclude session** on the last item of a session with
 * more to come after it, or **Conclude meeting** on the last item. It is the
 * chair's last look before the meeting moves on, so it says what the step
 * does before asking them to take it:
 *
 * - **Ending / Starting**: the item that confirming finishes, and the one it
 *   makes current, each with its presenters. On the last item nothing
 *   starts, so only the ending item is named, and the dialog and its button
 *   read "Conclude meeting" instead.
 * - **The pause**: at the end of a session, nothing starts until a chair
 *   resumes the meeting. So the second item is labelled "Next", a line below
 *   it says that the meeting will pause, and the dialog and its button read
 *   "Conclude session".
 * - **Conclusion**: a field, focused on open, for what the ending item
 *   decided. Ctrl/Cmd+Enter in it confirms, as the button does. However the
 *   dialog closes, the text is kept until the item ends, and opening the
 *   dialog again says when it was last changed. A line beneath says that it
 *   can be changed later, in the Log (see `LogConclusion`), so that nobody
 *   has to wait for the wording to be right.
 * - **The poll it closes**: while a poll is running, an amber notice says
 *   that it will close, and that the log will keep it with the ending item.
 *   It gives the votes so far, as they come in, for the chair to go by as
 *   they write the conclusion, and has Copy Results beside it.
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
 * MeetingFooter owns the dialog, below every tab with the chair dock that
 * opens it, and chooses the items this names (its `advanceItems`).
 */

import { useId, useRef, type ReactNode } from 'react';
import type { ActivePoll, AgendaItem, User, UserKey } from '@tcq/shared';
import { MAX_CONCLUSION_LENGTH } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { dialogAutoFocusAtEnd } from '../hooks/useNativeDialog.js';
import { agendaStepLabel } from '../lib/agendaStepLabel.js';
import { textField } from '../lib/inputStyles.js';
import { pollResults, pollResultsAsText } from '../lib/poll.js';
import { nameIn } from '../lib/userNames.js';
import { localiseDateTimes } from '../lib/zonedDateTime.js';
import { ActionButton } from './ActionButton.js';
import { ClockTime } from './ClockTime.js';
import { CopyButton } from './CopyButton.js';
import { DialogError } from './DialogError.js';
import { ChartBarIcon } from './icons.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';

interface AdvanceAgendaConfirmProps {
  /** The current item, which confirming finishes. */
  ending: AgendaItem;
  /** The item confirming makes current, or undefined on the last item, where confirming concludes the meeting. */
  starting: AgendaItem | undefined;
  /** Whether confirming pauses the meeting instead, for `starting` to become current once a chair resumes it. */
  pauses: boolean;
  /** The conclusion being written for the ending item. */
  conclusion: string;
  onConclusionChange: (conclusion: string) => void;
  /** When the conclusion was last changed, if the dialog opened on one kept from earlier; otherwise null. */
  draftKeptFrom: string | null;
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
  pauses,
  conclusion,
  onConclusionChange,
  draftKeptFrom,
  onConfirm,
  error,
  onCancel,
  queueCount,
  getQueueText,
}: AdvanceAgendaConfirmProps) {
  const { meeting } = useMeetingState();
  const draftNoteId = useId();
  const laterNoteId = useId();
  const pauseNoteId = useId();
  const pollNoticeId = useId();
  const warningId = useId();
  const disconnected = useDisconnectedReason();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const users = meeting?.users ?? {};
  const poll = meeting?.poll;
  const action = agendaStepLabel(starting, pauses);
  // A screen reader hears what confirming does besides with the button.
  const consequenceIds = [pauses && pauseNoteId, poll && pollNoticeId, queueCount > 0 && warningId].filter(Boolean);

  return (
    <>
      <h3 className="text-lg font-semibold text-stone-800 dark:text-stone-200 mb-3">{action}</h3>

      {/* The tinted band and small uppercase labels are the now card's, which
          names the current item the same way. */}
      <div
        className="mb-4 flex flex-col gap-3 rounded-lg border border-stone-200 dark:border-stone-700 bg-stone-50
                   dark:bg-stone-800/60 px-4 py-3 text-sm"
      >
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3">
          <ItemSummary label="Ending" item={ending} users={users} />
          {starting && <ItemSummary label={pauses ? 'Next' : 'Starting'} item={starting} users={users} />}
        </dl>
        {pauses && (
          <p id={pauseNoteId} className="text-stone-700 dark:text-stone-200">
            The meeting will pause until you resume it.
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-baseline justify-between gap-x-3 mb-1 text-xs font-medium">
        <label htmlFor="agenda-conclusion" className="text-stone-600 dark:text-stone-400">
          Conclusion (optional)
        </label>
        {draftKeptFrom !== null && (
          <span id={draftNoteId} className="text-teal-700 dark:text-teal-400">
            Draft kept from <ClockTime iso={draftKeptFrom} />
          </span>
        )}
      </div>
      <textarea
        id="agenda-conclusion"
        // Focus on open so the chair can start typing immediately, or carry
        // on from a draft, without having to click into the field.
        ref={dialogAutoFocusAtEnd}
        // A screen reader hears the notes above and below with the field.
        aria-describedby={draftKeptFrom === null ? laterNoteId : `${draftNoteId} ${laterNoteId}`}
        value={conclusion}
        onChange={(e) => onConclusionChange(e.target.value)}
        maxLength={MAX_CONCLUSION_LENGTH}
        onKeyDown={(e) => {
          // Ctrl/Cmd+Enter submits the dialog — the chair can advance
          // without leaving the keyboard. A bare Enter keeps inserting
          // newlines so multi-line conclusions still work. It presses the
          // button, which says why if it can't be used.
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            confirmRef.current?.click();
          }
        }}
        placeholder="What was decided or concluded for this item?"
        rows={4}
        className={`${textField} w-full px-3 py-2 mb-1`}
      />
      <p id={laterNoteId} className="mb-4 text-xs text-stone-600 dark:text-stone-400">
        You can add or change this later, in the Log.
      </p>

      {(poll || queueCount > 0) && (
        <div className="mb-4 flex flex-col gap-2">
          {poll && (
            <Consequence
              id={pollNoticeId}
              icon={<ChartBarIcon className="h-4 w-4" />}
              getCopyText={() => pollResultsAsText(poll)}
              copyLabel="Copy Results"
            >
              <PollToClose poll={poll} ending={ending} />
            </Consequence>
          )}
          {queueCount > 0 && (
            <Consequence id={warningId} icon="⚠" getCopyText={getQueueText} copyLabel="Copy Queue">
              {queueCount} {queueCount === 1 ? 'entry' : 'entries'} will be cleared from the queue
            </Consequence>
          )}
        </div>
      )}

      <DialogError error={error} />

      <div className="flex gap-3 justify-end">
        <button type="button" onClick={onCancel} className={textButton}>
          Cancel
        </button>
        <ActionButton
          ref={confirmRef}
          onClick={onConfirm}
          unavailable={disconnected}
          aria-describedby={consequenceIds.join(' ') || undefined}
          className={`${primaryButton} px-4 py-1.5`}
        >
          {starting && !pauses ? 'Advance' : action}
        </ActionButton>
      </div>
    </>
  );
}

interface ConsequenceProps {
  /** For the confirm button to be described by what this says. */
  id: string;
  icon: ReactNode;
  /** What confirming does. */
  children: ReactNode;
  /** What the button beside it copies, read at copy time. */
  getCopyText: () => string;
  copyLabel: string;
}

/**
 * Something else that confirming does, with a button that copies what it takes
 * away. In the chrome of PollSetup's notice, the other amber warning that
 * carries its own way out.
 */
function Consequence({ id, icon, children, getCopyText, copyLabel }: ConsequenceProps) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded border border-amber-300 dark:border-amber-700
                 bg-amber-50 dark:bg-amber-900/30 px-3 py-2 text-sm text-amber-900 dark:text-amber-200"
    >
      <span aria-hidden="true">{icon}</span>
      <div id={id} className="min-w-0 flex-1 wrap-break-word">
        {children}
      </div>
      <CopyButton
        getText={getCopyText}
        className="text-sm font-medium border border-amber-400 dark:border-amber-600 rounded px-2 py-0.5
                   hover:bg-amber-100 dark:hover:bg-amber-800/50 transition-colors cursor-pointer"
      >
        {copyLabel}
      </CopyButton>
    </div>
  );
}

/** Says that the running poll will close with the item it was about, and how it stands, leaving out options without votes. */
function PollToClose({ poll, ending }: { poll: ActivePoll; ending: AgendaItem }) {
  const results = pollResults(poll).filter(({ count }) => count > 0);
  return (
    <>
      <p>
        {poll.topic ? (
          <>
            The poll “<InlineMarkdown>{poll.topic}</InlineMarkdown>”
          </>
        ) : (
          'The running poll'
        )}{' '}
        will close, and be kept with <InlineMarkdown className="font-semibold">{ending.name}</InlineMarkdown>
        <span className="sr-only">.</span>
      </p>{' '}
      {results.length === 0 ? (
        <p>
          Nobody has voted<span className="sr-only">.</span>
        </p>
      ) : (
        <p>
          <span aria-hidden="true" className="flex flex-wrap gap-x-3 tabular-nums">
            {results.map(({ option, count }) => (
              <span key={option.id} title={localiseDateTimes(option.label)}>
                {option.emoji} {count}
              </span>
            ))}
          </span>
          {/* In a sentence, as the confirm button's description runs it into what follows. */}
          <span className="sr-only">
            Votes so far: {results.map(({ option, count }) => `${localiseDateTimes(option.label)} ${count}`).join(', ')}
            .
          </span>
        </p>
      )}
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
  const presenters = item.presenterIds.map((id) => nameIn(users, id));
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
