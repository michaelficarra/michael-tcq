/**
 * Speaker entry controls — the row of buttons for entering the speaker queue,
 * and for raising a point of order.
 *
 * Clicking a button calls onAddEntry with the type. The parent handles
 * emitting the socket event (in the "pending initial-edit" state) and
 * triggering auto-edit. The default topic that participants see if the
 * author cancels comes from the server via `QUEUE_ENTRY_DEFAULT_TOPICS`.
 *
 * The row is a bar along the foot of the meeting page, below whichever tab
 * is open (see MeetingFooter), so it is always in reach, however far down
 * the queue the user has scrolled.
 *
 * The row ranks the entry types by how often they are used rather than
 * giving them equal weight. New Topic, Reply, and Clarifying Question are
 * quiet neutral buttons, each with a small icon in its type's colour (see
 * `entryTypes.tsx`), followed by the saved-topics menu and, for
 * participants, Request poll, which opens the poll setup form; chairs start
 * polls from the chair dock instead. Point of Order — rare, and nothing to do
 * with the queue — is set apart at the end, in red. While the queue can be
 * joined, every button keeps its place, greyed out when it can't be used, so
 * the row never shifts under the pointer. Pressing one then says why (see
 * ActionButton). Without a connection, that is all of them, Saved and Request
 * poll included. Reply's tooltip otherwise names the topic it replies to.
 * While shortcuts are enabled, each entry type, and Point of Order, shows its
 * key (`KeyHint`).
 *
 * While the queue can't be joined at all (see `queueBlockReason`), a line
 * saying so takes the place of every button but Point of Order, the one
 * thing that can still be done, so that nobody has to press a button to find
 * out. A queue that a chair has closed is worth a notice that stands out.
 * Before the meeting starts, while it is paused, and after it ends, nothing is
 * wrong, so the line is plain text.
 *
 * Each button has a short form, for a row short of room: New Topic and
 * Clarifying Question shorten their labels to the word that sets them apart,
 * inside the full label that names the button; Saved, Request poll, and
 * Point of Order become icons named by their tooltips; and key hints are
 * left out, though the keys still work, and `aria-keyshortcuts` still
 * announces them. As the window narrows, the row takes these up one at a
 * time, only as far as it must to stay on one line (see `SHORTENING_STEPS`).
 *
 * On a phone the row is `compact`, and must fit one row of a 360px screen:
 * every button takes its short form, and is sized for a fingertip. If that
 * is still too long, Reply becomes an icon too.
 *
 * The saved-topics button opens the user's saved topics (see
 * useSavedTopics). Clicking a saved topic immediately adds a finished entry
 * to the queue at the saved topic's configured priority, skipping the
 * pending/initial-edit state. A saved Reply can't be used while there is no
 * topic to reply to.
 */

import type { MouseEvent } from 'react';
import type { CurrentContext, QueueEntryType } from '@tcq/shared';
import {
  meetingConcluded,
  meetingNotRunningReason,
  POINT_OF_ORDER_LABEL,
  QUEUE_ENTRY_LABELS,
  queueBlockReason,
  splitEomMarker,
} from '@tcq/shared';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { ActionButton } from './ActionButton.js';
import { EomPill } from './EomPill.js';
import { ENTRY_TYPE_STYLES } from './entryTypes.js';
import { ChartBarIcon, ChevronDownIcon, FlagIcon, LockClosedIcon, StarIcon } from './icons.js';
import { KeyHint } from './KeyHint.js';
import { MenuItem, MenuPanel, MenuSeparator } from './Menu.js';
import { usePreferences } from '../contexts/PreferencesContext.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useKeyShortcutProps } from '../hooks/useKeyShortcutProps.js';
import { useMenuButton } from '../hooks/useMenuButton.js';
import { useSavedTopics, type SavedTopic } from '../hooks/useSavedTopics.js';
import { useStepsToFit } from '../hooks/useStepsToFit.js';
import { ADDABLE_EMOJI, type AddableType } from '../lib/addable.js';
import { entryTypeBlockReason } from '../lib/entryTypeBlock.js';
import { entryTitle } from '../lib/entryTitle.js';
import { POINT_OF_ORDER_SHORTCUT_KEY, QUEUE_ENTRY_SHORTCUT_KEYS } from '../lib/shortcutKeys.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';

/** The chrome of the neutral buttons in the row: the common entry types, Saved, and Request poll. */
const NEUTRAL_CHROME = `rounded-md border border-stone-300 dark:border-stone-600
  bg-white dark:bg-stone-800 text-sm font-medium text-stone-700 dark:text-stone-200
  transition-colors not-aria-disabled:hover:bg-stone-50 dark:not-aria-disabled:hover:bg-stone-700
  contrast-more:not-aria-disabled:hover:bg-stone-100
  cursor-pointer aria-disabled:opacity-50 aria-disabled:cursor-not-allowed`;

/** The chrome of Point of Order, in red and pushed to the end of the row. */
const POINT_OF_ORDER_CHROME = `ml-auto rounded-md border border-red-300 dark:border-red-800
  bg-white dark:bg-stone-800 text-sm font-medium text-red-700 dark:text-red-400
  transition-colors not-aria-disabled:hover:bg-red-50 dark:not-aria-disabled:hover:bg-red-950
  cursor-pointer aria-disabled:opacity-50 aria-disabled:cursor-not-allowed`;

/**
 * The shape of every labelled button in the row, which sizes them all alike:
 * an icon in its tile, then a label. It neither shrinks nor wraps, so that a
 * row too narrow for its buttons overflows, which `useStepsToFit` looks for.
 */
const BUTTON_SHAPE = 'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap py-1 pl-1 pr-2';

/** The shape of an icon-only button in the row: a square as tall as the labelled ones. */
const SQUARE_SHAPE = 'flex h-8.5 w-8.5 shrink-0 items-center justify-center';

/**
 * The shape of a labelled button in the compact row. Each starts as wide as
 * its content and shares out any room left over. Whether it may also give up
 * width, its label truncating, depends on the row (see `mayShrink`).
 */
const COMPACT_BUTTON_SHAPE = 'flex h-9 grow items-center gap-1 pl-1 pr-1.5';

/** The shape of an icon-only button in the compact row. */
const COMPACT_SQUARE_SHAPE = 'flex h-9 w-9 shrink-0 items-center justify-center';

/** The tile an icon sits in at the start of a labelled button. */
const ICON_TILE_CLASSES = 'inline-flex h-6 w-6 shrink-0 items-center justify-center rounded';

/** The smaller tile of the compact row. */
const COMPACT_ICON_TILE_CLASSES = 'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded';

/**
 * The short forms of the entry types' labels: each the word of its type's
 * full label that sets it apart. The full label names the button, so the name
 * contains the label. Reply, already 1 word, becomes an icon.
 */
const SHORT_LABELS: Partial<Record<QueueEntryType, string>> = {
  topic: 'Topic',
  question: 'Question',
};

/** A part of the row that can take its short form. */
type RowPart = 'request-poll' | 'saved' | 'question' | 'topic' | 'reply' | 'key-hints' | 'point-of-order';

/**
 * What the row shortens to stay on one line as the window narrows, in order:
 * what is missed least goes first. Request poll is needed once or twice a
 * meeting, if at all; Saved's star says nearly as much as its label;
 * "Question" and "Topic" still say what they add, the longer label giving
 * more room; and the key hints go together, since a button without its hint
 * beside others with theirs would seem to have no key. Point of Order is
 * last: as it is rarely needed, few would know it by its flag.
 */
const SHORTENING_STEPS: readonly RowPart[] = [
  'request-poll',
  'saved',
  'question',
  'topic',
  'key-hints',
  'point-of-order',
];

/** The same beside the line saying that the queue can't be joined, which leaves only Point of Order to shorten. */
const BLOCKED_STEPS: readonly RowPart[] = ['key-hints', 'point-of-order'];

/**
 * The same on a phone, where everything in `SHORTENING_STEPS` is short to
 * begin with. Reply's arrow is the best known of the entry types' icons.
 */
const COMPACT_STEPS: readonly RowPart[] = ['reply'];

/** The steps a row can take, given which of its parts it has. */
function shorteningSteps(compact: boolean, blocked: boolean, hasRequestPoll: boolean): readonly RowPart[] {
  if (compact) return blocked ? [] : COMPACT_STEPS;
  if (blocked) return BLOCKED_STEPS;
  return hasRequestPoll ? SHORTENING_STEPS : SHORTENING_STEPS.filter((part) => part !== 'request-poll');
}

/** The bar's own chrome, along the top of the meeting page's footer. */
const BAR_CLASSES = 'flex border-t border-stone-200 bg-white py-2 dark:border-stone-700 dark:bg-stone-900';

interface SpeakerControlsProps {
  /** Called to add an entry to the queue (in the pending initial-edit state). */
  onAddEntry: (type: QueueEntryType) => void;
  /** Called to raise a point of order, whose reason the user then writes. */
  onRaisePointOfOrder: () => void;
  /** Called when the user selects one of their saved topics. The parent emits
   *  a finished add at the saved topic's configured priority, or raises a
   *  finished point of order (no pending state, no auto-edit). */
  onSavedTopic: (text: string, type: AddableType) => void;
  /** Open the poll setup form, in which a participant requests a poll. */
  onRequestPoll: () => void;
  /** Lay the row out for a phone, with every button in its short form. */
  compact?: boolean;
}

export function SpeakerControls({
  onAddEntry,
  onRaisePointOfOrder,
  onSavedTopic,
  onRequestPoll,
  compact = false,
}: SpeakerControlsProps) {
  const { meeting, user } = useMeetingState();
  const isChair = useIsChair();
  const { shortcutsEnabled } = usePreferences();
  const cannotAdd = useDisconnectedReason('add this');
  const disconnected = useDisconnectedReason();
  const blocked = meeting ? queueBlockReason(meeting, isChair) : undefined;
  // Participants can't start a poll, but they can propose one for a chair to
  // approve.
  const hasRequestPoll = !isChair && user !== null;
  const available = shorteningSteps(compact, blocked !== undefined, hasRequestPoll);
  // The layout, the notice, the buttons, and the key hints change the width the row needs.
  const [rowRef, steps] = useStepsToFit(
    available.length,
    `${compact} ${blocked} ${hasRequestPoll} ${shortcutsEnabled}`,
  );

  if (!meeting) return null;

  const { current } = meeting;
  const { topic, speaker } = current;
  // What Reply replies to. It may still be being written by whoever raised it.
  const replyTitle =
    topic &&
    `Reply to: ${plainDisplayText(
      entryTitle({ type: 'topic', topic: topic.topic, pending: topic.speakerId === speaker?.id && speaker.pending }),
    )}`;

  /** Whether part of the row takes its short form: on a phone, all but Reply do from the start. */
  const isShort = (part: RowPart) =>
    available.slice(0, steps).includes(part) || (compact && SHORTENING_STEPS.includes(part));
  /** The label that the button for `type` shows. */
  const shownLabel = (type: 'topic' | 'question') => (isShort(type) && SHORT_LABELS[type]) || QUEUE_ENTRY_LABELS[type];
  const blockReason = (type: AddableType) =>
    cannotAdd ??
    entryTypeBlockReason(type, meeting, user, isChair, {
      topic: shownLabel('topic'),
      question: shownLabel('question'),
    });
  /** Whether there is nothing left to shorten. The row must then wrap if it still doesn't fit. */
  const shortest = steps === available.length;
  const mayWrap = !compact && shortest;
  const entryButton = { onAdd: onAddEntry, keyHint: !isShort('key-hints'), compact, mayShrink: shortest };
  const noticeLayout: NoticeLayout = { compact, mayWrap: compact || mayWrap };

  return (
    <div
      className={`${BAR_CLASSES} ${compact ? 'px-3' : 'px-6'}`}
      role="group"
      aria-label="Queue entry types"
      data-focus-home=""
    >
      <div
        ref={rowRef}
        className={`flex min-w-0 flex-1 items-center ${compact ? 'gap-1' : 'gap-2'} ${mayWrap ? 'flex-wrap' : ''}`}
      >
        {meetingNotRunningReason(current) ? (
          <IdleLine current={current} {...noticeLayout} />
        ) : blocked ? (
          <BlockedNotice reason={blocked} {...noticeLayout} />
        ) : (
          <>
            <EntryTypeButton
              type="topic"
              blockReason={blockReason('topic')}
              short={isShort('topic')}
              {...entryButton}
            />
            <EntryTypeButton
              type="reply"
              blockReason={blockReason('reply')}
              title={replyTitle}
              short={isShort('reply')}
              {...entryButton}
            />
            <EntryTypeButton
              type="question"
              blockReason={blockReason('question')}
              short={isShort('question')}
              {...entryButton}
            />
            <SavedTopicButton
              onSelect={onSavedTopic}
              unavailable={cannotAdd}
              blockReason={blockReason}
              iconOnly={isShort('saved')}
              compact={compact}
            />
            {hasRequestPoll && (
              <RequestPollButton
                onClick={onRequestPoll}
                unavailable={disconnected ?? (meeting.poll ? 'A poll is already running' : undefined)}
                iconOnly={isShort('request-poll')}
                compact={compact}
              />
            )}
          </>
        )}
        <PointOfOrderButton
          onRaise={onRaisePointOfOrder}
          unavailable={blockReason('point-of-order')}
          iconOnly={isShort('point-of-order')}
          keyHint={!isShort('key-hints')}
          compact={compact}
        />
      </div>
    </div>
  );
}

/** How a line that takes the other buttons' place is laid out, up to the Point of Order button. */
interface NoticeLayout {
  /** Lay the line out for the compact row, where it wraps. */
  compact: boolean;
  /** Let the line wrap. Until it may, it stays on one line, and Point of Order shortens to make room. */
  mayWrap: boolean;
}

/**
 * In place of the other buttons while no agenda item is current: that until
 * the meeting starts or resumes, only a Point of Order can be raised, or that
 * one still can be once the meeting has concluded, though only the chairs will
 * see it.
 */
function IdleLine({ current, compact, mayWrap }: NoticeLayout & { current: CurrentContext }) {
  return (
    <p
      className={`flex-1 text-sm text-stone-600 dark:text-stone-300
                  ${mayWrap ? 'min-w-0' : 'whitespace-nowrap'} ${compact ? 'leading-snug' : ''}`}
    >
      {meetingConcluded(current)
        ? 'You can still raise '
        : `Until the meeting ${current.paused ? 'resumes' : 'starts'}, you can only raise `}
      a Point&nbsp;of&nbsp;Order.
      {meetingConcluded(current) && ' Only the chairs will see it.'}
    </p>
  );
}

/**
 * In place of the other buttons while a chair has closed the queue: that it is
 * closed, and that a Point of Order can still be raised.
 */
function BlockedNotice({ reason, compact, mayWrap }: NoticeLayout & { reason: string }) {
  return (
    <p
      className={`flex flex-1 items-center gap-2 rounded-control border border-amber-300 bg-amber-50 text-sm
                  text-amber-900 dark:border-amber-500/60 dark:bg-amber-950/40 dark:text-amber-200
                  ${mayWrap ? 'min-w-0' : 'whitespace-nowrap'}
                  ${compact ? 'min-h-9 px-2 py-1 leading-snug' : 'min-h-8.5 px-3 py-1'}`}
    >
      <LockClosedIcon className="h-4 w-4 shrink-0" />
      <span>
        <strong className="font-semibold">{reason}.</strong> You can still raise a Point&nbsp;of&nbsp;Order.
      </span>
    </p>
  );
}

interface EntryTypeButtonProps {
  type: QueueEntryType;
  /** Why an entry of this type can't be added right now, if it can't. */
  blockReason: string | undefined;
  /** Tooltip while one can be. */
  title?: string;
  onAdd: (type: QueueEntryType) => void;
  /** Shorten the label to its type's `SHORT_LABELS`, or Reply to its icon. */
  short: boolean;
  /** Show the type's key, while shortcuts are enabled. */
  keyHint: boolean;
  /** Size the button for the compact row. */
  compact: boolean;
  /**
   * In the compact row, let the label truncate. Until the row has shortened
   * all it can, its buttons must overflow it instead (see `useStepsToFit`).
   */
  mayShrink: boolean;
}

/** One entry-type button, named by its type's full label however much of it shows. */
function EntryTypeButton({
  type,
  blockReason,
  title,
  onAdd,
  short,
  keyHint,
  compact,
  mayShrink,
}: EntryTypeButtonProps) {
  const shortcut = QUEUE_ENTRY_SHORTCUT_KEYS[type];
  const keyShortcutProps = useKeyShortcutProps(shortcut);
  const { Icon, text, tile } = ENTRY_TYPE_STYLES[type];
  const label = QUEUE_ENTRY_LABELS[type];
  const button = {
    unavailable: blockReason,
    // A double click, the habit of some, means 1 entry. `detail` counts the
    // clicks made in quick succession.
    onClick: (e: MouseEvent) => {
      if (e.detail <= 1) onAdd(type);
    },
    'aria-label': label,
    ...keyShortcutProps,
  } as const;

  if (short && !(type in SHORT_LABELS)) {
    return (
      <ActionButton
        {...button}
        // With no label showing, a tooltip with nothing else to say names the button.
        title={title ?? label}
        className={`${compact ? COMPACT_SQUARE_SHAPE : SQUARE_SHAPE} ${NEUTRAL_CHROME}`}
      >
        <Icon className={`h-4 w-4 ${text}`} />
      </ActionButton>
    );
  }

  return (
    <ActionButton
      {...button}
      title={title}
      className={`${compact ? `${COMPACT_BUTTON_SHAPE} ${mayShrink ? 'min-w-0' : 'shrink-0'}` : BUTTON_SHAPE} ${NEUTRAL_CHROME}`}
    >
      <span aria-hidden="true" className={`${compact ? COMPACT_ICON_TILE_CLASSES : ICON_TILE_CLASSES} ${tile} ${text}`}>
        <Icon className={compact ? 'h-3.5 w-3.5' : 'h-4 w-4'} />
      </span>
      <span className="truncate">{(short && SHORT_LABELS[type]) || label}</span>
      {keyHint && <KeyHint shortcut={shortcut} />}
    </ActionButton>
  );
}

interface PointOfOrderButtonProps {
  onRaise: () => void;
  /** Why the user can't raise one right now, if they can't. */
  unavailable: string | undefined;
  /** Show the button as a flag alone, as on a phone. */
  iconOnly: boolean;
  /** Show its key, while shortcuts are enabled. */
  keyHint: boolean;
  /** Size the button for the compact row, where it is always an icon alone. */
  compact: boolean;
}

/** Raises a point of order, at any time, whether or not the queue can be joined. */
function PointOfOrderButton({ onRaise, unavailable, iconOnly, keyHint, compact }: PointOfOrderButtonProps) {
  const keyShortcutProps = useKeyShortcutProps(POINT_OF_ORDER_SHORTCUT_KEY);
  return (
    <ActionButton
      unavailable={unavailable}
      // The second click of a double click comes before the first has been
      // answered, and would be refused.
      onClick={(e) => {
        if (e.detail <= 1) onRaise();
      }}
      aria-label={POINT_OF_ORDER_LABEL}
      title={iconOnly ? POINT_OF_ORDER_LABEL : undefined}
      {...keyShortcutProps}
      className={`${iconOnly ? (compact ? COMPACT_SQUARE_SHAPE : SQUARE_SHAPE) : BUTTON_SHAPE} ${POINT_OF_ORDER_CHROME}`}
    >
      {iconOnly ? (
        <FlagIcon className="h-4 w-4" />
      ) : (
        <>
          <span aria-hidden="true" className={`${ICON_TILE_CLASSES} bg-red-50 dark:bg-red-950`}>
            <FlagIcon className="h-4 w-4" />
          </span>
          {POINT_OF_ORDER_LABEL}
          {keyHint && <KeyHint shortcut={POINT_OF_ORDER_SHORTCUT_KEY} />}
        </>
      )}
    </ActionButton>
  );
}

interface RequestPollButtonProps {
  onClick: () => void;
  /** Why a poll can't be requested right now, if it can't. */
  unavailable: string | undefined;
  /** Show the button as a bar chart alone. */
  iconOnly: boolean;
  /** Size the button for the compact row, where it is always an icon alone. */
  compact: boolean;
}

/** Opens the poll setup form for a participant to propose a poll. */
function RequestPollButton({ onClick, unavailable, iconOnly, compact }: RequestPollButtonProps) {
  return (
    <ActionButton
      onClick={onClick}
      unavailable={unavailable}
      aria-label="Request poll"
      title={iconOnly ? 'Request poll' : undefined}
      className={`${iconOnly ? (compact ? COMPACT_SQUARE_SHAPE : SQUARE_SHAPE) : BUTTON_SHAPE} ${NEUTRAL_CHROME}`}
    >
      {iconOnly ? (
        <ChartBarIcon className="h-4 w-4 text-teal-700 dark:text-teal-300" />
      ) : (
        <>
          <span
            aria-hidden="true"
            className={`${ICON_TILE_CLASSES} bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300`}
          >
            <ChartBarIcon className="h-4 w-4" />
          </span>
          Request poll
        </>
      )}
    </ActionButton>
  );
}

/** The "Saved" button that opens the saved-topics dropdown. Lives in the
 *  same file so it can sit naturally inside the entry-types flex row. */
interface SavedTopicButtonProps {
  onSelect: (text: string, type: AddableType) => void;
  /** Why no saved topic can be added right now, whatever its type, if none can. */
  unavailable: string | undefined;
  /** Why a saved topic of the given type can't be added right now, if it can't. */
  blockReason: (type: AddableType) => string | undefined;
  /** Show the button as a star alone. */
  iconOnly: boolean;
  /** Size the button for the compact row, where it is always a star alone. */
  compact: boolean;
}

function SavedTopicButton({ onSelect, unavailable, blockReason, iconOnly, compact }: SavedTopicButtonProps) {
  const { topics } = useSavedTopics();
  const { openPreferences } = usePreferences();
  const { open, close, buttonProps, menuProps } = useMenuButton('start');

  function handleSelect(topic: SavedTopic) {
    close({ returnFocus: false });
    onSelect(topic.text, topic.type);
  }

  function handleEdit() {
    // On closing, the modal returns focus to whatever had it when it opened.
    // This item closes with the menu, so focus the menu's button instead.
    close();
    openPreferences('saved-topics');
  }

  return (
    <>
      <ActionButton
        {...buttonProps}
        unavailable={unavailable}
        aria-label="Saved topics"
        title={iconOnly ? 'Saved topics' : undefined}
        // A meta control rather than an entry type, so its icon is neutral.
        className={`${
          iconOnly ? (compact ? COMPACT_SQUARE_SHAPE : SQUARE_SHAPE) : `${BUTTON_SHAPE} pr-1`
        } ${NEUTRAL_CHROME}`}
      >
        {iconOnly ? (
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
      </ActionButton>
      {open && (
        <MenuPanel menuProps={menuProps} label="Saved topics" className="min-w-48 max-w-64">
          {topics.length === 0 ? (
            <p className="px-3 py-1.5 text-xs italic text-stone-500 dark:text-stone-400">No saved topics yet.</p>
          ) : (
            topics.map((r) => {
              // Posted as-is: the server recognises the marker and strips it.
              const { topic: text, eom } = splitEomMarker(r.text);
              return (
                <MenuItem
                  key={r.id}
                  // A saved topic can't be used if its priority isn't
                  // currently addable (such as a Reply with no active topic), so the
                  // runtime guard in the parent is only ever hit on a
                  // network-delay race.
                  unavailable={blockReason(r.type)}
                  title={r.text}
                  onClick={() => handleSelect(r)}
                >
                  {/* Leading priority emoji so the type is visible at a glance. */}
                  <span aria-hidden="true" className="shrink-0">
                    {ADDABLE_EMOJI[r.type]}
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
                </MenuItem>
              );
            })
          )}
          <MenuSeparator />
          <MenuItem tone="quiet" onClick={handleEdit}>
            Edit saved topics&hellip;
          </MenuItem>
        </MenuPanel>
      )}
    </>
  );
}
