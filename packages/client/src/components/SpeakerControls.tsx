/**
 * Speaker entry controls — the row of buttons for entering the speaker queue.
 *
 * Clicking a button calls onAddEntry with the type. The parent handles
 * emitting the socket event (in the "pending initial-edit" state) and
 * triggering auto-edit. The default topic that participants see if the
 * author cancels comes from the server via `QUEUE_ENTRY_DEFAULT_TOPICS`.
 *
 * The row ranks the entry types by how often they are used rather than
 * giving them equal weight. New Topic, Reply, and Clarifying Question are
 * quiet neutral buttons, each with a small icon in its type's colour (see
 * `entryTypes.tsx`), followed by the saved-topics menu. Point of Order —
 * rare, and it jumps the queue — is smaller and set apart at the end. Every
 * button keeps its place in every meeting state, disabled with the reason
 * as its tooltip when its type can't be added, so the row never shifts
 * under the pointer; Reply's tooltip otherwise names the topic it replies
 * to. While shortcuts are enabled, each button shows its key (`KeyHint`).
 *
 * On a phone, QueuePanel docks the row at the foot of the Queue tab instead
 * (`docked`), always in reach above the chair dock and the tab bar. There it
 * must fit one row of a 360px screen: the entry types keep their tiles but
 * shorten their labels to the word that sets them apart, inside the full
 * label that names the button, and Saved and Point of Order become icons
 * named by their tooltips. Key hints are left out, to make room; the keys
 * still work, and `aria-keyshortcuts` still announces them.
 *
 * The saved-topics button opens the user's saved topics (see
 * useSavedTopics). Clicking a saved topic immediately adds a finished entry
 * to the queue at the saved topic's configured priority, skipping the
 * pending/initial-edit state. Entries whose priority isn't currently addable
 * (e.g. a Reply with no active topic) are disabled in the dropdown.
 */

import { useRef, useState } from 'react';
import type { QueueEntryType, MeetingState } from '@tcq/shared';
import { QUEUE_ENTRY_EMOJI, QUEUE_ENTRY_LABELS, meetingNotRunningReason, splitEomMarker } from '@tcq/shared';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { EomPill } from './EomPill.js';
import { ENTRY_TYPE_STYLES } from './entryTypes.js';
import { ChevronDownIcon, StarIcon } from './icons.js';
import { KeyHint } from './KeyHint.js';
import { usePreferences } from '../contexts/PreferencesContext.js';
import { useKeyShortcutProps } from '../hooks/useKeyShortcutProps.js';
import { useMenuPlacement } from '../hooks/useMenuPlacement.js';
import { usePopover } from '../hooks/usePopover.js';
import { useSavedTopics, type SavedTopic } from '../hooks/useSavedTopics.js';
import { QUEUE_ENTRY_SHORTCUT_KEYS } from '../lib/shortcutKeys.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';

/** Whether an entry type can be added right now, and if not, why. */
interface TypeBlock {
  disabled: boolean;
  reason?: string;
}

/**
 * Whether an entry of `type` can currently be added, and if not, a short
 * reason for the tooltip. Mirrors the gates in `addQueueEntry` /
 * `addSavedTopic`: Point of Order is always permitted; nothing else is
 * addable while no agenda item is current; a closed queue blocks the rest
 * for non-chairs; a Reply needs an active topic.
 */
function entryTypeBlock(type: QueueEntryType, meeting: MeetingState, isChair: boolean): TypeBlock {
  if (type === 'point-of-order') return { disabled: false };
  const notRunning = meetingNotRunningReason(meeting.current);
  if (notRunning) return { disabled: true, reason: notRunning };
  if (meeting.queue.closed && !isChair) return { disabled: true, reason: 'The queue is closed' };
  if (type === 'reply' && !meeting.current.topic) return { disabled: true, reason: 'No active topic to reply to' };
  return { disabled: false };
}

/** The chrome of the neutral buttons in the row: the common entry types and Saved. */
const NEUTRAL_CHROME = `rounded-md border border-stone-300 dark:border-stone-600
  bg-white dark:bg-stone-800 text-sm font-medium text-stone-700 dark:text-stone-200
  transition-colors enabled:hover:bg-stone-50 dark:enabled:hover:bg-stone-700
  disabled:opacity-50 enabled:cursor-pointer disabled:cursor-not-allowed`;

/** A neutral button in the row: an icon in its tile, then a label. */
const NEUTRAL_BUTTON_CLASSES = `inline-flex items-center gap-1.5 py-1 pl-1 pr-2 ${NEUTRAL_CHROME}`;

/**
 * A neutral button in the docked row. Each starts as wide as its content and
 * gives up width as the row runs short, its label truncating.
 */
const DOCKED_BUTTON_CLASSES = `flex h-9 min-w-0 flex-auto items-center gap-1 pl-1 pr-1.5 ${NEUTRAL_CHROME}`;

/** The square of an icon-only button in the docked row. */
const DOCKED_SQUARE_CLASSES = 'flex h-9 w-9 shrink-0 items-center justify-center';

/** The tile an icon sits in at the start of a neutral button. */
const ICON_TILE_CLASSES = 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded';

/** The smaller tile of the docked row. */
const DOCKED_ICON_TILE_CLASSES = 'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded';

/**
 * The docked row's labels: each the word of its type's full label that sets
 * it apart. The full label names the button, so the name contains the label.
 */
const DOCKED_LABELS: Record<Exclude<QueueEntryType, 'point-of-order'>, string> = {
  topic: 'Topic',
  reply: 'Reply',
  question: 'Question',
};

interface SpeakerControlsProps {
  /** Called to add an entry to the queue (in the pending initial-edit state). */
  onAddEntry: (type: QueueEntryType) => void;
  /** Called when the user selects one of their saved topics. The parent emits
   *  a finished add at the saved topic's configured priority (no pending state,
   *  no auto-edit). */
  onSavedTopic: (text: string, type: QueueEntryType) => void;
  /** Lay the row out for the foot of the Queue tab on a phone. */
  docked?: boolean;
}

export function SpeakerControls({ onAddEntry, onSavedTopic, docked = false }: SpeakerControlsProps) {
  const { meeting } = useMeetingState();
  const isChair = useIsChair();

  if (!meeting) return null;

  const block = (type: QueueEntryType) => entryTypeBlock(type, meeting, isChair);
  const topic = meeting.current.topic;

  const group = (
    <div
      className={
        docked
          ? 'flex items-center gap-1 border-t border-stone-200 bg-white px-3 py-2 dark:border-stone-700 dark:bg-stone-900'
          : 'flex flex-wrap items-center gap-2 mb-3'
      }
      role="group"
      aria-label="Queue entry types"
    >
      <EntryTypeButton type="topic" block={block('topic')} onAdd={onAddEntry} docked={docked} />
      <EntryTypeButton
        type="reply"
        block={block('reply')}
        title={topic ? `Reply to: ${plainDisplayText(topic.topic)}` : undefined}
        onAdd={onAddEntry}
        docked={docked}
      />
      <EntryTypeButton type="question" block={block('question')} onAdd={onAddEntry} docked={docked} />
      <SavedTopicButton onSelect={onSavedTopic} typeBlock={block} docked={docked} />
      <EntryTypeButton type="point-of-order" block={block('point-of-order')} onAdd={onAddEntry} docked={docked} />
    </div>
  );

  // In the scrolling content, the wrapper's own box keeps the row's bottom
  // margin from collapsing into the section after it.
  return docked ? group : <div>{group}</div>;
}

interface EntryTypeButtonProps {
  type: QueueEntryType;
  block: TypeBlock;
  /** Tooltip while the button is enabled; a disabled button explains why instead. */
  title?: string;
  onAdd: (type: QueueEntryType) => void;
  /** Lay the button out for the docked row. */
  docked: boolean;
}

/** One entry-type button, with its icon and, except when docked, its key hint. */
function EntryTypeButton({ type, block, title, onAdd, docked }: EntryTypeButtonProps) {
  const shortcut = QUEUE_ENTRY_SHORTCUT_KEYS[type];
  const keyShortcutProps = useKeyShortcutProps(shortcut);
  const { Icon, text, tile } = ENTRY_TYPE_STYLES[type];
  const label = QUEUE_ENTRY_LABELS[type];

  if (docked) {
    const reason = block.disabled ? block.reason : undefined;
    // Point of Order is never disabled (see entryTypeBlock).
    return type === 'point-of-order' ? (
      <button
        type="button"
        onClick={() => onAdd(type)}
        aria-label={label}
        title={label}
        {...keyShortcutProps}
        className={`${DOCKED_SQUARE_CLASSES} cursor-pointer rounded-md border border-red-300 bg-white ${text}
                    transition-colors hover:bg-red-50 dark:border-red-800 dark:bg-stone-800 dark:hover:bg-red-950`}
      >
        <Icon className="h-4 w-4" />
      </button>
    ) : (
      <button
        type="button"
        onClick={() => onAdd(type)}
        disabled={block.disabled}
        aria-label={label}
        title={reason ?? title}
        {...keyShortcutProps}
        className={DOCKED_BUTTON_CLASSES}
      >
        <span aria-hidden="true" className={`${DOCKED_ICON_TILE_CLASSES} ${tile} ${text}`}>
          <Icon className="h-3.5 w-3.5" />
        </span>
        <span className="truncate">{DOCKED_LABELS[type]}</span>
      </button>
    );
  }

  const pointOfOrder = type === 'point-of-order';
  return (
    <button
      type="button"
      onClick={() => onAdd(type)}
      disabled={block.disabled}
      title={block.disabled ? block.reason : title}
      {...keyShortcutProps}
      className={
        pointOfOrder
          ? // Smaller, in its type's colour, and pushed to the end of the row.
            `ml-auto inline-flex items-center gap-1 rounded-md border border-red-300 dark:border-red-800
             bg-white dark:bg-stone-800 px-2 py-1 text-xs font-medium ${text}
             transition-colors enabled:hover:bg-red-50 dark:enabled:hover:bg-red-950
             disabled:opacity-50 enabled:cursor-pointer disabled:cursor-not-allowed`
          : NEUTRAL_BUTTON_CLASSES
      }
    >
      {pointOfOrder ? (
        <Icon className="h-3.5 w-3.5" />
      ) : (
        <span aria-hidden="true" className={`${ICON_TILE_CLASSES} ${tile} ${text}`}>
          <Icon className="h-4 w-4" />
        </span>
      )}
      {label}
      <KeyHint shortcut={shortcut} />
    </button>
  );
}

/** The "Saved" button that opens the saved-topics dropdown. Lives in the
 *  same file so it can sit naturally inside the entry-types flex row. The
 *  button stays enabled even when the queue is closed — Point of Order saved
 *  topics and the Edit link must stay reachable — so the closed-queue gate
 *  is applied per-item via `typeBlock` instead. */
interface SavedTopicButtonProps {
  onSelect: (text: string, type: QueueEntryType) => void;
  /** Whether a saved-topic of the given type can currently be added, plus a
   *  reason for the tooltip when it can't. */
  typeBlock: (type: QueueEntryType) => TypeBlock;
  /** Show the button as a star alone, for the docked row. */
  docked: boolean;
}

function SavedTopicButton({ onSelect, typeBlock, docked }: SavedTopicButtonProps) {
  const { topics } = useSavedTopics();
  const { openPreferences } = usePreferences();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const { popoverRef, popoverElementRef, triggerProps, consumeTriggerClick } = usePopover(open, () => setOpen(false));
  useMenuPlacement(open, popoverElementRef, buttonRef, 'start');

  function toggleMenu() {
    // If this click is the tail of the gesture that just light-dismissed the
    // open menu, leave it closed rather than reopen it.
    if (consumeTriggerClick()) {
      setOpen(false);
      return;
    }
    setOpen(!open);
  }

  function handleSelect(topic: SavedTopic) {
    setOpen(false);
    onSelect(topic.text, topic.type);
  }

  function handleEdit() {
    // On closing, the modal returns focus to whatever had it when it opened.
    // This item closes with the menu, so focus the menu's button instead.
    buttonRef.current?.focus();
    setOpen(false);
    openPreferences('saved-topics');
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={toggleMenu}
        {...triggerProps}
        aria-label="Saved topics"
        aria-haspopup="menu"
        aria-expanded={open}
        title={docked ? 'Saved topics' : undefined}
        // A meta control rather than an entry type, so its icon is neutral.
        className={docked ? `${DOCKED_SQUARE_CLASSES} ${NEUTRAL_CHROME}` : `${NEUTRAL_BUTTON_CLASSES} pr-1`}
      >
        {docked ? (
          <StarIcon className="h-4 w-4 text-stone-600 dark:text-stone-300" />
        ) : (
          <>
            <span
              aria-hidden="true"
              className={`${ICON_TILE_CLASSES} bg-stone-100 dark:bg-stone-700 text-stone-600 dark:text-stone-300`}
            >
              <StarIcon className="h-4 w-4" />
            </span>
            Saved
            <ChevronDownIcon className="h-4 w-4 text-stone-500 dark:text-stone-400" />
          </>
        )}
      </button>
      {open && (
        // Native popover: top-layer (no portal needed to escape the entry-row
        // clipping / z-index) plus platform light dismiss and Esc.
        <div
          ref={popoverRef}
          popover="auto"
          role="menu"
          aria-label="Saved topics"
          className="tcq-popover fixed min-w-48 max-w-64 rounded border border-stone-200 dark:border-stone-700
                     bg-white dark:bg-stone-800 shadow-lg py-1"
        >
          {topics.length === 0 ? (
            <p className="px-3 py-1.5 text-xs italic text-stone-500 dark:text-stone-400">No saved topics yet.</p>
          ) : (
            topics.map((r) => {
              // A saved topic can't be used if its priority isn't currently
              // addable (e.g. a Reply with no active topic, or anything but a
              // Point of Order while the queue is closed). Disable it and
              // explain why, so the runtime guard in the parent is only ever
              // hit on a network-delay race.
              const { disabled: itemDisabled, reason } = typeBlock(r.type);
              // Posted as-is: the server recognises the marker and strips it.
              const { topic: text, eom } = splitEomMarker(r.text);
              return (
                <button
                  key={r.id}
                  type="button"
                  role="menuitem"
                  aria-disabled={itemDisabled}
                  disabled={itemDisabled}
                  title={itemDisabled && reason ? reason : r.text}
                  onClick={() => handleSelect(r)}
                  className={`flex w-full items-center gap-2 px-3 py-1.5 text-sm text-stone-700 dark:text-stone-200
                               transition-colors
                               ${
                                 itemDisabled
                                   ? 'opacity-50 cursor-not-allowed'
                                   : 'hover:bg-stone-100 dark:hover:bg-stone-700 cursor-pointer'
                               }`}
                >
                  {/* Leading priority emoji so the type is visible at a glance. */}
                  <span aria-hidden="true" className="shrink-0">
                    {QUEUE_ENTRY_EMOJI[r.type]}
                  </span>
                  {/* The space is invisible between flex items but keeps the
                      item's accessible name "EOM 👍 …" rather than "EOM👍 …". */}
                  {eom && (
                    <>
                      <EomPill />{' '}
                    </>
                  )}
                  <span className="min-w-0 flex-1 text-left whitespace-nowrap overflow-hidden text-ellipsis">
                    {text}
                  </span>
                </button>
              );
            })
          )}
          <div role="separator" className="my-1 border-t border-stone-200 dark:border-stone-700" />
          <button
            type="button"
            role="menuitem"
            onClick={handleEdit}
            className="block w-full text-left px-3 py-1.5 text-sm text-stone-600 dark:text-stone-400
                         hover:bg-stone-100 dark:hover:bg-stone-700 transition-colors cursor-pointer italic"
          >
            Edit saved topics&hellip;
          </button>
        </div>
      )}
    </>
  );
}
