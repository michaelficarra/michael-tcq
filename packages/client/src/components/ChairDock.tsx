/**
 * The chair dock — every chair action on the Queue tab, gathered into one bar
 * that stays at the bottom of the screen however long the queue grows, and
 * ordered by how often a chair reaches for each:
 *
 * - **Next Speaker**, the action a chair takes dozens of times an hour, is the
 *   only saturated control, and shows its shortcut key (see KeyHint). Beside
 *   it is a preview of whom it will call, so the chair doesn't have to read
 *   the head of the queue first.
 * - The agenda step (Start Meeting / Next Agenda Item / Conclude meeting) and
 *   Create Poll sit apart from it on the far side.
 * - Close / Open, Copy, and Restore Queue, used a few times a meeting, are
 *   folded into a **Queue** menu whose button says whether the queue is open.
 *
 * QueuePanel renders the dock as the last row of its tabpanel, below the
 * panel's scrolling content. It must stay inside that tabpanel (and its menu
 * must stay rendered in place rather than portalled): the panel's interaction
 * lock — the capture-phase handlers and `[data-interaction-locked]` styling
 * that hold every control on the tab while the Poll Requests section shifts
 * the layout — reaches the dock's controls only as descendants of the panel.
 *
 * The dock publishes its height as `--tcq-dock-height` on the root element for
 * as long as it is mounted, which the toasts and the connection indicator,
 * fixed to the bottom of the viewport, read to sit above it rather than on it.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { meetingNotRunningReason } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useCopyConfirmation } from '../hooks/useCopyConfirmation.js';
import { useKeyShortcutProps } from '../hooks/useKeyShortcutProps.js';
import { useMenuPlacement } from '../hooks/useMenuPlacement.js';
import { usePopover } from '../hooks/usePopover.js';
import { NEXT_SPEAKER_SHORTCUT_KEY } from '../lib/shortcutKeys.js';
import { ChevronDownIcon } from './icons.js';
import { KeyHint } from './KeyHint.js';

/** The teal primary-button chrome, shared by Next Speaker and Start Meeting. */
const PRIMARY_BUTTON =
  'inline-flex items-center gap-2 rounded bg-teal-700 px-4 py-1.5 text-sm font-semibold text-white transition-colors ' +
  'enabled:cursor-pointer enabled:hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50 ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-stone-900';

/** The outlined chrome of the dock's secondary buttons. */
const SECONDARY_BUTTON =
  'inline-flex items-center gap-1 rounded border px-3 py-1.5 text-sm font-medium transition-colors cursor-pointer ' +
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-stone-900';

/** Neutral colours for a secondary button. */
const SECONDARY_NEUTRAL =
  'border-stone-300 bg-white text-stone-700 hover:bg-stone-100 ' +
  'dark:border-stone-600 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800';

interface ChairDockProps {
  /** Advance to the next speaker (QueuePanel's `useAdvanceAction('queue:next')`). */
  onNextSpeaker: () => void;
  /**
   * True during that action's debounce and cooldown. Comes from QueuePanel's
   * single instance of the hook so the dock greys out exactly when the action
   * would ignore a click.
   */
  nextSpeakerDisabled: boolean;
  /**
   * The agenda step for the current state — Start Meeting, Next Agenda Item,
   * or Conclude meeting — or null when there is none to take. `primary` marks
   * it as the main thing to do (before the meeting starts, when there is
   * nobody to call).
   */
  advance: { label: string; primary: boolean; onClick: () => void } | null;
  /** Open the poll setup form, or null while a poll can't be created. */
  onCreatePoll: (() => void) | null;
  /** Open the restore panel and focus its textarea. */
  onOpenRestore: () => void;
  /** The queue as Copy Queue's clipboard text, read at copy time. */
  getQueueText: () => string;
}

export function ChairDock({
  onNextSpeaker,
  nextSpeakerDisabled,
  advance,
  onCreatePoll,
  onOpenRestore,
  getQueueText,
}: ChairDockProps) {
  const { meeting } = useMeetingState();
  const nextSpeakerShortcutProps = useKeyShortcutProps(NEXT_SPEAKER_SHORTCUT_KEY);
  const previewId = useId();
  const dockRef = useRef<HTMLElement>(null);

  // Publish the dock's height for the bottom-anchored UI described above. It
  // is measured rather than fixed because the dock wraps onto a second row on
  // narrow screens, and measures 0 while presentation mode hides it.
  // ResizeObserver is absent in jsdom, so guard it.
  useEffect(() => {
    const el = dockRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty('--tcq-dock-height', `${el.offsetHeight}px`));
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--tcq-dock-height');
    };
  }, []);

  if (!meeting) return null;

  const headId = meeting.queue.orderedIds[0];
  const head = headId ? meeting.queue.entries[headId] : undefined;
  const speaker = meeting.current.speaker;
  const nothingToAdvance = !head && !speaker;

  // What Next Speaker will do, read out as the button's description.
  let preview;
  if (head) {
    // The space before the name is in the same text node as the name, where
    // computing the description keeps it.
    preview = (
      <>
        <span aria-hidden="true">→</span>
        <span className="sr-only">Up next:</span>
        {` ${meeting.users[head.userId]?.name ?? head.userId}`}
      </>
    );
  } else if (speaker) {
    preview = 'Ends the current turn';
  } else {
    preview = 'The queue is empty';
  }

  return (
    <section
      ref={dockRef}
      aria-label="Chair controls"
      className="presentation-hidden shrink-0 border-t border-stone-200 bg-white
                 shadow-[0_-4px_6px_-2px_rgb(0_0_0/0.06)] dark:border-stone-700 dark:bg-stone-900"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-6 py-2.5">
        <div className="flex min-w-0 flex-1 basis-56 items-center gap-3">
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
          <span id={previewId} className="min-w-0 truncate text-sm text-stone-600 dark:text-stone-300">
            {preview}
          </span>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {advance && (
            <button
              type="button"
              onClick={advance.onClick}
              className={advance.primary ? PRIMARY_BUTTON : `${SECONDARY_BUTTON} ${SECONDARY_NEUTRAL}`}
            >
              {advance.label}
            </button>
          )}
          {onCreatePoll && (
            <button type="button" onClick={onCreatePoll} className={`${SECONDARY_BUTTON} ${SECONDARY_NEUTRAL}`}>
              Create Poll
            </button>
          )}
          <QueueMenu getQueueText={getQueueText} onOpenRestore={onOpenRestore} />
        </div>
      </div>
    </section>
  );
}

interface QueueMenuProps {
  getQueueText: () => string;
  onOpenRestore: () => void;
}

/**
 * The dock's Queue menu: Close / Open Queue, Copy Queue, and Restore Queue.
 * Placed by `useMenuPlacement` like the other menus, lined up with its
 * button's right edge; from the bottom of the screen that puts it above the
 * button. Items that can't be used right now stay listed, disabled, with the
 * reason as their tooltip.
 */
function QueueMenu({ getQueueText, onOpenRestore }: QueueMenuProps) {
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

  const label = notRunningReason ? 'Queue' : closed ? 'Queue: closed' : 'Queue: open';

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggleMenu}
        {...triggerProps}
        aria-haspopup="menu"
        aria-expanded={open}
        className={`${SECONDARY_BUTTON} ${
          closed && !notRunningReason
            ? 'border-amber-400 bg-amber-50 text-amber-800 hover:bg-amber-100 ' +
              'dark:border-amber-500/60 dark:bg-amber-950/40 dark:text-amber-200 dark:hover:bg-amber-950/70'
            : SECONDARY_NEUTRAL
        }`}
      >
        {label}
        {/* Points up: the menu opens above the dock. */}
        <ChevronDownIcon className="h-4 w-4 rotate-180" />
      </button>
      {open && (
        // Native popover: top layer plus platform light dismiss and Esc.
        // Rendered in place, right after its button, so Tab flows into the
        // items and the panel's interaction lock still covers them.
        <div
          ref={popoverRef}
          popover="auto"
          role="menu"
          aria-label="Queue"
          className="tcq-popover fixed min-w-44 rounded border border-stone-200 bg-white py-1 shadow-lg
                     dark:border-stone-700 dark:bg-stone-800"
        >
          <QueueMenuItem
            disabledReason={notRunningReason}
            onClick={() => {
              closeMenu();
              socket?.emit('queue:setClosed', { closed: !closed });
            }}
          >
            {closed ? 'Open Queue' : 'Close Queue'}
          </QueueMenuItem>
          <QueueMenuItem
            disabledReason={empty ? 'The queue is empty' : undefined}
            onClick={() => {
              copy(getQueueText(), buttonRef.current);
              closeMenu();
            }}
          >
            Copy Queue
          </QueueMenuItem>
          <QueueMenuItem
            disabledReason={notRunningReason}
            onClick={() => {
              // The restore panel takes focus itself, so don't hand it back
              // to the menu button.
              setOpen(false);
              onOpenRestore();
            }}
          >
            Restore Queue
          </QueueMenuItem>
        </div>
      )}
      {confirmation}
    </>
  );
}

interface QueueMenuItemProps {
  /** Why the item can't be used right now; it is enabled when undefined. */
  disabledReason: string | undefined;
  onClick: () => void;
  children: string;
}

function QueueMenuItem({ disabledReason, onClick, children }: QueueMenuItemProps) {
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
            'focus:outline-none focus-visible:bg-stone-100 dark:focus-visible:bg-stone-700'
      }`}
    >
      {children}
    </button>
  );
}
