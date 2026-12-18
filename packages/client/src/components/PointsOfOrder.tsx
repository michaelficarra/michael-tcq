/**
 * Points of order: problems with the meeting itself, which its chairs deal with
 * at once, whoever is speaking. They are above everything else that the meeting
 * shows, in red:
 *
 * - **The card** (`PointsOfOrderCard`) heads the Queue tab, above the now card,
 *   and both tabs that have a layout for a room while the meeting is presented.
 * - **The lines** (`PointOfOrderLines`) are above every other tab, over the
 *   speaker strip. Pressing one opens the Queue tab.
 * - **The same lines over the queue** (`PointOfOrderOverlay`) stand in for the
 *   card once it has scrolled away. Pressing one goes back up to it.
 *
 * Each point of order has 1 line wherever it is, oldest first: who raised it,
 * the reason, or typing dots while they write it, and its +1s. They write it
 * in that line, except on phones, where it is in a sheet (see
 * `PointsOfOrderContext`). The raiser can then edit it, or withdraw it. A chair
 * takes one down with Done once it has been dealt with, their own included.
 *
 * Once the meeting has concluded, only the chairs and whoever raised one are
 * sent it, and the card and the lines say so to them. They aren't drawn then
 * while the meeting is presented, as a room full of people would see them.
 *
 * The chairs, who have to deal with them at once, can't miss them: to them,
 * the card and the lines are solid red, the window's edges turn red, and the
 * browser tab says that one is up (see `PointOfOrderAlert`). None of that is drawn while
 * the meeting is presented, as the room would see it too.
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { PointOfOrder, User } from '@tcq/shared';
import { POINT_OF_ORDER_LABEL, userKey } from '@tcq/shared';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import { editorEntryOf, usePointsOfOrder } from '../contexts/PointsOfOrderContext.js';
import { useTabHidden } from '../contexts/TabDraftsContext.js';
import { subheadingType } from './ui/headingStyles.js';
import { RelativeTime } from '../lib/RelativeTime.js';
import { spacing } from '../lib/spacing.js';
import { nameIn } from '../lib/userNames.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ActionButton } from './ui/ActionButton.js';
import { EomSupport } from './EomSupport.js';
import { FlagIcon } from './icons.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { TopicEditor } from './TopicEditor.js';
import { TypingDots } from './TypingDots.js';
import { UserAvatar, UserName } from './UserBadge.js';

/** The most that are listed where they can't all be, before saying how many more there are. */
const MAX_LISTED = 3;

/**
 * Heights in CSS pixels, as the classes of `Line` and `MoreLine` set them. A
 * line is taller only while its reason is written in it, which it never is over
 * the queue.
 */
const LINE_HEIGHT_PX = 44;
const PHONE_LINE_HEIGHT_PX = 52;
const MORE_LINE_HEIGHT_PX = 32;

/** Said to everyone who sees a point of order once the meeting has concluded, so that its raiser knows who reads it. */
const CHAIRS_ONLY_NOTE = 'Only the chairs see this.';

/** How tall the lines for `count` points of order are, in CSS pixels. */
// eslint-disable-next-line react-refresh/only-export-components
export function pointOfOrderLinesHeight(count: number, phone: boolean): number {
  const listed = Math.min(count, MAX_LISTED) * (phone ? PHONE_LINE_HEIGHT_PX : LINE_HEIGHT_PX);
  return count > MAX_LISTED ? listed + MORE_LINE_HEIGHT_PX : listed;
}

/** The first few of `points`, with the viewer's own always among them, as they may be writing its reason there. */
function listedOf(points: readonly PointOfOrder[], user: User | null): readonly PointOfOrder[] {
  const first = points.slice(0, MAX_LISTED);
  const own = user ? points.find(({ userId }) => userId === userKey(user)) : undefined;
  return own && !first.includes(own) ? [...first.slice(0, -1), own] : first;
}

/** Says how many points of order aren't listed. */
const moreLabel = (count: number) => `${count} more ${count === 1 ? 'Point' : 'Points'} of Order`;

/** Heads the points of order, however they are shown. */
const headingOf = (count: number) => (count === 1 ? POINT_OF_ORDER_LABEL : `Points of Order · ${count}`);

/** The browser tab's icon while a point of order is up, in place of the one that index.html links. */
const ALERT_ICON = '/favicon-point-of-order.svg';

interface ActionsProps {
  point: PointOfOrder;
  /** Start writing the reason. */
  onEdit: () => void;
  /** Whether they are on solid red, as a chair sees them. */
  strong: boolean;
  tabIndex?: number;
}

/** What the viewer can do about a point of order, except +1 it. Nothing while they write its reason. */
function Actions({ point, onEdit, strong, tabIndex }: ActionsProps) {
  const { meeting, user } = useMeetingState();
  const isChair = useIsChair();
  const { writingId, takeDown, unavailable } = usePointsOfOrder();
  const isOwn = user !== null && point.userId === userKey(user);
  if (point.id === writingId || (!isOwn && !isChair)) return null;

  const look = strong ? 'on-urgent' : 'urgent';
  const button = { look, size: 'row', className: 'shrink-0', unavailable, tabIndex } as const;
  // Nobody has more than 1 up, so their name tells theirs from the rest.
  const whose = isOwn ? 'your' : `${nameIn(meeting?.users ?? {}, point.userId)}’s`;
  return (
    <span className="flex shrink-0 gap-2">
      {isOwn && (
        <ActionButton {...button} aria-label="Edit your Point of Order" onClick={onEdit}>
          Edit
        </ActionButton>
      )}
      <ActionButton
        {...button}
        aria-label={`${isChair ? 'Done with' : 'Withdraw'} ${whose} Point of Order`}
        title={isChair ? 'Take it down, now that it has been dealt with' : undefined}
        onClick={() => takeDown(point.id)}
      >
        {isChair ? 'Done' : 'Withdraw'}
      </ActionButton>
    </span>
  );
}

interface SupportProps {
  point: PointOfOrder;
  /** Whether nothing can be acted on, as while the meeting is presented. */
  readOnly: boolean;
  /** Whether they are on solid red, as a chair sees them. */
  strong?: boolean;
  countOnly?: boolean;
  tabIndex?: number;
  className?: string;
}

/**
 * The +1s on a point of order, once there is a reason to agree with. They give
 * way to the viewer's editor, but there is none while the meeting is presented.
 */
function Support({ point, readOnly, strong = false, ...props }: SupportProps) {
  const { meeting, user } = useMeetingState();
  const { writingId, support, atSupportLimit, unavailable } = usePointsOfOrder();
  if (!meeting || point.pending || (!readOnly && point.id === writingId)) return null;

  const viewerKey = user ? userKey(user) : null;
  const canSupport = !readOnly && viewerKey !== null && point.userId !== viewerKey;
  return (
    <EomSupport
      {...props}
      supporters={point.supporters}
      users={meeting.users}
      viewerKey={viewerKey}
      onToggle={canSupport ? (supported) => support(point.id, supported) : undefined}
      topic={plainDisplayText(point.reason)}
      noun="Point of Order"
      atSupportLimit={atSupportLimit}
      held={unavailable}
      avatarSize={spacing(4.5)}
      pressable={!readOnly}
      strongFill={strong}
    />
  );
}

/** The field for the viewer's own reason, where they write it in place. */
function ReasonEditor({ point, place }: { point: PointOfOrder; place: 'card' | 'line' }) {
  const { finishWriting, cancelWriting } = usePointsOfOrder();
  return <TopicEditor entry={editorEntryOf(point)} place={place} onSaved={finishWriting} onCancel={cancelWriting} />;
}

/** In place of a reason that its raiser is still writing. */
function WritingDots({ point }: { point: PointOfOrder }) {
  return <TypingDots label="Writing the reason" disconnected={point.disconnected} />;
}

/**
 * Cuts each reason short while the meeting is presented, by how many points of
 * order are listed, as the room has to see who is speaking, and who is next,
 * below them all. From 2 up, each also shares its line with whoever raised it
 * (see `CardRow`). What is below them is cut to fit too (see
 * `PRESENTED_TOPIC_LINES` in NowCard).
 */
const PRESENTED_REASON_LINES = ['line-clamp-2', 'line-clamp-1', 'line-clamp-1'];

/** Something else about a point of order, after a dot. */
function Detail({ className, children }: { className: string; children: ReactNode }) {
  return (
    <span className={`text-xs ${className}`}>
      <span aria-hidden="true" className="mr-1.5 text-stone-400 dark:text-stone-500">
        ·
      </span>
      {children}
    </span>
  );
}

const CARD_DETAIL = 'ml-1.5 text-body';

interface CardRowProps {
  point: PointOfOrder;
  /** How many points of order are listed, if the meeting is being presented. */
  presentedAmong?: number;
  /** Whether the card is solid red, as a chair sees it. */
  strong: boolean;
}

/** A point of order in the card, with its reason in full unless the meeting is being presented. */
function CardRow({ point, presentedAmong, strong }: CardRowProps) {
  const presenting = presentedAmong !== undefined;
  const { meeting, user } = useMeetingState();
  const { chairsOnly, writingId, writesInSheet, write, holdWhatMoved } = usePointsOfOrder();
  const rowRef = useRef<HTMLLIElement>(null);

  // A reason takes up as many lines as it needs, so writing or rewording one
  // can move everything below the card, as raising one does.
  const drawnRef = useRef<{ reason: string; height: number }>(null);
  const isOwn = user !== null && point.userId === userKey(user);
  useLayoutEffect(() => {
    const height = rowRef.current?.offsetHeight ?? 0;
    const drawn = drawnRef.current;
    drawnRef.current = { reason: point.reason, height };
    if (drawn && drawn.reason !== point.reason && drawn.height !== height && !isOwn) holdWhatMoved();
  });

  if (!meeting) return null;
  const raiser = meeting.users[point.userId];
  const writing = !presenting && point.id === writingId && !writesInSheet;
  // All on 1 line, its raiser first, as in the lines above the other tabs. A phone
  // held upright is too narrow for that, but has the height to do without it.
  const onOneLine = presentedAmong !== undefined && presentedAmong > 1;
  return (
    // The buttons go below the reason where they would leave it too narrow.
    <li
      ref={rowRef}
      data-focus-home=""
      className={`flex flex-wrap items-center gap-x-3 gap-y-2 py-2 first:pt-1 last:pb-0 ${
        onOneLine ? 'sm:pt-1 sm:pb-1 sm:last:pb-0' : ''
      }`}
    >
      <div className={`min-w-0 flex-1 basis-56 ${onOneLine ? 'sm:flex sm:items-center' : ''}`}>
        {writing ? (
          <ReasonEditor point={point} place="card" />
        ) : (
          <p
            className={`text-base font-medium wrap-anywhere text-red-950 sm:text-lg/6 dark:text-red-50 ${
              presentedAmong !== undefined ? PRESENTED_REASON_LINES[presentedAmong - 1] : ''
            } ${onOneLine ? 'sm:order-1 sm:ml-2.5 sm:font-normal sm:break-all' : ''}`}
          >
            {point.pending ? <WritingDots point={point} /> : <InlineMarkdown>{point.reason}</InlineMarkdown>}
          </p>
        )}
        <div
          className={`flex flex-wrap items-center text-sm text-label ${writing ? 'mt-2' : 'mt-0.5'} ${
            // Its parts go either side of the reason.
            onOneLine ? 'sm:contents' : ''
          }`}
        >
          <UserAvatar user={raiser} size={spacing(4)} className={onOneLine ? 'sm:size-5!' : ''} />
          <UserName
            user={raiser}
            markSize={spacing(4)}
            showOrganisation={!onOneLine}
            cutShort={onOneLine}
            className={`ml-1.5 ${
              onOneLine
                ? 'sm:max-w-[40%] sm:shrink-0 sm:text-lg/6 sm:font-semibold sm:text-red-950 sm:dark:text-red-50'
                : ''
            }`}
            organisationClassName="text-body max-sm:hidden"
          />
          <Support
            point={point}
            readOnly={presenting}
            strong={strong}
            className={`ml-1.5 ${onOneLine ? 'sm:order-2 sm:shrink-0' : ''}`}
          />
          <Detail className={`${CARD_DETAIL} ${onOneLine ? 'sm:order-2 sm:shrink-0' : ''}`}>
            <RelativeTime timestamp={point.raisedAt} />
          </Detail>
          {chairsOnly && <Detail className={CARD_DETAIL}>{CHAIRS_ONLY_NOTE}</Detail>}
        </div>
      </div>
      {!presenting && <Actions point={point} onEdit={write} strong={strong} />}
    </li>
  );
}

/**
 * The card, listing every point of order, however many there are. It is first in
 * the Queue tab, and scrolls away with the rest of it.
 *
 * While the meeting is presented, it has nothing to act on, and lists only as
 * many as leave room for the tab it is on. Its measurements are on the spacing
 * scale, as the stage scales that but not lengths in pixels.
 */
export function PointsOfOrderCard({ presenting = false }: { presenting?: boolean }) {
  const { meeting, user } = useMeetingState();
  const { points, chairsOnly, writingId, writesInSheet } = usePointsOfOrder();
  const isChair = useIsChair();
  // A hidden tab can still be rendered, and the field is wherever is in sight.
  const tabHidden = useTabHidden();
  const headingId = useId();
  if (!meeting || points.length === 0 || (presenting ? chairsOnly : tabHidden)) return null;

  const listed = presenting ? listedOf(points, user) : points;
  // Not while the viewer writes a reason in it, as the form is drawn for the page.
  const writingHere = writingId !== null && !writesInSheet && listed.some(({ id }) => id === writingId);
  const strong = isChair && !presenting && !writingHere;
  return (
    <section
      aria-labelledby={headingId}
      data-points-of-order
      className={`shrink-0 rounded-card border px-4 pt-2.5 pb-3 shadow-sm ${
        strong ? 'on-urgent-strong border-red-800 bg-urgent-strong' : 'border-red-300 bg-urgent dark:border-red-800'
      }`}
    >
      <h2
        id={headingId}
        className={`flex items-center gap-1.5 text-red-700 select-none dark:text-red-400 ${subheadingType}`}
      >
        <FlagIcon className="h-3.5 w-3.5" />
        {headingOf(points.length)}
      </h2>
      <ul
        className={`divide-y ${
          strong ? 'divide-red-400 contrast-more:divide-on-accent' : 'divide-red-200 dark:divide-red-900'
        }`}
      >
        {listed.map((point) => (
          <CardRow
            key={point.id}
            point={point}
            presentedAmong={presenting ? listed.length : undefined}
            strong={strong}
          />
        ))}
        {listed.length < points.length && (
          <li className="pt-2 text-sm text-red-900 dark:text-red-200">{moreLabel(points.length - listed.length)}</li>
        )}
      </ul>
    </section>
  );
}

/** What every line has: its place in the list, in line with the page below, and its red edge. */
const LINE_CLASSES = 'left-edge-red-600 flex gap-2.5 border-b px-page text-sm dark:left-edge-red-500';

/** The colours of a line, tinted, or, as a chair sees it, solid red, and of a line that can be pressed. */
const LINE_SKINS = {
  tint: {
    colours: 'border-red-300 bg-urgent text-red-950 dark:border-red-900 dark:text-red-100',
    pressable: 'hover:bg-urgent-hover',
  },
  strong: {
    colours: 'on-urgent-strong border-red-800 bg-urgent-strong',
    pressable: 'hover:bg-urgent-strong-hover',
  },
};

interface LineProps {
  point: PointOfOrder;
  /** Draw it for a phone's width, with the +1s counted and the reason on 2 lines if it needs them. */
  phone: boolean;
  /** Whether it is solid red, as a chair sees it, unless they are writing its reason in it. */
  strong: boolean;
  readOnly?: boolean;
  /** Draw the field for the reason in the line, which grows to fit it, while the viewer is writing it. */
  editable?: boolean;
  onEdit?: () => void;
  /** Given to whatever can be pressed. */
  tabIndex?: number;
  /** Does what pressing the line, rather than a button on it, does. */
  onPress?: (e: MouseEvent<HTMLElement>) => void;
  /** At the end of the line. */
  children?: ReactNode;
}

function Line({
  point,
  phone,
  strong: strongUnlessWriting,
  readOnly = false,
  editable = false,
  onEdit = () => {},
  tabIndex,
  onPress,
  children,
}: LineProps) {
  const { meeting } = useMeetingState();
  const { chairsOnly, writingId, writesInSheet } = usePointsOfOrder();
  if (!meeting) return null;
  const raiser = meeting.users[point.userId];
  const writing = editable && point.id === writingId && !writesInSheet;
  // The form is drawn for the page.
  const strong = strongUnlessWriting && !writing;
  const skin = LINE_SKINS[strong ? 'strong' : 'tint'];
  const reason = point.pending ? <WritingDots point={point} /> : plainDisplayText(point.reason);

  return (
    <li
      data-focus-home=""
      onClick={writing ? undefined : onPress}
      className={`${LINE_CLASSES} ${skin.colours} ${
        // The padding keeps the raiser's name where it was as the field opens.
        writing ? 'items-start py-3' : 'h-11 items-center max-sm:h-13'
      } ${
        onPress && !writing
          ? `cursor-pointer transition-colors select-none ${skin.pressable} has-[>a:focus-visible]:focus-ring
             has-[>a:focus-visible]:-outline-offset-2`
          : ''
      }`}
    >
      <FlagIcon className={`h-4 w-4 shrink-0 text-red-700 dark:text-red-400 ${writing ? 'mt-0.5' : ''}`} />
      {phone ? (
        <span className="line-clamp-2 min-w-0 flex-1 leading-snug wrap-anywhere">
          <UserName user={raiser} markSize={16} showOrganisation={false} className="mr-1.5 font-semibold" />
          <bdi>{reason}</bdi>
        </span>
      ) : (
        <>
          <span aria-hidden="true" className="shrink-0 font-semibold text-red-700 @max-2xl:hidden dark:text-red-400">
            {POINT_OF_ORDER_LABEL}
          </span>
          <span className={`flex min-w-0 flex-1 gap-2 ${writing ? 'items-start' : 'items-center'}`}>
            <UserAvatar user={raiser} size={20} />
            <UserName
              user={raiser}
              markSize={16}
              showOrganisation={false}
              cutShort
              className="max-w-[40%] shrink-0 font-semibold"
            />
            {writing ? (
              // Level with the name, which is shorter than the field.
              <span className="-my-1.25 flex min-w-0 flex-1">
                <ReasonEditor point={point} place="line" />
              </span>
            ) : (
              <>
                <bdi className="min-w-0 truncate">{reason}</bdi>
                <Support point={point} readOnly={readOnly} strong={strong} tabIndex={tabIndex} className="shrink-0" />
                {/* It gives way to the reason, as the footer says who will see one too. */}
                {chairsOnly && (
                  <Detail className="shrink-0 text-red-800 @max-5xl:hidden dark:text-red-200">
                    {CHAIRS_ONLY_NOTE}
                  </Detail>
                )}
              </>
            )}
          </span>
          {!writing && (
            <span className="shrink-0 text-xs text-red-800 @max-3xl:hidden dark:text-red-200">
              <RelativeTime timestamp={point.raisedAt} />
            </span>
          )}
        </>
      )}
      {phone && (
        <Support point={point} readOnly={readOnly} strong={strong} countOnly tabIndex={tabIndex} className="shrink-0" />
      )}
      {!readOnly && <Actions point={point} onEdit={onEdit} strong={strong} tabIndex={tabIndex} />}
      {!writing && children}
    </li>
  );
}

interface MoreLineProps {
  /** Whether it is solid red, as the lines above it are. */
  strong: boolean;
  onPress?: () => void;
  children: ReactNode;
}

/** Below the last line, how many more points of order there are. */
function MoreLine({ strong, onPress, children }: MoreLineProps) {
  return (
    <li
      onClick={onPress}
      className={`${LINE_CLASSES} ${LINE_SKINS[strong ? 'strong' : 'tint'].colours} h-8 items-center ${
        onPress ? 'cursor-pointer select-none' : ''
      }`}
    >
      {children}
    </li>
  );
}

/** Follows the line's link, wherever else on it was pressed, leaving its buttons their own presses. */
function followLink(e: MouseEvent<HTMLElement>) {
  if ((e.target as Element).closest('a, button')) return;
  e.currentTarget.querySelector('a')?.click();
}

interface PointOfOrderLinesProps {
  phone: boolean;
  /** Whether the meeting is being presented, with nothing to act on, and nowhere to go. */
  presenting: boolean;
}

/**
 * The lines above every tab but Queue, as rows of the page. Each ends in a link
 * to the Queue tab, which MeetingPage follows on `hashchange`, and which
 * pressing the line anywhere else follows too. A phone has no room to show it,
 * so there it is only for assistive technology and the keyboard.
 *
 * A press on the line is answered even just after somebody else's point of
 * order has gone up or down, when its buttons are held: going to read one that
 * has just arrived is what the line is for.
 */
export function PointOfOrderLines({ phone, presenting }: PointOfOrderLinesProps) {
  const { meeting, user } = useMeetingState();
  const { points, chairsOnly, write } = usePointsOfOrder();
  const isChair = useIsChair();
  if (!meeting || points.length === 0 || (presenting && chairsOnly)) return null;

  const listed = listedOf(points, user);
  const unlisted = points.length - listed.length;
  const strong = isChair && !presenting;
  return (
    <section aria-label={headingOf(points.length)} className="@container">
      <ul>
        {listed.map((point) => (
          <Line
            key={point.id}
            point={point}
            phone={phone}
            strong={strong}
            readOnly={presenting}
            editable={!presenting}
            onEdit={write}
            onPress={presenting ? undefined : followLink}
          >
            {!presenting && (
              <a
                href="#queue"
                className="shrink-0 font-medium text-teal-700 contrast-underline
                           focus-visible:outline-none max-sm:sr-only dark:text-teal-400"
              >
                Queue
                <span className="sr-only">, for {nameIn(meeting.users, point.userId)}’s Point of Order</span>{' '}
                <span aria-hidden="true">→</span>
              </a>
            )}
          </Line>
        ))}
        {unlisted > 0 && (
          <MoreLine strong={strong}>
            {presenting ? (
              moreLabel(unlisted)
            ) : (
              <a href="#queue" className="font-medium hover:underline contrast-underline">
                {moreLabel(unlisted)}
              </a>
            )}
          </MoreLine>
        )}
      </ul>
    </section>
  );
}

interface PointOfOrderOverlayProps {
  phone: boolean;
  /** Scroll the Queue tab back up to the card. */
  onShowCard: () => void;
}

/**
 * The lines over the top of the queue. QueuePanel shows them once the card has
 * scrolled away, in an element that hides them from assistive technology, which
 * has the card. Their buttons are out of the tab order for the same reason,
 * and don't take the focus as they are pressed.
 *
 * The reason isn't written here, as scrolling back up would take the field
 * away. Edit goes to the card's.
 */
export function PointOfOrderOverlay({ phone, onShowCard }: PointOfOrderOverlayProps) {
  const { user } = useMeetingState();
  const { points, write } = usePointsOfOrder();
  const strong = useIsChair();
  const listed = listedOf(points, user);
  const unlisted = points.length - listed.length;

  /** Goes to the card, unless a button was pressed. */
  const pressLine = (e: MouseEvent<HTMLElement>) => {
    if (!(e.target as Element).closest('button')) onShowCard();
  };
  return (
    <ul data-points-of-order-overlay onMouseDown={(e) => e.preventDefault()} className="@container">
      {listed.map((point) => (
        <Line
          key={point.id}
          point={point}
          phone={phone}
          strong={strong}
          tabIndex={-1}
          onEdit={() => {
            onShowCard();
            write();
          }}
          onPress={pressLine}
        />
      ))}
      {unlisted > 0 && (
        <MoreLine strong={strong} onPress={onShowCard}>
          {moreLabel(unlisted)}
        </MoreLine>
      )}
    </ul>
  );
}

/**
 * Tells screen readers of somebody else's point of order as it is raised, and
 * again once its reason is written or reworded, whichever tab is open. Always
 * render it, as a live region announces only what changes in it.
 */
export function PointOfOrderStatus() {
  const { meeting, user } = useMeetingState();
  const { points } = usePointsOfOrder();

  // What was last announced, until that point of order goes. Adjusted while
  // rendering.
  const [last, setLast] = useState<{ points: readonly PointOfOrder[]; announcedId?: string }>({ points });
  if (points !== last.points) {
    const news = points.findLast((point) => {
      if (user && point.userId === userKey(user)) return false;
      const before = last.points.find(({ id }) => id === point.id);
      return before === undefined || before.pending !== point.pending || before.reason !== point.reason;
    });
    setLast({ points, announcedId: news?.id ?? last.announcedId });
  }

  const announced = points.find(({ id }) => id === last.announcedId);
  let text;
  if (meeting && announced) {
    const raiser = nameIn(meeting.users, announced.userId);
    text = announced.pending
      ? `${raiser} has raised a Point of Order`
      : `Point of Order from ${raiser}: ${plainDisplayText(announced.reason)}`;
  }
  return (
    <p role="status" data-point-of-order-status className="sr-only">
      {text}
    </p>
  );
}

/**
 * What tells a chair that a point of order is up, wherever they are looking,
 * for as long as any is: a red glow around the whole window, which is a border
 * in the high contrast themes (see `.tcq-point-of-order-glow` in index.css),
 * and the browser tab's title and icon, for when they are in another tab.
 * Render it only while the meeting isn't presented, as the room would see it.
 *
 * The title starts with what heads the card, and goes back to what it was
 * once the last point of order is taken down, as does the icon.
 */
export function PointOfOrderAlert() {
  const isChair = useIsChair();
  const { points } = usePointsOfOrder();
  const alerting = isChair && points.length > 0;
  const heading = headingOf(points.length);

  useEffect(() => {
    if (!alerting) return;
    const icon = document.querySelector<HTMLLinkElement>('link[rel~="icon"]');
    const title = document.title;
    const href = icon?.getAttribute('href');
    document.title = `${heading} · ${title}`;
    icon?.setAttribute('href', ALERT_ICON);
    return () => {
      document.title = title;
      if (href) icon?.setAttribute('href', href);
    };
  }, [alerting, heading]);

  if (!alerting) return null;
  return (
    <div
      aria-hidden="true"
      data-point-of-order-glow=""
      className="tcq-point-of-order-glow pointer-events-none fixed inset-0 z-60 print:hidden"
    />
  );
}
