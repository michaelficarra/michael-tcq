/**
 * The running poll, or the one that has just closed, wherever it is drawn:
 * `compact` in the card beside the page's content on wider screens (see
 * `PollCard`), and otherwise in the poll's dialog, which is a sheet risen from
 * the bottom edge on phones (see `.tcq-sheet` in index.css) and centred in
 * presentation mode.
 *
 * The poll's topic heads it ("Poll" if it has none), beside **Hide**, which
 * puts the poll away for this viewer until they bring it back with the Vote
 * in `PollBar`. The heading is where focus starts as the dialog
 * opens (see `dialogTitleFocus`): a focus ring on an option would look like a
 * vote already cast, and a stray Space would cast one, or hide the poll. On
 * phones a grab handle tops the sheet, and a swipe down on the handle or the
 * heading hides the poll too.
 *
 * Below are how long the poll has been open, how many people have voted, and
 * how many options each can choose. Then each option is a row: its emoji and
 * label, a bar for its count, and the count. The bars are scaled to the leading
 * option (see `PollResultBar`), so they don't show how much of the room voted;
 * the voter count does.
 *
 * The chair's Copy results and Stop poll are in a footer below the options,
 * so that Stop poll, which ends the poll for everyone, is well away from Hide.
 *
 * Options that don't fit scroll, under a scrollbar that always shows (see
 * `ScrollPane`), between the header and the footer, which stay put. The
 * question takes up at most a quarter of the screen's height, to leave room
 * for the options, and scrolls by itself if it is longer.
 *
 * Clicking a row toggles the user's reaction to that option. A row the user
 * has chosen is filled teal, ticked, and labelled in bold, so that it never
 * looks like a row that only has focus, which is drawn with the app's focus
 * ring alone. Hovering a row, or focusing it from the keyboard, shows the names
 * of the users who chose it. Without a connection, the rows are greyed out, as
 * is Stop poll. The rows are greyed out for a moment as the poll opens, too (see
 * `votesHeld`).
 *
 * Once the poll closes, the same rows give its final counts, but can't be
 * pressed. Hide gives way to a ✕, and Stop poll to a link to the Log, which
 * everybody has, as it keeps the result. Then the poll goes by itself, after a
 * countdown like that of the toast that offers to undo Next speaker, which
 * waits in the same way (see `useCountdown`), except that it doesn't wait for a
 * pointer left where its user last voted. If the control that had the focus
 * goes as the poll closes, the heading takes it, so that it isn't dropped.
 */

import { Fragment, useLayoutEffect, useRef, type FocusEvent, type RefObject } from 'react';
import { countVoters, userKey, type User, type UserKey } from '@tcq/shared';
import { useMeetingState, useIsChair } from '../contexts/MeetingContext.js';
import { useSocket } from '../contexts/SocketContext.js';
import { useActionPause } from '../hooks/useActionPause.js';
import { useCountdown, useCountdownHold, type Countdown } from '../hooks/useCountdown.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { dialogTitleFocus } from '../hooks/useNativeDialog.js';
import { useReasonHint } from '../hooks/useReasonHint.js';
import { useSheetSwipe } from '../hooks/useSheetSwipe.js';
import { buttonClasses } from './ui/buttonStyles.js';
import { Tooltip } from './ui/Tooltip.js';
import { tabLinkClick } from '../lib/meetingTabs.js';
import { choicesAllowed, POLL_JUST_CLOSED, POLL_JUST_OPENED, pollResultsAsText } from '../lib/poll.js';
import { ActionButton } from './ui/ActionButton.js';
import { CountdownBar } from './CountdownBar.js';
import { CountUpTimer, formatElapsed } from './CountUpTimer.js';
import { CopyButton } from './ui/CopyButton.js';
import { CHIP_CLASSES } from './entryTypes.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { LocalisedText } from './LocalisedText.js';
import { PollResultBar } from './PollResultBar.js';
import { ScrollPane } from './ScrollPane.js';
import { SheetHandle } from './SheetHandle.js';
import { UserName } from './UserBadge.js';
import { localiseDateTimes } from '../lib/zonedDateTime.js';
import { nameIn } from '../lib/userNames.js';
import { spacing } from '../lib/spacing.js';

/** A row of the options' grid, whether or not it can be pressed. Its border takes up room either way. */
const ROW = 'col-span-full grid grid-cols-subgrid items-center rounded-control border px-3 text-left text-sm';
/**
 * Marks an option that the viewer has voted for, before and after the poll
 * closes. In the high contrast themes a tint alone is too faint for that, so an
 * outline marks it too.
 */
const SELECTED_TINT =
  'bg-chosen contrast-more:not-focus-visible:outline-2 contrast-more:not-focus-visible:-outline-offset-1';
const SELECTED_ROW = `border-teal-600 dark:border-teal-500 ${SELECTED_TINT}`;
const UNSELECTED_ROW =
  'border-stone-200 dark:border-stone-700 bg-white dark:bg-stone-900 ' +
  'not-aria-disabled:hover:bg-stone-50 dark:not-aria-disabled:hover:bg-stone-800 ' +
  'contrast-more:not-aria-disabled:hover:bg-stone-100';

// Filled, and without an icon: an outline around a lone symbol would look like
// a shortcut's keycap (see `KeyHint`).
const HIDE_BUTTON = {
  look: 'custom',
  size: 'regular',
  className:
    'contrast-edge shrink-0 border-transparent bg-stone-100 text-label hover:bg-stone-200 dark:bg-stone-800 ' +
    'dark:hover:bg-stone-700',
} as const;
const CLOSE_BUTTON = { look: 'close', className: '-mr-1.5' } as const;

interface PollReactionsProps {
  /** Put the poll away for this viewer: hide it while it runs, and close it once it has closed. */
  onHide: () => void;
  /** Put a closed poll away, and open the Log, which has kept its result. */
  onOpenLog: () => void;
  /** How long a closed poll has left, made as it closed. */
  countdown: Countdown;
  /**
   * Ignore votes for now, as the poll has only just opened. Whoever presses an
   * option that soon may have meant to press what the poll has covered.
   */
  votesHeld?: boolean;
  /** Draw it for the card, which is narrower than the dialog and, unlike it, takes no focus as it opens. */
  compact?: boolean;
  /** Set to the heading when `compact`, for the card's owner to focus. */
  titleRef?: RefObject<HTMLHeadingElement | null>;
}

export function PollReactions({
  onHide,
  onOpenLog,
  countdown,
  votesHeld = false,
  compact = false,
  titleRef,
}: PollReactionsProps) {
  const { meeting, user, closedPoll } = useMeetingState();
  const isChair = useIsChair();
  const socket = useSocket();
  const cannotVote = useDisconnectedReason('vote');
  const disconnected = useDisconnectedReason();
  // The sheet follows the swipe down, and stays where it is let go as it
  // closes, rather than jumping back first.
  const swipe = useSheetSwipe({ direction: 'down', onSwipe: onHide, follow: (header) => header.closest('dialog') });

  const poll = meeting?.poll ?? closedPoll;
  const closed = !meeting?.poll;

  const { held, holdProps } = useCountdownHold(closed);
  const rootRef = useRef<HTMLDivElement>(null);
  // Whether the focus was in here, even if what had it has since been removed,
  // which React doesn't report as a blur.
  const focusInsideRef = useRef(false);
  // The link to the Log comes up where Stop poll was, or, for a participant,
  // pushes the options up and takes the place of the last, so it is held for a
  // moment in case of a press that was meant for either.
  const { coolingDown: justClosed, coolDown: holdLogLink } = useActionPause();
  const { explain, hint: logLinkHint } = useReasonHint(justClosed ? POLL_JUST_CLOSED : undefined);
  const wasClosedRef = useRef(closed);
  useLayoutEffect(() => {
    if (closed && !wasClosedRef.current) holdLogLink();
    wasClosedRef.current = closed;
    if (closed && focusInsideRef.current && document.activeElement === document.body) {
      rootRef.current?.querySelector('h2')?.focus();
    }
  }, [closed, holdLogLink]);

  if (!meeting || !poll || poll.options.length === 0) return null;
  const viewerKey = user ? userKey(user) : undefined;
  // The same for the header, the options, and the footer, whose edges line up.
  const paddingX = compact ? 'px-4' : 'px-4 sm:px-6';

  // Who chose each option, by option ID.
  const reactorsByOption = new Map<string, UserKey[]>(poll.options.map((option) => [option.id, []]));
  for (const reaction of poll.reactions) {
    reactorsByOption.get(reaction.optionId)?.push(reaction.userId);
  }
  // Why no option can be chosen at the moment, if none can. It is their tooltip then, in place of names.
  const voteUnavailable = cannotVote ?? (votesHeld ? POLL_JUST_OPENED : undefined);
  const countOf = (optionId: string) => reactorsByOption.get(optionId)?.length ?? 0;
  const mostVotes = Math.max(0, ...poll.options.map((option) => countOf(option.id)));

  /** Choose the given option for the current user, or withdraw their choice of it. */
  function handleReact(optionId: string, reacted: boolean) {
    socket?.emit('poll:react', { optionId, reacted });
  }

  // What can be done with the poll as a whole, along the bottom.
  const hasFooter = isChair || closed;

  return (
    <div
      ref={rootRef}
      {...holdProps}
      onFocus={(e: FocusEvent<HTMLElement>) => {
        focusInsideRef.current = true;
        holdProps.onFocus(e);
      }}
      onBlur={() => {
        focusInsideRef.current = false;
        holdProps.onBlur();
      }}
      className="relative flex min-h-0 flex-col"
    >
      {/* A dialog has to say so itself, as the rest of the page is inert. The
          card's announcements are `PollCard`'s. */}
      {!compact && (
        <p role="status" className="sr-only">
          {closed && 'Poll closed'}
        </p>
      )}

      {/* The sheet's top, which a swipe down lowers on phones. */}
      <div
        {...swipe}
        className={`shrink-0 max-sm:touch-none max-sm:select-none ${paddingX} ${compact ? 'pt-4' : 'pt-2 sm:pt-6'}`}
      >
        <SheetHandle className="mb-3 sm:hidden" />
        <div className="flex items-start">
          <ScrollPane className="max-h-[25dvh] min-w-0 flex-1" contentClassName="pr-4">
            {/* A question long enough to scroll is for a finger to scroll,
                not to swipe the sheet down by. That needs stating on the
                heading, because a scroller turns touch scrolling back on for
                what is inside it, whatever the elements around it say. */}
            <h2
              {...(compact ? { ref: titleRef, tabIndex: -1 } : dialogTitleFocus)}
              className={`font-semibold text-title outline-none max-sm:touch-none max-sm:in-data-overflows:touch-auto
                          ${compact ? 'text-base' : 'text-lg'}`}
            >
              {poll.topic ? <InlineMarkdown>{poll.topic}</InlineMarkdown> : 'Poll'}
            </h2>
          </ScrollPane>
          {/* As tall as a line of the title, which the button is centred on.
              Hide and the ✕ are both taller, so nothing below moves as the
              poll closes. */}
          <div className={`flex shrink-0 items-center ${compact ? 'h-6' : 'h-7'}`}>
            {/* One button, so that it keeps the focus as the poll closes. */}
            <ActionButton
              {...(closed ? CLOSE_BUTTON : HIDE_BUTTON)}
              onClick={onHide}
              aria-label={closed ? 'Close' : undefined}
            >
              {closed ? '✕' : 'Hide'}
            </ActionButton>
          </div>
        </div>
      </div>

      {closed ? (
        <p className={`mt-1 mb-2 flex shrink-0 items-center gap-2 text-sm text-body ${paddingX}`}>
          <span
            className={`${CHIP_CLASSES} border border-stone-300 bg-stone-100 text-label dark:border-stone-600
                        dark:bg-stone-800`}
          >
            Closed
          </span>
          <span>
            open for {formatElapsed(countdown.madeAt - Date.parse(poll.startTime))} · {countVoters(poll)} voted
          </span>
        </p>
      ) : (
        // On one line, so that the options don't move as its last part
        // changes. Votes being held comes in place of how many options to
        // choose, because the card isn't wide enough for both.
        <p className={`mt-1 mb-2 shrink-0 truncate text-sm text-body ${paddingX}`}>
          {/* An empty className drops the timer's own size and colour, so it
              matches the voter count beside it. */}
          <CountUpTimer since={poll.startTime} className="" /> · <span>{countVoters(poll)} voted</span> ·{' '}
          {votesHeld && !cannotVote ? (
            <span className="font-medium">You can vote in a moment</span>
          ) : (
            <span>{choicesAllowed(poll.multiSelect)}</span>
          )}
        </p>
      )}

      {/* While the options scroll, a rule like the footer's marks the edge
          they scroll under. In a window too short for the rest of the poll
          and 2 options, they stop shrinking, and the whole dialog or card
          scrolls. */}
      <ScrollPane
        className="min-h-24 border-stone-200 data-overflows:border-t dark:border-stone-700"
        contentClassName={`pt-2 pb-4 ${paddingX} ${hasFooter || compact ? '' : 'sm:pb-6'}`}
      >
        {/* Each row is a subgrid of this grid, so the bars all start where the
            longest label ends, which is at most 60% of the way across. */}
        <div
          role={closed ? 'list' : 'group'}
          aria-label={closed ? 'Poll results' : 'Poll reactions'}
          className="grid grid-cols-[fit-content(60%)_1fr_auto] gap-x-3 gap-y-1.5"
        >
          {poll.options.map((option) => {
            const reactors = reactorsByOption.get(option.id) ?? [];
            const count = reactors.length;
            const isSelected = viewerKey !== undefined && reactors.includes(viewerKey);
            const label = localiseDateTimes(option.label);

            // At least 44px tall on phones, to suit a thumb, and no shorter
            // once the poll closes, so that the rows stay where they were.
            const size = `max-sm:min-h-11 ${compact ? 'py-1.5' : 'py-2'}`;

            const contents = (
              <>
                <span className="flex gap-2 text-title">
                  <span className="shrink-0">{option.emoji}</span>
                  {/* The hidden `::after`, a bold copy of the label, keeps the
                      label as wide as it is in bold, so choosing the longest
                      option doesn't widen the label column and move every bar. */}
                  <span
                    dir="auto"
                    data-label={label}
                    className={`min-w-0 wrap-break-word after:invisible after:block after:h-0 after:overflow-hidden
                                after:font-semibold after:content-[attr(data-label)] ${isSelected ? 'font-semibold' : ''}`}
                  >
                    <LocalisedText>{option.label}</LocalisedText>
                    {closed && isSelected && <span className="sr-only"> (your choice)</span>}
                  </span>
                </span>
                <PollResultBar count={count} mostVotes={mostVotes} />
                <span
                  className={`flex items-center justify-end gap-1.5 font-semibold tabular-nums ${
                    isSelected ? 'text-teal-700 dark:text-teal-300' : 'text-label'
                  }`}
                >
                  {/* Always laid out, so ticking a row doesn't widen the count
                      column and shorten every bar. */}
                  <span aria-hidden="true" className={isSelected ? undefined : 'invisible'}>
                    ✓
                  </span>
                  <span className="min-w-[2ch] text-right">
                    {count}
                    {closed && <span className="sr-only"> vote{count !== 1 ? 's' : ''}</span>}
                  </span>
                </span>
              </>
            );

            const showsNames = count > 0 && (closed || voteUnavailable === undefined);
            return (
              <Tooltip
                // Another once the poll closes, as another element takes the row's place.
                key={`${option.id} ${closed}`}
                content={showsNames ? <ReactorNames users={meeting.users} reactors={reactors} /> : null}
              >
                {(anchorProps) =>
                  closed ? (
                    <div
                      {...anchorProps}
                      role="listitem"
                      className={`${ROW} ${size} border-transparent ${isSelected ? SELECTED_TINT : ''}`}
                    >
                      {contents}
                    </div>
                  ) : (
                    <ActionButton
                      {...anchorProps}
                      look="custom"
                      onClick={() => handleReact(option.id, !isSelected)}
                      unavailable={voteUnavailable}
                      aria-label={`${label}: ${count}`}
                      aria-pressed={isSelected}
                      className={`${ROW} ${size} transition-colors cursor-pointer aria-disabled:cursor-not-allowed
                                  aria-disabled:opacity-50 ${isSelected ? SELECTED_ROW : UNSELECTED_ROW}`}
                    >
                      {contents}
                    </ActionButton>
                  )
                }
              </Tooltip>
            );
          })}
        </div>
      </ScrollPane>

      {hasFooter && (
        <div
          className={`flex shrink-0 items-center justify-end gap-2 border-t border-stone-200 py-3 dark:border-stone-700
                      ${paddingX}`}
        >
          {closed && <span className="mr-auto text-sm text-body">Kept in the Log</span>}
          {isChair && (
            <CopyButton getText={() => pollResultsAsText(poll)} look="neutral">
              Copy results
            </CopyButton>
          )}
          {closed ? (
            <a
              href="#log"
              onClick={(e) => {
                if (!justClosed) {
                  tabLinkClick('log', onOpenLog)(e);
                  return;
                }
                e.preventDefault();
                // As in ActionButton, the later clicks of a double click say nothing.
                if (e.detail <= 1) explain(e.currentTarget);
              }}
              aria-disabled={justClosed || undefined}
              // Presentation mode has no links between its tabs.
              className={`${buttonClasses('link')} presentation-hidden ml-1`}
            >
              Log <span aria-hidden="true">→</span>
            </a>
          ) : (
            <ActionButton onClick={() => socket?.emit('poll:stop')} unavailable={disconnected} look="danger">
              Close poll
            </ActionButton>
          )}
        </div>
      )}

      {logLinkHint}
      {closed && <ClosedPollCountdown countdown={countdown} paused={held} onEnd={onHide} />}
    </div>
  );
}

/** Who chose an option, for its tooltip: their names, with the mark of those who are premium. */
function ReactorNames({ users, reactors }: { users: Record<UserKey, User>; reactors: readonly UserKey[] }) {
  return reactors.map((key, i) => (
    <Fragment key={key}>
      {i > 0 && ', '}
      {/* `UserName` draws somebody unknown in a colour that is for the page, not for the dark bubble. */}
      {users[key] ? <UserName user={users[key]} markSize={spacing(4)} showOrganisation={false} /> : nameIn(users, key)}
    </Fragment>
  ));
}

/**
 * Puts a closed poll away once everyone has had time to read it, and pictures
 * how long they have left.
 */
function ClosedPollCountdown({
  countdown,
  paused,
  onEnd,
}: {
  countdown: Countdown;
  paused: boolean;
  onEnd: () => void;
}) {
  useCountdown(countdown, paused, onEnd);
  return <CountdownBar countdown={countdown} paused={paused} className="bg-teal-600 dark:bg-teal-400" />;
}
