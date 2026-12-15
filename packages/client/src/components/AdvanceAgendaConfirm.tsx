/**
 * The contents of the dialog that the chair dock's agenda step opens:
 * **Next Agenda Item**, **Conclude session** on the last item of a session with
 * more to come after it, or **Conclude meeting** on the last item. It is the
 * chair's last look before the meeting moves on, so it says what the step
 * does before asking them to take it:
 *
 * - **Ending / Starting**: the item that confirming finishes, and the one it
 *   makes current, each with its presenters. While there are others to come,
 *   **Change…** below the second opens a list of them, to start one of those
 *   instead (see `NextItemSelect`), which moves it to just after the ending
 *   item. On the last item nothing starts, so only the ending item is named,
 *   and the dialog and its button read "Conclude meeting" instead.
 * - **The pause**: at the end of a session, nothing starts until a chair
 *   resumes the meeting. So what comes next, labelled "Next", is the end of the
 *   session, a line below it says that the meeting will pause, and the dialog
 *   and its button read "Conclude session". Choosing an item there prolongs the
 *   session with it, and the dialog is then as it is before any other item.
 * - **Conclusion**: a field, focused on open, for what the ending item
 *   decided. Ctrl/Cmd+Enter in it confirms, as the button does. However the
 *   dialog closes, the text is kept until the item ends, and opening the
 *   dialog again says when it was last changed. A note beside its label says
 *   that it can be changed later, in the Log (see `LogConclusion`), so that
 *   nobody has to wait for the wording to be right. On phones, whose keyboard
 *   would cover most of this as the dialog opens, a button stands in for the
 *   field, below whatever has been written. It opens the sheet that everything
 *   else is written in there (see `ConclusionSheet`).
 * - **Its continuation**: while the item looks unfinished, **Add
 *   continuation…** turns the dialog to a second screen, which puts the rest of
 *   the item, and of its queue, off until later (see `ContinuationStep`). Once
 *   offered, the button stays until the dialog closes, so that it doesn't go
 *   from under the chair because somebody leaves the queue.
 * - **The poll it closes**: while a poll is running, an amber notice says
 *   that it will close, and that the log will keep it with the ending item.
 *   It gives the votes so far, as they come in, for the chair to go by as
 *   they write the conclusion, and has Copy Results beside it.
 * - **The queue it clears**: while entries are queued, an amber warning says
 *   how many will go, with a Copy Queue button beside it, so that a chair who
 *   wants to keep them can copy them in the dock's Copy Queue format, without
 *   first cancelling and finding that action in the dock's menu.
 *
 * Confirming is a routine step rather than a destructive one, so the
 * button takes the teal primary style; red stays reserved for Point of
 * Order.
 *
 * MeetingFooter owns the dialog, below every tab with the chair dock that
 * opens it, and keeps what the chair has put in it.
 */

import { useId, useRef, useState, type ReactNode } from 'react';
import type { ActivePoll, AgendaItem, MeetingState, NextAgendaItemPayload, User, UserKey } from '@tcq/shared';
import {
  continuationNameError,
  currentAgendaItem,
  endsSession,
  itemsToCome,
  MAX_AGENDA_ENTRIES,
  MAX_CONCLUSION_LENGTH,
  pollResults,
} from '@tcq/shared';
import { useFormsInSheet } from '../contexts/FormSheetContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { dialogAutoFocusAtEnd, dialogTitleFocus } from '../hooks/useNativeDialog.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { agendaStepConfirmLabel, agendaStepLabel } from '../lib/agendaStepLabel.js';
import { useCoarseNow } from '../lib/clock.js';
import {
  continuationDue,
  continuationPlaces,
  defaultContinuationPlace,
  nextStep,
  suggestedEstimate,
  withItemNext,
  type ContinuationDraft,
} from '../lib/continuation.js';
import { textField } from '../lib/inputStyles.js';
import { parseMinutes } from '../lib/minutes.js';
import { pollResultsAsText } from '../lib/poll.js';
import { queueAsText } from '../lib/queueText.js';
import { AGENDA_FULL } from '../lib/unavailable.js';
import { nameIn } from '../lib/userNames.js';
import { localiseDateTimes, plainDisplayText } from '../lib/zonedDateTime.js';
import { ActionButton } from './ActionButton.js';
import { ClockTime } from './ClockTime.js';
import { ConclusionSheet } from './ConclusionSheet.js';
import { ContinuationStep } from './ContinuationStep.js';
import { CopyButton } from './CopyButton.js';
import { DialogError } from './DialogError.js';
import { ChartBarIcon } from './icons.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { NextItemSelect } from './NextItemSelect.js';
import { outlineButton, primaryButton, textButton } from '../lib/buttonStyles.js';

interface AdvanceAgendaConfirmProps {
  /** The meeting, on the item that confirming finishes. */
  meeting: MeetingState;
  /** The conclusion being written for the ending item. */
  conclusion: string;
  onConclusionChange: (conclusion: string) => void;
  /** When the conclusion was last changed, if the dialog opened on one kept from earlier; otherwise null. */
  draftKeptFrom: string | null;
  /** Whether the chair is writing the conclusion in the phone's sheet, over the dialog. */
  writing: boolean;
  onWritingChange: (writing: boolean) => void;
  /** The ID of the item that the chair has chosen to come next, or undefined to leave that to the agenda. */
  nextItemId: string | undefined;
  onNextItemChange: (nextItemId: string | undefined) => void;
  /** What the chair has chosen about a continuation of the item. */
  continuation: ContinuationDraft;
  onContinuationChange: (continuation: ContinuationDraft) => void;
  /** Record the conclusion and take the step, with what else the chair has asked for. */
  onConfirm: (step: Pick<NextAgendaItemPayload, 'continuation' | 'nextItemId'>) => void;
  /** Why the server refused the step, if it did. */
  error: string | null;
  onCancel: () => void;
}

export function AdvanceAgendaConfirm({
  meeting,
  conclusion,
  onConclusionChange,
  draftKeptFrom,
  writing,
  onWritingChange,
  nextItemId,
  onNextItemChange,
  continuation,
  onContinuationChange,
  onConfirm,
  error,
  onCancel,
}: AdvanceAgendaConfirmProps) {
  const draftNoteId = useId();
  const laterNoteId = useId();
  const pauseNoteId = useId();
  const pollNoticeId = useId();
  const queueNoteId = useId();
  const disconnected = useDisconnectedReason();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const inSheet = useFormsInSheet();
  const { users, poll, queue } = meeting;
  const queueCount = queue.orderedIds.length;

  // Offered once it is due, or straight away if the chair has looked at adding
  // one before, and so has choices to go back to.
  const now = useCoarseNow();
  const due = continuation.minutes !== undefined || continuationDue(meeting, now);
  const [offered, setOffered] = useState(due);
  if (due && !offered) setOffered(true);
  // Whether the chair is adding one, on the dialog's second screen.
  const [adding, setAdding] = useState(false);

  // The meeting with what the chair has chosen to come next in its place, which
  // everything below that says what confirming leads to goes by.
  const planned = withItemNext(meeting, nextItemId);
  const chosen = planned === meeting ? undefined : nextStep(planned).starting;
  const nextChoice = chosen ? { nextItemId: chosen.id } : {};

  const places = offered ? continuationPlaces(planned) : [];
  const place =
    places.find(({ session }) => session !== undefined && session.id === continuation.sessionId) ??
    defaultContinuationPlace(planned, places);
  // With nowhere left to add one, the chair is back on the first screen, and
  // stays there: they may be writing the conclusion when there is somewhere again.
  if (adding && !place) setAdding(false);

  const ending = currentAgendaItem(meeting);
  if (!ending) return null;

  const cannotContinue = meeting.agenda.length >= MAX_AGENDA_ENTRIES ? AGENDA_FULL : continuationNameError(ending.name);
  if (adding && place) {
    return (
      <ContinuationStep
        meeting={planned}
        draft={continuation}
        onChange={onContinuationChange}
        places={places}
        place={place}
        unavailable={cannotContinue}
        onConfirm={() =>
          onConfirm({
            ...nextChoice,
            continuation: { afterId: place.afterId, duration: parseMinutes(continuation.minutes ?? '') },
          })
        }
        error={error}
        onBack={() => setAdding(false)}
      />
    );
  }

  const { starting, pauses } = nextStep(planned);
  // With 1 item to come, the only choice is whether the session ends before it.
  const choosable = endsSession(meeting) || itemsToCome(meeting).length > 1;
  // A screen reader hears what confirming does besides with the button.
  const consequenceIds = [pauses && pauseNoteId, poll && pollNoticeId, queueCount > 0 && queueNoteId].filter(Boolean);

  function addContinuation() {
    // Suggested once, so that it doesn't change under the chair as time passes.
    onContinuationChange({ ...continuation, minutes: continuation.minutes ?? String(suggestedEstimate(meeting, now)) });
    setAdding(true);
  }

  return (
    <>
      <h3
        {...(inSheet ? dialogTitleFocus : undefined)}
        className="text-lg font-semibold text-stone-800 outline-none dark:text-stone-200 mb-3"
      >
        {agendaStepLabel(starting, pauses)}
      </h3>

      {/* The tinted band and small uppercase labels are the now card's, which
          names the current item the same way. */}
      <div
        className="mb-4 flex flex-col gap-3 rounded-lg border border-stone-200 dark:border-stone-700 bg-stone-50
                   dark:bg-stone-800/60 px-4 py-3 text-sm"
      >
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3">
          <SummaryRow term="Ending">
            <ItemName item={ending} />
            <Presenters item={ending} users={users} />
          </SummaryRow>
          {starting && (
            <SummaryRow term={pauses ? 'Next' : 'Starting'}>
              {pauses ? (
                <>
                  <span className={summaryName}>End of session</span>
                  <p id={pauseNoteId} className="text-stone-700 dark:text-stone-200">
                    The meeting will pause until you resume it.
                  </p>
                </>
              ) : (
                <>
                  <ItemName item={starting} />
                  <Presenters item={starting} users={users} />
                </>
              )}
              {choosable && <NextItemSelect meeting={meeting} chosen={chosen} onChoose={onNextItemChange} />}
            </SummaryRow>
          )}
        </dl>
      </div>

      {inSheet ? (
        <WrittenConclusion
          conclusion={conclusion}
          draftKeptFrom={draftKeptFrom}
          onWrite={() => onWritingChange(true)}
        />
      ) : (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 mb-1 text-xs font-medium">
            <label htmlFor="agenda-conclusion" className="text-stone-600 dark:text-stone-400">
              Conclusion (optional)
            </label>
            <span id={laterNoteId} className="font-normal text-stone-600 dark:text-stone-400">
              You can add or change this later, in the Log.
            </span>
            <DraftNote id={draftNoteId} keptFrom={draftKeptFrom} />
          </div>
          <textarea
            id="agenda-conclusion"
            // Focus on open so the chair can start typing immediately, or carry
            // on from a draft, without having to click into the field.
            ref={dialogAutoFocusAtEnd}
            // A screen reader hears the notes above with the field.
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
            className={`${textField} w-full px-3 py-2 mb-4`}
          />
        </>
      )}
      {writing && (
        <ConclusionSheet
          conclusion={conclusion}
          item={`${agendaItemNumbers(meeting.agenda).get(ending.id)} · ${plainDisplayText(ending.name)}`}
          onSave={onConclusionChange}
          onClose={() => onWritingChange(false)}
        />
      )}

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
            <Consequence id={queueNoteId} icon="⚠" getCopyText={() => queueAsText(meeting)} copyLabel="Copy Queue">
              {queueCount} {queueCount === 1 ? 'entry' : 'entries'} will be cleared from the queue
            </Consequence>
          )}
        </div>
      )}

      <DialogError error={error} />

      <div className="flex flex-wrap gap-3 justify-end">
        <button type="button" onClick={onCancel} className={textButton}>
          Cancel
        </button>
        {/* A phone has no room for it beside the others. */}
        {place && (
          <ActionButton
            onClick={addContinuation}
            unavailable={cannotContinue}
            className={`${outlineButton} px-3.5 py-1.25 max-sm:order-first max-sm:basis-full`}
          >
            Add continuation…
          </ActionButton>
        )}
        <ActionButton
          ref={confirmRef}
          onClick={() => onConfirm(nextChoice)}
          unavailable={disconnected}
          aria-describedby={consequenceIds.join(' ') || undefined}
          className={`${primaryButton} px-4 py-1.5`}
        >
          {agendaStepConfirmLabel(starting, pauses)}
        </ActionButton>
      </div>
    </>
  );
}

interface DraftNoteProps {
  id: string;
  /** When the conclusion was last changed, if the dialog opened on one kept from earlier; otherwise null. */
  keptFrom: string | null;
}

/** Says that the conclusion is one that the chair wrote before they last closed the dialog, if it is. */
function DraftNote({ id, keptFrom }: DraftNoteProps) {
  if (keptFrom === null) return null;
  return (
    <span id={id} className="text-teal-700 dark:text-teal-400">
      Draft kept from <ClockTime iso={keptFrom} />
    </span>
  );
}

interface WrittenConclusionProps {
  conclusion: string;
  draftKeptFrom: string | null;
  /** Open the sheet to write the conclusion in. */
  onWrite: () => void;
}

/**
 * The conclusion on phones: as much of it as 3 lines hold, if there is one, and
 * a button that opens the sheet to write it in. The button is the same element
 * either way, so that the focus is back on it as the sheet closes, whatever was
 * saved there.
 */
function WrittenConclusion({ conclusion, draftKeptFrom, onWrite }: WrittenConclusionProps) {
  const actionId = useId();
  const draftNoteId = useId();
  const laterNoteId = useId();
  const written = conclusion.trim() !== '';
  return (
    <div className="mb-4 rounded border border-stone-300 text-sm dark:border-stone-600">
      {written && (
        <div className="px-4 pt-3">
          <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 text-xs font-medium">
            <span className="text-stone-600 dark:text-stone-400">Conclusion</span>
            <DraftNote id={draftNoteId} keptFrom={draftKeptFrom} />
          </div>
          <p className="line-clamp-3 wrap-anywhere text-stone-800 dark:text-stone-100">
            <InlineMarkdown>{conclusion}</InlineMarkdown>
          </p>
        </div>
      )}
      <button
        type="button"
        onClick={onWrite}
        aria-labelledby={actionId}
        aria-describedby={written && draftKeptFrom !== null ? `${draftNoteId} ${laterNoteId}` : laterNoteId}
        className="flex min-h-11 w-full cursor-pointer flex-wrap items-center justify-between gap-x-3 rounded px-4 py-2
                   text-left transition-colors hover:bg-stone-50 dark:hover:bg-stone-800"
      >
        <span id={actionId} className="font-medium text-teal-700 dark:text-teal-300">
          {written ? (
            'Edit conclusion'
          ) : (
            <>
              <span aria-hidden="true">+ </span>Add a conclusion
            </>
          )}
        </span>
        <span id={laterNoteId} className="text-stone-600 dark:text-stone-400">
          or later, in the Log
        </span>
      </button>
    </div>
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

/**
 * A row of the dialog's summary, in the enclosing `<dl>`'s grid: a label, and
 * what it names. The label names that in turn, so that a screen reader says
 * which row a control in it, such as **Change…**, is in, and a test can find the
 * row by its label. A group within the `<dd>` has the name, as a name on a
 * `<dd>` itself isn't reliably given (Playwright, for one, ignores it).
 */
function SummaryRow({ term, children }: { term: string; children: ReactNode }) {
  const termId = useId();
  return (
    <>
      <dt
        id={termId}
        className="text-xs font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400 select-none"
      >
        {term}
      </dt>
      <dd className="min-w-0">
        <div role="group" aria-labelledby={termId}>
          {children}
        </div>
      </dd>
    </>
  );
}

/** The look of what a row of the summary names, above the details of it. */
const summaryName = 'font-semibold text-stone-800 dark:text-stone-100';

function ItemName({ item }: { item: AgendaItem }) {
  return <InlineMarkdown className={summaryName}>{item.name}</InlineMarkdown>;
}

interface PresentersProps {
  item: AgendaItem;
  users: Record<UserKey, User>;
}

/** Who presents `item`, below its name, if anybody does. */
function Presenters({ item, users }: PresentersProps) {
  if (item.presenterIds.length === 0) return null;
  return (
    <p className="text-stone-600 dark:text-stone-300">{item.presenterIds.map((id) => nameIn(users, id)).join(', ')}</p>
  );
}
