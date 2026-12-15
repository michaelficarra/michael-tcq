/**
 * The meeting page's footer: the rows below whichever tab is open, so that
 * entering the queue and running the meeting never need a trip to the Queue
 * tab. From the top:
 *
 * - the running poll's bar (`PollBar`), except while the poll is open as a
 *   card just above the footer (`PollCard`);
 * - the entry type buttons (`SpeakerControls`), `compact` on a phone;
 * - for chairs, while there is something for them to do, the chair dock
 *   (`ChairDock`), likewise `compact` on a phone.
 *
 * MeetingBody renders it as a row of the page below the tabs' scroller, so
 * every tab scrolls above it and nothing ever scrolls behind it. The poll's
 * bar comes first, so the rows below it stay put as a poll is hidden and
 * shown. Presentation mode leaves out the entry buttons and the dock, and
 * draws the poll's bar at the scale of the presented tabs.
 *
 * The footer casts one shadow up over the content, rather than each row its
 * own onto the row above. With no rows showing, it has no height, and the
 * shadow, inset by its negative spread, has nothing to show.
 *
 * The footer publishes its height as `--tcq-dock-height` (see
 * `usePublishedHeight`), which the toasts, fixed to the bottom of the
 * viewport, read to sit above it rather than on it. It is measured rather
 * than fixed because the poll's bar and the dock come and go, and presentation
 * mode leaves all but the poll's bar out.
 *
 * The entry buttons and the dock each keep to one line, shortening themselves
 * as the window narrows (see `useStepsToFit`).
 *
 * While the Queue tab's interaction lock holds, MeetingBody gives `lockReason`,
 * and the lock holds the footer too (see `useInteractionLock`). The footer's
 * menus are rendered in place, inside it, for the lock to reach them.
 *
 * The footer carries out the chair dock's own actions: the agenda step and the
 * dialogs that confirm it, and Copy queue. Next speaker is the meeting page's,
 * which its shortcut shares. Create poll, the entry buttons' Request poll, and
 * Restore queue open what MeetingBody and the Queue tab own.
 */

import { useRef, useState, type MouseEvent, type RefObject } from 'react';
import type { MeetingState, NextAgendaItemPayload, QueueEntryType } from '@tcq/shared';
import { currentAgendaItem, endsSession, nextAgendaItem } from '@tcq/shared';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import type { NextSpeaker } from '../hooks/useNextSpeaker.js';
import { useAgendaStepHold } from '../hooks/useAdvanceAction.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useInteractionLock } from '../hooks/useInteractionLock.js';
import { useLingering } from '../hooks/useLingering.js';
import { usePhoneLayout } from '../hooks/usePhoneLayout.js';
import { usePublishedHeight } from '../hooks/usePublishedHeight.js';
import { useSubmission } from '../hooks/useSubmission.js';
import type { AddableType } from '../lib/addable.js';
import { agendaStepLabel } from '../lib/agendaStepLabel.js';
import type { ContinuationDraft } from '../lib/continuation.js';
import { queueAsText } from '../lib/queueText.js';
import { MEETING_JUST_PAUSED, QUEUE_JUST_CHANGED } from '../lib/unavailable.js';
import { Dialog } from './ui/Dialog.js';
import { AdvanceAgendaConfirm } from './AdvanceAgendaConfirm.js';
import { ChairDock, type ChairAdvance } from './ChairDock.js';
import { PollBar } from './PollSummary.js';
import { SpeakerControls } from './SpeakerControls.js';
import { StartMeetingDialog } from './StartMeetingDialog.js';

/** What a chair has put in the advance dialog, for the current agenda item. */
interface AdvanceDraft {
  /**
   * The item it is for, and when that item became current. An item can be
   * current more than once, and a draft is only for the one time.
   */
  occurrence: string;
  conclusion: string;
  /** When the chair last changed the conclusion, or null if they haven't. */
  editedAt: string | null;
  /**
   * The `editedAt` it had as the dialog opened, for the dialog to show, or
   * null if it opened on the item's saved conclusion, or on nothing.
   */
  keptFrom: string | null;
  /** The ID of the item chosen to come next, or undefined while that is left to the agenda. */
  nextItemId: string | undefined;
  /** Where a continuation of the item goes, and for how long, if the chair has looked at adding one. */
  continuation: ContinuationDraft;
}

interface MeetingFooterProps {
  /** Lay the page out for a projector, which leaves out the entry buttons and the chair dock. */
  presenting: boolean;
  /** Why to hold every control in the footer, while the Queue tab's interaction lock holds. */
  lockReason: string | undefined;
  /** Advancing to the next speaker, for the chair dock. */
  nextSpeaker: NextSpeaker;
  /** Add a queue entry, in the pending initial-edit state (see SpeakerControls). */
  onAddEntry: (type: QueueEntryType) => void;
  /** Raise a point of order, whose reason the user has yet to write (see SpeakerControls). */
  onRaisePointOfOrder: () => void;
  /** Add one of the user's saved topics, finished (see SpeakerControls). */
  onSavedTopic: (text: string, type: AddableType) => void;
  /** Whether the running poll is open as a card, which stands in for its bar. */
  pollCardOpen: boolean;
  /** Bring back the running poll, which this viewer has hidden. */
  onShowPoll: () => void;
  /** Set to the Vote button on the poll's bar, while the bar shows. */
  voteRef: RefObject<HTMLButtonElement | null>;
  /** Open the poll setup form, for a chair to start a poll or a participant to request one. */
  onSetUpPoll: () => void;
  /** Open the Queue tab's restore panel, with its textarea focused. */
  onOpenRestore: () => void;
}

export function MeetingFooter({
  presenting,
  lockReason,
  nextSpeaker,
  onAddEntry,
  onRaisePointOfOrder,
  onSavedTopic,
  pollCardOpen,
  onShowPoll,
  voteRef,
  onSetUpPoll,
  onOpenRestore,
}: MeetingFooterProps) {
  const { meeting } = useMeetingState();
  const isChair = useIsChair();
  const phone = usePhoneLayout();
  const footerRef = useRef<HTMLDivElement>(null);
  usePublishedHeight(footerRef, '--tcq-dock-height');
  const { lockProps, hint: lockHint } = useInteractionLock(lockReason);

  // The button that opens the advance dialog is held for a moment whenever a
  // different entry comes to the front of the queue, and Resume meeting as the
  // meeting pauses (see useAgendaStepHold).
  const agendaStepHeld = useAgendaStepHold();
  const disconnected = useDisconnectedReason();

  // Whether the dialog that confirms the start of the meeting is open.
  const [showStartConfirm, setShowStartConfirm] = useState(false);

  // Whether the "advance agenda item" confirmation modal is open
  const [showAdvanceConfirm, setShowAdvanceConfirm] = useState(false);
  const { submit: submitAdvance, error: advanceError } = useSubmission({ open: showAdvanceConfirm, inDialog: true });
  // How many times it has been opened. It keys the dialog's contents, which
  // stay mounted while the dialog animates closed, so that opening it again
  // before they have gone still starts them afresh, on the first step.
  const [advanceOpenings, setAdvanceOpenings] = useState(0);

  // The meeting as the advance dialog shows it. Captured as the dialog opens
  // and kept in step while it is open (see below), but held as it animates
  // closed, by which time a confirmed step has already made the next item
  // current, or paused the meeting.
  const [shownMeeting, setShownMeeting] = useState<MeetingState | null>(null);

  // What the chair has put in the dialog. It outlives the dialog, which a stray
  // click outside closes, so that opening it again carries on from there until
  // the item ends (see `chairAdvance`). It isn't cleared then, as the dialog
  // still shows it while it animates closed.
  const [draft, setDraft] = useState<AdvanceDraft | null>(null);

  // Whether the chair has the sheet over the dialog, to write the conclusion in.
  // It goes as the dialog closes, rather than with the dialog's contents, which
  // take a moment longer.
  const [writingConclusion, setWritingConclusion] = useState(false);
  if (writingConclusion && !showAdvanceConfirm) setWritingConclusion(false);
  // As the sheet closes, the second tap of a double tap on its Save lands on the
  // dialog, which could end the item, or outside it, which would close it.
  const underSheet = useLingering(writingConclusion);
  const swallowStrayTaps = (e: MouseEvent) => {
    // A click made with the keyboard, which has a `detail` of 0, is meant.
    if (!underSheet || e.detail === 0) return;
    e.preventDefault();
    e.stopPropagation();
  };

  if (!meeting) return null;

  /**
   * Resume the meeting, or advance it past the current agenda item,
   * recording the item's `conclusion`, which the server trims and, if blank,
   * clears, starting the item `nextItemId` if one is chosen, and adding a
   * `continuation` of the current item if one is asked for. The current item
   * goes along as a precondition, so that the server refuses the step if another
   * chair has taken it first.
   */
  const advanceAgenda = (step: Omit<NextAgendaItemPayload, 'currentAgendaItemId'> = {}) =>
    submitAdvance(
      'meeting:nextAgendaItem',
      { currentAgendaItemId: meeting.current.agendaItemId ?? null, ...step },
      () => setShowAdvanceConfirm(false),
    );

  const currentItem = currentAgendaItem(meeting);

  // The first item before the meeting starts, the one it resumes with while it
  // is paused, and undefined on the last one, where advancing concludes the
  // meeting instead.
  const nextItem = nextAgendaItem(meeting);
  const pauses = endsSession(meeting);

  // Whether the meeting has yet to start, and has an item to start on (sessions
  // don't count). If that stops being so while the dialog that confirms it is
  // open, as when another chair starts the meeting first, close the dialog.
  const canStart = !currentItem && !meeting.current.paused && nextItem !== undefined;
  if (showStartConfirm && !canStart) setShowStartConfirm(false);

  // While the advance dialog is open, keep what it says in step with the
  // meeting, so that it still names the item that comes next if the agenda is
  // edited or rearranged meanwhile. If the item it finishes stops being
  // current (another chair advanced past it, or concluded the session or the
  // meeting), close it instead: confirming would act on an item the
  // conclusion wasn't written for. Adjusted during render, as
  // RenameMeetingDialog resets its draft, so no stale pair is ever drawn.
  if (showAdvanceConfirm) {
    if (!currentItem || currentItem.id !== shownMeeting?.current.agendaItemId) {
      setShowAdvanceConfirm(false);
    } else if (meeting !== shownMeeting) {
      setShownMeeting(meeting);
      // An item that has finished before brings its conclusion from then,
      // which a chair can correct in the Log while this is open.
      if (draft?.editedAt === null) setDraft({ ...draft, conclusion: currentItem.conclusion ?? '' });
    }
  }

  // The chair dock's agenda step for the current state, if there is one.
  let chairAdvance: ChairAdvance | null = null;
  if (currentItem) {
    chairAdvance = {
      // On the last item, of a session or of the meeting, the same dialog is
      // reused to record the item's conclusion; the label says so, since the
      // action doesn't step to a next item.
      label: agendaStepLabel(nextItem, pauses),
      onClick: () => {
        // Always show the dialog so the chair can record (or edit) a
        // conclusion for the outgoing item, regardless of whether the queue
        // has entries that need clearing. Carry on from what the chair has put
        // in it since the item became current. Until they have written a
        // conclusion, start from the item's saved one, which it has if it was
        // current before.
        const occurrence = `${currentItem.id}:${meeting.current.agendaItemStartTime ?? ''}`;
        const saved = currentItem.conclusion ?? '';
        const kept = draft?.occurrence === occurrence ? draft : null;
        const editedAt = kept?.editedAt ?? null;
        const conclusion = kept && editedAt !== null ? kept.conclusion : saved;
        setDraft({
          occurrence,
          conclusion,
          editedAt,
          keptFrom: conclusion === saved ? null : editedAt,
          nextItemId: kept?.nextItemId,
          continuation: kept?.continuation ?? {},
        });
        setShownMeeting(meeting);
        setAdvanceOpenings((count) => count + 1);
        setShowAdvanceConfirm(true);
      },
      unavailable: disconnected ?? (agendaStepHeld ? QUEUE_JUST_CHANGED : undefined),
    };
  } else if (meeting.current.paused) {
    chairAdvance = {
      // Without this, a paused meeting that chairs had left nothing to resume
      // with could never conclude.
      label: nextItem ? 'Resume meeting' : 'Conclude meeting',
      onClick: () => advanceAgenda(),
      unavailable: disconnected ?? (agendaStepHeld ? MEETING_JUST_PAUSED : undefined),
    };
  } else if (canStart) {
    chairAdvance = { label: 'Start meeting', onClick: () => setShowStartConfirm(true), unavailable: disconnected };
  }

  return (
    <>
      <div ref={footerRef} className="shrink-0 shadow-[0_-4px_6px_-2px_rgb(0_0_0/0.06)]" {...lockProps}>
        {!pollCardOpen && <PollBar onShow={onShowPoll} presenting={presenting} voteRef={voteRef} />}
        {!presenting && (
          <SpeakerControls
            onAddEntry={onAddEntry}
            onRaisePointOfOrder={onRaisePointOfOrder}
            onSavedTopic={onSavedTopic}
            onRequestPoll={onSetUpPoll}
            compact={phone}
          />
        )}
        {isChair && !presenting && (
          <ChairDock
            compact={phone}
            onNextSpeaker={nextSpeaker.advance}
            nextSpeakerUnavailable={nextSpeaker.unavailable}
            advance={chairAdvance}
            onCreatePoll={currentItem && !meeting.poll ? onSetUpPoll : null}
            onOpenRestore={onOpenRestore}
            getQueueText={() => queueAsText(meeting)}
          />
        )}
      </div>
      {lockHint}

      <StartMeetingDialog open={showStartConfirm} onClose={() => setShowStartConfirm(false)} />

      {/* The agenda step's confirmation modal: names the item ending and
          offers a choice of what comes next, gives the chair somewhere to
          record the ending item's conclusion and to add a continuation of it,
          and warns of the queue it clears (see AdvanceAgendaConfirm). */}
      <Dialog
        open={showAdvanceConfirm}
        onClose={() => setShowAdvanceConfirm(false)}
        label="Confirm agenda advancement"
        size="md"
        closedBy={underSheet ? 'closerequest' : 'any'}
      >
        {shownMeeting && draft && (
          <div onClickCapture={swallowStrayTaps}>
            <AdvanceAgendaConfirm
              key={advanceOpenings}
              meeting={shownMeeting}
              conclusion={draft.conclusion}
              onConclusionChange={(conclusion) =>
                setDraft({ ...draft, conclusion, editedAt: new Date().toISOString() })
              }
              draftKeptFrom={draft.keptFrom}
              writing={writingConclusion}
              onWritingChange={setWritingConclusion}
              nextItemId={draft.nextItemId}
              onNextItemChange={(nextItemId) => setDraft({ ...draft, nextItemId })}
              continuation={draft.continuation}
              onContinuationChange={(continuation) => setDraft({ ...draft, continuation })}
              onConfirm={(step) => advanceAgenda({ conclusion: draft.conclusion, ...step })}
              error={advanceError}
              onCancel={() => setShowAdvanceConfirm(false)}
            />
          </div>
        )}
      </Dialog>
    </>
  );
}
