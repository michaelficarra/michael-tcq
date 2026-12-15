/**
 * The chair dock — every chair action, gathered into one bar that stays at
 * the bottom of the screen on every tab, however long the queue grows, and
 * ordered by how often a chair reaches for each:
 *
 * - **Next Speaker**, the action a chair takes dozens of times an hour, is the
 *   only saturated control, and shows its shortcut key (see KeyHint). Beside
 *   it is a preview of what it will do (see `nextSpeakerOutcome`): whom it
 *   will call, so the chair doesn't have to read the head of the queue first,
 *   or, with nobody queued, to whom it will hand the floor back.
 * - The agenda step (Next Agenda Item, or Conclude session or Conclude meeting
 *   on the last item of either) and Create Poll sit apart from it on the far
 *   side.
 * - Close / Open, Copy, and Restore Queue, used a few times a meeting, are
 *   folded into a **Queue** menu whose button says whether the queue is open.
 *
 * In a window too narrow for all of that on one line, Create Poll and the
 * Queue menu's items fold into one ⋯ menu (**Chair actions**), which leaves
 * Next Speaker and the agenda step, a chair's most frequent actions, as
 * buttons of their own.
 *
 * On a phone the dock is `compact`, a single row: the leading button fills it,
 * with its preview shown inside it, and the ⋯ menu holds the rest — the agenda
 * step, Create Poll, and the Queue menu's items. While the queue is closed,
 * the ⋯ button, on any screen, says "Closed".
 *
 * Before the meeting starts, the dock holds only **Start Meeting**, where Next
 * Speaker will be, beside the item it will start on. It opens a dialog to
 * confirm that (see `StartMeetingDialog`). While the meeting is paused, the dock
 * holds only **Resume Meeting**, likewise beside the item it will resume with,
 * or **Conclude meeting** if there is nothing left to resume with. There is no
 * dock before the agenda has an item to start on, or after the meeting has
 * concluded.
 *
 * The dock is the last row of the meeting's footer (`MeetingFooter`), below
 * whichever tab is open, and the footer carries out its actions. Its menu
 * must stay rendered in place rather than portalled: the Queue tab's
 * interaction lock, which holds the footer too while that tab is open,
 * reaches the dock's controls only as descendants of the footer (see
 * `useInteractionLock`).
 */

import { useId, type ReactNode } from 'react';
import { currentAgendaItem, meetingNotRunningReason, nextAgendaItem, type MeetingState } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { usePreferences } from '../contexts/PreferencesContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useCopyConfirmation } from '../hooks/useCopyConfirmation.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useKeyShortcutProps } from '../hooks/useKeyShortcutProps.js';
import { useMenuButton } from '../hooks/useMenuButton.js';
import { useStepsToFit } from '../hooks/useStepsToFit.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { nextSpeakerOutcome } from '../lib/nextSpeakerOutcome.js';
import { NEXT_SPEAKER_SHORTCUT_KEY } from '../lib/shortcutKeys.js';
import { nameIn } from '../lib/userNames.js';
import { QUEUE_EMPTY, type Unavailable } from '../lib/unavailable.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ActionButton } from './ActionButton.js';
import { ChevronDownIcon, EllipsisHorizontalIcon } from './icons.js';
import { KeyHint } from './KeyHint.js';
import { MenuItem, MenuPanel, MenuSeparator } from './Menu.js';

/** The teal chrome of the leading button: Next Speaker, or Start or Resume Meeting while no item is current. */
const PRIMARY_BUTTON =
  'inline-flex items-center gap-2 whitespace-nowrap rounded bg-teal-700 px-4 py-1.5 text-sm font-semibold text-on-accent transition-colors ' +
  'cursor-pointer not-aria-disabled:hover:bg-teal-800 aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

/** The outlined chrome of the dock's secondary buttons, less their padding. */
const SECONDARY_CHROME =
  'inline-flex items-center gap-1 whitespace-nowrap rounded border text-sm font-medium transition-colors ' +
  'cursor-pointer aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

/** The dock's secondary buttons. */
const SECONDARY_BUTTON = `${SECONDARY_CHROME} px-3 py-1.5`;

/** Neutral colours for a secondary button. */
const SECONDARY_NEUTRAL =
  'border-stone-300 bg-white text-stone-700 not-aria-disabled:hover:bg-stone-100 ' +
  'dark:border-stone-600 dark:bg-stone-900 dark:text-stone-200 dark:not-aria-disabled:hover:bg-stone-800';

/** Amber colours for the button of the menu holding Open Queue, while the queue is closed. */
const SECONDARY_CLOSED =
  'border-amber-400 bg-amber-50 text-amber-800 hover:bg-amber-100 ' +
  'dark:border-amber-500/60 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-950/70';

/** The size of the compact dock's two buttons, fit for a fingertip. */
const COMPACT_HEIGHT = 'h-9';

/**
 * The agenda step for the current state (see `agendaStepLabel`), or Start or
 * Resume Meeting while no item is current.
 */
export interface ChairAdvance {
  label: string;
  onClick: () => void;
  /**
   * Why it can't be taken at the moment: without a connection, or, for all but
   * Start Meeting, during its cooldown (see `useAgendaStepHold`).
   */
  unavailable?: string;
}

interface ChairDockProps {
  /** Advance to the next speaker (the meeting page's `useNextSpeaker`). */
  onNextSpeaker: () => void;
  /**
   * Why that action would ignore a click, if it would: without a connection,
   * while it has nothing to do, and during its cooldown and debounce. Comes
   * from the same instance of the hook as `onNextSpeaker`, so the dock greys
   * out exactly when the action would ignore a click. The dock also works out
   * for itself when there is nothing to do, to say so in its preview.
   */
  nextSpeakerUnavailable: Unavailable;
  /** The agenda step for the current state, or null when there is none to take. */
  advance: ChairAdvance | null;
  /** Open the poll setup form, or null while a poll can't be created. */
  onCreatePoll: (() => void) | null;
  /** Open the restore panel and focus its textarea. */
  onOpenRestore: () => void;
  /** The queue as Copy Queue's clipboard text, read at copy time. */
  getQueueText: () => string;
  /** Lay the dock out as a single row, for a phone. */
  compact?: boolean;
}

export function ChairDock({
  onNextSpeaker,
  nextSpeakerUnavailable,
  advance,
  onCreatePoll,
  onOpenRestore,
  getQueueText,
  compact = false,
}: ChairDockProps) {
  const { meeting } = useMeetingState();
  const disconnected = useDisconnectedReason();
  const nextSpeakerShortcutProps = useKeyShortcutProps(NEXT_SPEAKER_SHORTCUT_KEY);
  const { shortcutsEnabled } = usePreferences();
  const labelId = useId();
  const previewId = useId();
  // Whether an agenda item is current, as the entry buttons' row has it.
  const running = meeting !== null && meetingNotRunningReason(meeting.current) === undefined;
  // The full dock has one step to take: folding its menu, which it has only
  // while an item is current. What changes the width it needs is which buttons
  // it holds and what they say, but not the preview, so the buttons don't move
  // about as the queue does.
  const queueLabel = meeting ? queueMenuLabel(meeting) : '';
  const [rowRef, steps] = useStepsToFit(
    compact || !running ? 0 : 1,
    `${advance?.label} ${onCreatePoll !== null} ${queueLabel} ${shortcutsEnabled}`,
  );

  if (!meeting) return null;

  // Start Meeting, until the meeting starts, and Resume Meeting while it is
  // paused. It is the only agenda step there is while no item is current.
  const start = running ? null : advance;
  if (!running && !start) return null;

  const outcome = nextSpeakerOutcome(meeting);
  const nothingToAdvance = outcome.kind === 'none';

  const nextSpeakerProps = {
    onClick: onNextSpeaker,
    unavailable: disconnected ?? (nothingToAdvance ? QUEUE_EMPTY : nextSpeakerUnavailable),
    ...nextSpeakerShortcutProps,
  };

  // Whom ending a turn hands the floor back to: the current item's presenters,
  // if it has any.
  const presenterIds = currentAgendaItem(meeting)?.presenterIds ?? [];

  // What the leading button will do, read out as its description. For Next
  // Speaker, with nobody queued and nobody to hand the floor back to, it says
  // so, whether the button then ends a turn or is disabled.
  let preview;
  if (start) {
    const itemToCome = nextAgendaItem(meeting);
    preview = itemToCome && (
      <PreviewOf prefix={meeting.current.paused ? 'Next up:' : 'First up:'}>
        {`${agendaItemNumbers(meeting.agenda).get(itemToCome.id)} · ${plainDisplayText(itemToCome.name)}`}
      </PreviewOf>
    );
  } else if (outcome.kind === 'call') {
    preview = <PreviewOf prefix="Up next:">{nameIn(meeting.users, outcome.entry.userId)}</PreviewOf>;
  } else if (outcome.kind === 'end-turn' && presenterIds.length > 0) {
    preview = (
      <>
        {/* U+FE0E asks for the arrow's text form; without it, macOS draws it
            in its emoji font, unlike the → beside a name. */}
        <span aria-hidden="true">{'↩\uFE0E'}</span>
        {` Back to ${presenterIds.map((key) => nameIn(meeting.users, key)).join(', ')}`}
      </>
    );
  } else {
    preview = QUEUE_EMPTY;
  }

  // The leading button is one element, whichever action it has, so that it
  // keeps the keyboard focus as Start or Resume Meeting gives way to Next Speaker.
  // Pressing it again then only says that the queue is empty, as it is when the
  // meeting starts, with the presenters given the floor.
  const leadLabel = start ? start.label : 'Next Speaker';
  const leadProps = {
    'aria-describedby': previewId,
    ...(start ? { onClick: start.onClick, unavailable: start.unavailable } : nextSpeakerProps),
  } as const;

  const createPoll: DockMenuAction | null = onCreatePoll && {
    label: 'Create Poll',
    onClick: onCreatePoll,
    unavailable: disconnected,
  };

  /** The dock's own box, around either layout. */
  const dock = (content: ReactNode) => (
    <section
      aria-label="Chair controls"
      data-focus-home=""
      className="border-t border-stone-200 bg-white dark:border-stone-700 dark:bg-stone-900"
    >
      {content}
    </section>
  );

  if (compact) {
    const menuItems: DockMenuAction[] = [];
    if (advance) menuItems.push(advance);
    if (createPoll) menuItems.push(createPoll);

    return dock(
      <div className="flex items-center gap-2 px-3 py-2">
        {/* Named by its label alone, and described by the preview inside it,
            as the full dock's button is by the preview beside it. */}
        <ActionButton
          {...leadProps}
          aria-labelledby={labelId}
          className={`${PRIMARY_BUTTON} ${COMPACT_HEIGHT} min-w-0 flex-1 justify-center`}
        >
          <span id={labelId} className="shrink-0">
            {leadLabel}
          </span>
          <span id={previewId} className="min-w-0 truncate font-normal">
            {preview}
          </span>
        </ActionButton>
        {running && (
          <DockMenu
            variant="chair"
            compact
            leadingItems={menuItems}
            getQueueText={getQueueText}
            onOpenRestore={onOpenRestore}
          />
        )}
      </div>,
    );
  }

  const folded = steps > 0;

  return dock(
    <div className="px-6 py-2.5">
      {/* Until the menu is folded, nothing here wraps or shrinks, so that a
          dock too narrow for it overflows, which useStepsToFit looks for.
          The row is always as tall as the outlined buttons, so that nothing
          shifts as they come and go. */}
      <div ref={rowRef} className={`flex min-h-8.5 items-center gap-x-3 gap-y-2 ${folded ? 'flex-wrap' : ''}`}>
        <div className={`flex flex-1 items-center gap-3 ${folded ? 'min-w-0 basis-56' : ''}`}>
          <ActionButton {...leadProps} className={`shrink-0 ${PRIMARY_BUTTON}`}>
            {leadLabel}
            {!start && <KeyHint shortcut={NEXT_SPEAKER_SHORTCUT_KEY} />}
          </ActionButton>
          {/* Asks for the same width whatever it says, room for most names,
              and truncates beyond the room it is given. */}
          <span
            id={previewId}
            className={`w-0 flex-1 truncate text-sm text-stone-600 dark:text-stone-300 ${folded ? '' : 'min-w-32'}`}
          >
            {preview}
          </span>
        </div>
        {running && (
          <div className={`ml-auto flex items-center gap-2 ${folded ? 'flex-wrap' : 'shrink-0'}`}>
            {advance && (
              <ActionButton
                onClick={advance.onClick}
                unavailable={advance.unavailable}
                className={`${SECONDARY_BUTTON} ${SECONDARY_NEUTRAL}`}
              >
                {advance.label}
              </ActionButton>
            )}
            {createPoll && !folded && (
              <ActionButton
                onClick={createPoll.onClick}
                unavailable={createPoll.unavailable}
                className={`${SECONDARY_BUTTON} ${SECONDARY_NEUTRAL}`}
              >
                {createPoll.label}
              </ActionButton>
            )}
            <DockMenu
              variant={folded ? 'chair' : 'queue'}
              leadingItems={folded && createPoll ? [createPoll] : []}
              getQueueText={getQueueText}
              onOpenRestore={onOpenRestore}
            />
          </div>
        )}
      </div>
    </div>,
  );
}

/**
 * The preview of who or what comes next: an arrow before its name, which
 * screen readers read as `prefix`.
 */
function PreviewOf({ prefix, children }: { prefix: string; children: string }) {
  return (
    <>
      <span aria-hidden="true">→</span>
      <span className="sr-only">{prefix}</span>
      {/* The space is in the same text node as the name, where computing the
          button's description keeps it. */}
      {` ${children}`}
    </>
  );
}

/** The Queue menu's button label, which says whether the queue is open. */
function queueMenuLabel(meeting: MeetingState): string {
  return meeting.queue.closed ? 'Queue: closed' : 'Queue: open';
}

/** An action the ⋯ menu holds, ahead of the queue's own. */
interface DockMenuAction {
  label: string;
  onClick: () => void;
  /** Why the action can't be taken right now; it can while this is undefined. */
  unavailable?: string;
}

interface DockMenuProps {
  /**
   * `queue`: the full dock's Queue menu, whose button says whether the queue
   * is open. `chair`: the ⋯ menu, Chair actions, which holds `leadingItems`
   * too, and whose button says "Closed" while the queue is.
   */
  variant: 'queue' | 'chair';
  /** Size the ⋯ button for the compact dock rather than the full one. */
  compact?: boolean;
  /** Actions listed before the queue's, set apart from them. */
  leadingItems?: DockMenuAction[];
  getQueueText: () => string;
  onOpenRestore: () => void;
}

/**
 * The dock's menu, holding Close / Open Queue, Copy Queue, and Restore Queue,
 * after any `leadingItems`. All of them act on the current item's queue, so
 * the menu is rendered only while an item is current. Placed by
 * `useMenuButton` like the other menus, lined up with its button's right edge;
 * from the bottom of the screen that puts it above the button. Items that
 * can't be used right now stay listed, greyed out.
 */
function DockMenu({ variant, compact = false, leadingItems = [], getQueueText, onOpenRestore }: DockMenuProps) {
  const { meeting } = useMeetingState();
  const socket = useSocket();
  const disconnected = useDisconnectedReason();
  const { open, close, buttonRef, buttonProps, menuProps } = useMenuButton('end');
  // Owned here rather than by the Copy Queue item, which unmounts with the
  // menu the moment it is chosen; the confirmation shows above the button.
  const { copy, confirmation } = useCopyConfirmation();

  if (!meeting) return null;

  const closed = meeting.queue.closed;
  const empty = meeting.queue.orderedIds.length === 0;
  const colours = closed ? SECONDARY_CLOSED : SECONDARY_NEUTRAL;
  const menuName = variant === 'chair' ? 'Chair actions' : 'Queue';

  return (
    <>
      {variant === 'chair' ? (
        <button
          {...buttonProps}
          // The state is in the name as well as in the colour and the word.
          aria-label={closed ? 'Chair actions, queue closed' : 'Chair actions'}
          className={`${SECONDARY_CHROME} ${compact ? COMPACT_HEIGHT : 'h-8.5'} shrink-0 justify-center ${
            closed ? 'px-2' : compact ? 'w-9' : 'w-8.5'
          } ${colours}`}
        >
          {closed && 'Closed'}
          <EllipsisHorizontalIcon className="h-5 w-5" />
        </button>
      ) : (
        <button {...buttonProps} className={`${SECONDARY_BUTTON} ${colours}`}>
          {queueMenuLabel(meeting)}
          {/* Points up: the menu opens above the dock. */}
          <ChevronDownIcon className="h-4 w-4 rotate-180" />
        </button>
      )}
      {open && (
        // Rendered in place, right after its button, so Tab flows into the
        // items and the panel's interaction lock still covers them.
        <MenuPanel menuProps={menuProps} label={menuName} className="min-w-44">
          {leadingItems.map((item) => (
            <MenuItem
              key={item.label}
              unavailable={item.unavailable}
              onClick={() => {
                close();
                item.onClick();
              }}
            >
              {item.label}
            </MenuItem>
          ))}
          {leadingItems.length > 0 && <MenuSeparator />}
          <MenuItem
            unavailable={disconnected}
            onClick={() => {
              close();
              socket?.emit('queue:setClosed', { closed: !closed });
            }}
          >
            {closed ? 'Open Queue' : 'Close Queue'}
          </MenuItem>
          <MenuItem
            unavailable={empty ? QUEUE_EMPTY : undefined}
            onClick={() => {
              copy(getQueueText(), buttonRef.current);
              close();
            }}
          >
            Copy Queue
          </MenuItem>
          <MenuItem
            unavailable={disconnected}
            onClick={() => {
              // The restore panel takes focus itself, so don't hand it back
              // to the menu button.
              close({ returnFocus: false });
              onOpenRestore();
            }}
          >
            Restore Queue
          </MenuItem>
        </MenuPanel>
      )}
      {confirmation}
    </>
  );
}
