/**
 * The second screen of the dialog that ends an agenda item (see
 * `AdvanceAgendaConfirm`), for a chair who wants to come back to the item later:
 * where on the agenda its continuation goes, and for how long. Confirming here
 * ends the item, as it does on the first screen, but saves what is left of its
 * queue with the continuation rather than clearing it. Each session is listed
 * with the time it has left, as that is what the choice is mostly about.
 */

import { useId, type FormEvent } from 'react';
import { currentAgendaItem, type MeetingState } from '@tcq/shared';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';
import { agendaStepConfirmLabel } from '../lib/agendaStepLabel.js';
import { primaryButton, textButton } from '../lib/buttonStyles.js';
import { useCoarseNow } from '../lib/clock.js';
import {
  nextStep,
  sessionTotalsOnceEnded,
  type ContinuationDraft,
  type ContinuationPlace,
} from '../lib/continuation.js';
import { submitOnModifiedEnter } from '../lib/inlineForm.js';
import { ActionButton } from './ActionButton.js';
import { DialogError } from './DialogError.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { MinutesField } from './MinutesField.js';
import { SessionTime } from './SessionTime.js';

interface ContinuationStepProps {
  /** The meeting, on the item that confirming finishes. */
  meeting: MeetingState;
  draft: ContinuationDraft;
  onChange: (draft: ContinuationDraft) => void;
  /** Where the continuation can go. */
  places: readonly ContinuationPlace[];
  /** The one that it will go to. */
  place: ContinuationPlace;
  /** Why the item can no longer have a continuation, if it can't. */
  unavailable: string | undefined;
  /** End the item, and add its continuation. */
  onConfirm: () => void;
  /** Why the server refused that, if it did. */
  error: string | null;
  onBack: () => void;
}

export function ContinuationStep({
  meeting,
  draft,
  onChange,
  places,
  place,
  unavailable,
  onConfirm,
  error,
  onBack,
}: ContinuationStepProps) {
  const radioName = useId();
  const summaryId = useId();
  const pauseNoteId = useId();
  const disconnected = useDisconnectedReason();
  const totals = sessionTotalsOnceEnded(meeting, useCoarseNow());
  const queueCount = meeting.queue.orderedIds.length;
  const { starting, pauses } = nextStep(meeting, place.afterId);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    onConfirm();
  }

  return (
    // The browser says what is wrong with the estimate, if anything is.
    <form onSubmit={handleSubmit} onKeyDown={submitOnModifiedEnter}>
      <h3 {...dialogTitleFocus} className="mb-3 text-lg font-semibold text-stone-800 outline-none dark:text-stone-200">
        Add continuation
      </h3>
      <div className="mb-4 flex flex-col gap-2 text-sm text-stone-700 dark:text-stone-200">
        <p id={summaryId}>
          <InlineMarkdown className="font-semibold text-stone-800 dark:text-stone-100">
            {currentAgendaItem(meeting)?.name ?? ''}
          </InlineMarkdown>{' '}
          will end now, and continue {place.session ? 'in the session you choose' : 'at the end of the agenda'}.
          {queueCount > 0 &&
            ` Its ${queueCount} queue ${queueCount === 1 ? 'entry' : 'entries'} will be saved and restored later.`}
        </p>
        {pauses && <p id={pauseNoteId}>The meeting will pause until you resume it.</p>}
      </div>

      {place.session && (
        // With more than a few sessions it scrolls, to keep the buttons in view.
        <fieldset
          className="mb-4 max-h-72 min-w-0 divide-y divide-stone-200 overflow-y-auto rounded-control border border-stone-200
                     dark:divide-stone-700 dark:border-stone-700"
        >
          <legend className="sr-only">Session</legend>
          {places.map(
            ({ session, afterId }) =>
              session && (
                <label
                  key={session.id}
                  className="flex cursor-pointer items-baseline gap-2.5 px-3 py-2 text-sm hover:bg-stone-50
                             dark:hover:bg-stone-800/60"
                >
                  <input
                    type="radio"
                    name={radioName}
                    checked={session.id === place.session?.id}
                    onChange={() => onChange({ ...draft, sessionId: session.id })}
                    className="shrink-0 translate-y-0.5"
                  />
                  <span className="min-w-0 flex-1">
                    {/* Where they don't fit on 1 line, as on a phone, the time goes below the name. */}
                    <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                      <InlineMarkdown className="min-w-0 font-semibold wrap-break-word text-stone-800 dark:text-stone-100">
                        {session.name}
                      </InlineMarkdown>
                      <SessionTime
                        runTotal={totals.get(session.id) ?? 0}
                        capacity={session.capacity}
                        isPast={false}
                        className="text-xs"
                      />
                    </span>
                    <span className="block wrap-break-word text-stone-600 dark:text-stone-300">
                      {afterId === session.id ? (
                        'No items yet'
                      ) : (
                        <>
                          After <InlineMarkdown>{entryName(meeting, afterId)}</InlineMarkdown>
                        </>
                      )}
                    </span>
                  </span>
                </label>
              ),
          )}
        </fieldset>
      )}

      <div className="mb-4 flex items-center gap-1.5 text-sm text-stone-700 dark:text-stone-200">
        For
        <MinutesField
          value={draft.minutes ?? ''}
          onChange={(minutes) => onChange({ ...draft, minutes })}
          label="Estimate in minutes"
          placeholder="Estimate"
          min={0}
        />
      </div>

      <DialogError error={error} />

      <div className="flex justify-end gap-3">
        <button type="button" onClick={onBack} className={textButton}>
          Back
        </button>
        <ActionButton
          type="submit"
          unavailable={disconnected ?? unavailable}
          aria-describedby={pauses ? `${summaryId} ${pauseNoteId}` : summaryId}
          className={`${primaryButton} px-4 py-1.5`}
        >
          {agendaStepConfirmLabel(starting, pauses)}
        </ActionButton>
      </div>
    </form>
  );
}

/** What the agenda entry `id` is called. */
function entryName({ agenda }: MeetingState, id: string): string {
  return agenda.find((entry) => entry.id === id)?.name ?? '';
}
