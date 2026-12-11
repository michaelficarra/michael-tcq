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
 * - The agenda step (Start Meeting / Next Agenda Item / Conclude meeting) and
 *   Create Poll sit apart from it on the far side.
 * - Close / Open, Copy, and Restore Queue, used a few times a meeting, are
 *   folded into a **Queue** menu whose button says whether the queue is open.
 *
 * In a window too narrow for all of that on one line, Create Poll and the
 * Queue menu's items fold into one ⋯ menu (**Chair actions**), which leaves
 * Next Speaker and the agenda step, a chair's most frequent actions, as
 * buttons of their own.
 *
 * On a phone the dock is `compact`, a single row: the main action fills it,
 * with whom it will call shown inside it, and the ⋯ menu holds the rest —
 * the agenda step, Create Poll, and the Queue menu's items. The main action
 * is Next Speaker, except before the meeting starts, when it is Start Meeting
 * and Next Speaker moves into the menu. While the queue is closed, the ⋯
 * button, on any screen, says "Closed".
 *
 * The dock is the last row of the meeting's footer (`MeetingFooter`), below
 * whichever tab is open, and the footer carries out its actions. Its menu
 * must stay rendered in place rather than portalled: the Queue tab's
 * interaction lock, which holds the footer too while that tab is open,
 * reaches the dock's controls only as descendants of the footer (see
 * `useInteractionLock`).
 */

import { useId, useRef, useState, type ReactNode } from 'react';
import { isAgendaItem, meetingNotRunningReason, type AgendaItem, type MeetingState } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { usePreferences } from '../contexts/PreferencesContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useCopyConfirmation } from '../hooks/useCopyConfirmation.js';
import { useKeyShortcutProps } from '../hooks/useKeyShortcutProps.js';
import { useMenuPlacement } from '../hooks/useMenuPlacement.js';
import { usePopover } from '../hooks/usePopover.js';
import { useStepsToFit } from '../hooks/useStepsToFit.js';
import { nextSpeakerOutcome } from '../lib/nextSpeakerOutcome.js';
import { NEXT_SPEAKER_SHORTCUT_KEY } from '../lib/shortcutKeys.js';
import { ChevronDownIcon, EllipsisHorizontalIcon } from './icons.js';
import { KeyHint } from './KeyHint.js';

/** The teal primary-button chrome, shared by Next Speaker and Start Meeting. */
const PRIMARY_BUTTON =
  'inline-flex items-center gap-2 whitespace-nowrap rounded bg-teal-700 px-4 py-1.5 text-sm font-semibold text-white transition-colors ' +
  'enabled:cursor-pointer enabled:hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50';

/** The outlined chrome of the dock's secondary buttons, less their padding. */
const SECONDARY_CHROME =
  'inline-flex items-center gap-1 whitespace-nowrap rounded border text-sm font-medium transition-colors ' +
  'enabled:cursor-pointer disabled:cursor-not-allowed disabled:opacity-50';

/** The dock's secondary buttons. */
const SECONDARY_BUTTON = `${SECONDARY_CHROME} px-3 py-1.5`;

/** Neutral colours for a secondary button. */
const SECONDARY_NEUTRAL =
  'border-stone-300 bg-white text-stone-700 hover:bg-stone-100 ' +
  'dark:border-stone-600 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800';

/** Amber colours for the button of the menu holding Open Queue, while the queue is closed. */
const SECONDARY_CLOSED =
  'border-amber-400 bg-amber-50 text-amber-800 hover:bg-amber-100 ' +
  'dark:border-amber-500/60 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-950/70';

/** The size of the compact dock's two buttons, fit for a fingertip. */
const COMPACT_HEIGHT = 'h-9';

/** Why a step in the ⋯ menu is held during its cooldown (see `useAdvanceAction`). */
const QUEUE_JUST_CHANGED = 'The queue just changed';

interface ChairDockProps {
  /** Advance to the next speaker (the meeting page's `useNextSpeaker`). */
  onNextSpeaker: () => void;
  /**
   * True while that action would ignore a click: during its debounce and
   * cooldown, and while it has nothing to do. Comes from the same instance of
   * the hook as `onNextSpeaker`, so the dock greys out exactly when the action
   * would ignore a click. The dock also works out for itself when there is
   * nothing to do, to say so in its preview.
   */
  nextSpeakerDisabled: boolean;
  /**
   * The agenda step for the current state — Start Meeting, Next Agenda Item,
   * or Conclude meeting — or null when there is none to take. `primary` marks
   * it as the main thing to do (before the meeting starts, when there is
   * nobody to call). `disabled` holds Next Agenda Item or Conclude meeting
   * during its cooldown.
   */
  advance: { label: string; primary: boolean; onClick: () => void; disabled?: boolean } | null;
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
  nextSpeakerDisabled,
  advance,
  onCreatePoll,
  onOpenRestore,
  getQueueText,
  compact = false,
}: ChairDockProps) {
  const { meeting } = useMeetingState();
  const nextSpeakerShortcutProps = useKeyShortcutProps(NEXT_SPEAKER_SHORTCUT_KEY);
  const { shortcutsEnabled } = usePreferences();
  const labelId = useId();
  const previewId = useId();
  // The full dock has one step to take: folding its menu. What changes the
  // width it needs is which buttons it holds and what they say, but not the
  // preview, so the buttons don't move about as the queue does.
  const queueLabel = meeting ? queueMenuLabel(meeting) : '';
  const [rowRef, steps] = useStepsToFit(
    compact ? 0 : 1,
    `${advance?.label} ${onCreatePoll !== null} ${queueLabel} ${shortcutsEnabled}`,
  );

  if (!meeting) return null;

  const outcome = nextSpeakerOutcome(meeting);
  const nothingToAdvance = outcome.kind === 'none';
  const nameOf = (key: keyof MeetingState['users']) => meeting.users[key]?.name ?? key;

  // Whom ending a turn hands the floor back to: the current item's
  // presenters. There are none when the item has none, or when no item is
  // current, as when a Point of Order is called before the meeting starts.
  const currentItem = meeting.agenda.find(
    (entry): entry is AgendaItem => isAgendaItem(entry) && entry.id === meeting.current.agendaItemId,
  );
  const presenterIds = currentItem?.presenterIds ?? [];

  // What Next Speaker will do, read out as the button's description. With
  // nobody queued and nobody to hand the floor back to, it says so, whether
  // the button then ends a turn or is disabled.
  let preview;
  if (outcome.kind === 'call') {
    // The space before the name is in the same text node as the name, where
    // computing the description keeps it.
    preview = (
      <>
        <span aria-hidden="true">→</span>
        <span className="sr-only">Up next:</span>
        {` ${nameOf(outcome.entry.userId)}`}
      </>
    );
  } else if (outcome.kind === 'end-turn' && presenterIds.length > 0) {
    preview = (
      <>
        {/* U+FE0E asks for the arrow's text form; without it, macOS draws it
            in its emoji font, unlike the → beside a name. */}
        <span aria-hidden="true">{'↩\uFE0E'}</span>
        {` Back to ${presenterIds.map(nameOf).join(', ')}`}
      </>
    );
  } else {
    preview = 'The queue is empty';
  }

  /** The dock's own box, around either layout. */
  const dock = (content: ReactNode) => (
    <section
      aria-label="Chair controls"
      className="border-t border-stone-200 bg-white dark:border-stone-700 dark:bg-stone-900"
    >
      {content}
    </section>
  );

  if (compact) {
    // Before the meeting starts, Start Meeting is the one thing to do.
    const startFirst = advance?.primary === true;
    const menuItems: DockMenuAction[] = [];
    if (startFirst) {
      menuItems.push({
        label: 'Next Speaker',
        onClick: onNextSpeaker,
        disabledReason: nothingToAdvance ? 'The queue is empty' : nextSpeakerDisabled ? QUEUE_JUST_CHANGED : undefined,
      });
    } else if (advance) {
      menuItems.push({
        label: advance.label,
        onClick: advance.onClick,
        disabledReason: advance.disabled ? QUEUE_JUST_CHANGED : undefined,
      });
    }
    if (onCreatePoll) menuItems.push({ label: 'Create Poll', onClick: onCreatePoll });

    return dock(
      <div className="flex items-center gap-2 px-3 py-2">
        {startFirst ? (
          <button
            type="button"
            onClick={advance.onClick}
            className={`${PRIMARY_BUTTON} ${COMPACT_HEIGHT} min-w-0 flex-1 justify-center`}
          >
            {advance.label}
          </button>
        ) : (
          // Named by its label alone, and described by the preview inside it,
          // as the full dock's button is by the preview beside it.
          <button
            type="button"
            onClick={onNextSpeaker}
            disabled={nextSpeakerDisabled || nothingToAdvance}
            aria-labelledby={labelId}
            aria-describedby={previewId}
            {...nextSpeakerShortcutProps}
            className={`${PRIMARY_BUTTON} ${COMPACT_HEIGHT} min-w-0 flex-1 justify-center`}
          >
            <span id={labelId} className="shrink-0">
              Next Speaker
            </span>
            <span id={previewId} className="min-w-0 truncate font-normal">
              {preview}
            </span>
          </button>
        )}
        <DockMenu
          variant="chair"
          compact
          leadingItems={menuItems}
          getQueueText={getQueueText}
          onOpenRestore={onOpenRestore}
        />
      </div>,
    );
  }

  const folded = steps > 0;

  return dock(
    <div className="px-6 py-2.5">
      {/* Until the menu is folded, nothing here wraps or shrinks, so that a
          dock too narrow for it overflows, which useStepsToFit looks for. */}
      <div ref={rowRef} className={`flex items-center gap-x-3 gap-y-2 ${folded ? 'flex-wrap' : ''}`}>
        <div className={`flex flex-1 items-center gap-3 ${folded ? 'min-w-0 basis-56' : ''}`}>
          <button
            type="button"
            onClick={onNextSpeaker}
            // The preview beside it says why when there is nothing to advance.
            disabled={nextSpeakerDisabled || nothingToAdvance}
            aria-describedby={previewId}
            {...nextSpeakerShortcutProps}
            className={`shrink-0 ${PRIMARY_BUTTON}`}
          >
            Next Speaker
            <KeyHint shortcut={NEXT_SPEAKER_SHORTCUT_KEY} />
          </button>
          {/* Asks for the same width whatever it says, room for most names,
              and truncates beyond the room it is given. */}
          <span
            id={previewId}
            className={`w-0 flex-1 truncate text-sm text-stone-600 dark:text-stone-300 ${folded ? '' : 'min-w-32'}`}
          >
            {preview}
          </span>
        </div>
        <div className={`ml-auto flex items-center gap-2 ${folded ? 'flex-wrap' : 'shrink-0'}`}>
          {advance && (
            <button
              type="button"
              onClick={advance.onClick}
              disabled={advance.disabled}
              className={advance.primary ? PRIMARY_BUTTON : `${SECONDARY_BUTTON} ${SECONDARY_NEUTRAL}`}
            >
              {advance.label}
            </button>
          )}
          {onCreatePoll && !folded && (
            <button type="button" onClick={onCreatePoll} className={`${SECONDARY_BUTTON} ${SECONDARY_NEUTRAL}`}>
              Create Poll
            </button>
          )}
          <DockMenu
            variant={folded ? 'chair' : 'queue'}
            leadingItems={folded && onCreatePoll ? [{ label: 'Create Poll', onClick: onCreatePoll }] : []}
            getQueueText={getQueueText}
            onOpenRestore={onOpenRestore}
          />
        </div>
      </div>
    </div>,
  );
}

/**
 * The Queue menu's button label: whether the queue is open, while that means
 * something. It doesn't while the meeting isn't running, when the queue is
 * closed by default and nothing can be added to it anyway.
 */
function queueMenuLabel(meeting: MeetingState): string {
  if (meetingNotRunningReason(meeting.current)) return 'Queue';
  return meeting.queue.closed ? 'Queue: closed' : 'Queue: open';
}

/** An action the ⋯ menu holds, ahead of the queue's own. */
interface DockMenuAction {
  label: string;
  onClick: () => void;
  /** Why the action can't be taken right now; it is enabled when undefined. */
  disabledReason?: string;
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
 * after any `leadingItems`. Placed by `useMenuPlacement` like the other
 * menus, lined up with its button's right edge; from the bottom of the screen
 * that puts it above the button. Items that can't be used right now stay
 * listed, disabled, with the reason as their tooltip.
 */
function DockMenu({ variant, compact = false, leadingItems = [], getQueueText, onOpenRestore }: DockMenuProps) {
  const { meeting } = useMeetingState();
  const socket = useSocket();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const { popoverRef, popoverElementRef, triggerProps, consumeTriggerClick } = usePopover(open, () => setOpen(false));
  useMenuPlacement(open, popoverElementRef, buttonRef, 'end');
  // Owned here rather than by the Copy Queue item, which unmounts with the
  // menu the moment it is chosen; the confirmation shows above the button.
  const { copy, confirmation } = useCopyConfirmation();

  if (!meeting) return null;

  // Opening and closing the queue only mean something while an agenda item is
  // current, and so does restoring one: a restored queue belongs to the item
  // it was captured from.
  const notRunningReason = meetingNotRunningReason(meeting.current);
  const closed = meeting.queue.closed;
  const empty = meeting.queue.orderedIds.length === 0;

  function toggleMenu() {
    // If this click is the tail of the gesture that just light-dismissed the
    // open menu, leave it closed rather than reopen it.
    if (consumeTriggerClick()) {
      setOpen(false);
      return;
    }
    setOpen(!open);
  }

  /** Close the menu, returning focus to its button, which the item would otherwise take with it. */
  function closeMenu() {
    buttonRef.current?.focus();
    setOpen(false);
  }

  // Whether the queue's being closed is worth saying (see queueMenuLabel).
  const showClosed = closed && !notRunningReason;
  const colours = showClosed ? SECONDARY_CLOSED : SECONDARY_NEUTRAL;
  const menuName = variant === 'chair' ? 'Chair actions' : 'Queue';

  return (
    <>
      {variant === 'chair' ? (
        <button
          ref={buttonRef}
          type="button"
          onClick={toggleMenu}
          {...triggerProps}
          aria-haspopup="menu"
          aria-expanded={open}
          // The state is in the name as well as in the colour and the word.
          aria-label={showClosed ? 'Chair actions, queue closed' : 'Chair actions'}
          className={`${SECONDARY_CHROME} ${compact ? COMPACT_HEIGHT : 'h-8.5'} shrink-0 justify-center ${
            showClosed ? 'px-2' : compact ? 'w-9' : 'w-8.5'
          } ${colours}`}
        >
          {showClosed && 'Closed'}
          <EllipsisHorizontalIcon className="h-5 w-5" />
        </button>
      ) : (
        <button
          ref={buttonRef}
          type="button"
          onClick={toggleMenu}
          {...triggerProps}
          aria-haspopup="menu"
          aria-expanded={open}
          className={`${SECONDARY_BUTTON} ${colours}`}
        >
          {queueMenuLabel(meeting)}
          {/* Points up: the menu opens above the dock. */}
          <ChevronDownIcon className="h-4 w-4 rotate-180" />
        </button>
      )}
      {open && (
        // Native popover: top layer plus platform light dismiss and Esc.
        // Rendered in place, right after its button, so Tab flows into the
        // items and the panel's interaction lock still covers them.
        <div
          ref={popoverRef}
          popover="auto"
          role="menu"
          aria-label={menuName}
          className="tcq-popover fixed min-w-44 rounded border border-stone-200 bg-white py-1 shadow-lg
                     dark:border-stone-700 dark:bg-stone-800"
        >
          {leadingItems.map((item) => (
            <DockMenuItem
              key={item.label}
              disabledReason={item.disabledReason}
              onClick={() => {
                closeMenu();
                item.onClick();
              }}
            >
              {item.label}
            </DockMenuItem>
          ))}
          {leadingItems.length > 0 && (
            <div role="separator" className="my-1 border-t border-stone-200 dark:border-stone-700" />
          )}
          <DockMenuItem
            disabledReason={notRunningReason}
            onClick={() => {
              closeMenu();
              socket?.emit('queue:setClosed', { closed: !closed });
            }}
          >
            {closed ? 'Open Queue' : 'Close Queue'}
          </DockMenuItem>
          <DockMenuItem
            disabledReason={empty ? 'The queue is empty' : undefined}
            onClick={() => {
              copy(getQueueText(), buttonRef.current);
              closeMenu();
            }}
          >
            Copy Queue
          </DockMenuItem>
          <DockMenuItem
            disabledReason={notRunningReason}
            onClick={() => {
              // The restore panel takes focus itself, so don't hand it back
              // to the menu button.
              setOpen(false);
              onOpenRestore();
            }}
          >
            Restore Queue
          </DockMenuItem>
        </div>
      )}
      {confirmation}
    </>
  );
}

interface DockMenuItemProps {
  /** Why the item can't be used right now; it is enabled when undefined. */
  disabledReason: string | undefined;
  onClick: () => void;
  children: string;
}

function DockMenuItem({ disabledReason, onClick, children }: DockMenuItemProps) {
  const disabled = disabledReason !== undefined;
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      aria-disabled={disabled}
      title={disabledReason}
      onClick={onClick}
      className={`block w-full px-3 py-1.5 text-left text-sm text-stone-700 transition-colors dark:text-stone-200 ${
        disabled
          ? 'cursor-not-allowed opacity-50'
          : 'cursor-pointer hover:bg-stone-100 dark:hover:bg-stone-700 ' +
            'focus-visible:bg-stone-100 dark:focus-visible:bg-stone-700'
      }`}
    >
      {children}
    </button>
  );
}
