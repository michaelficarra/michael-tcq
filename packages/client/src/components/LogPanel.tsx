/**
 * Log tab panel: the meeting's minutes.
 *
 * Each agenda item is a section, headed by the item's number (as the agenda
 * numbers it now), its name, and the clock times it ran between, with the date
 * if the minutes cover more than 1 day. Its conclusion follows as a callout,
 * which chairs and the item's presenters can correct (see `LogConclusion`), then
 * what happened during the item, oldest first, as minutes read: each topic
 * discussed, with the replies and clarifying questions it drew nested under it,
 * each poll run, with its results, and each Next speaker that a chair undid. Last
 * is the queue that the item left behind, if any, which chairs can add to the
 * current one. Sections are grouped under the agenda's sessions, rather than by
 * day, as a session can span midnight for some participants and not for others.
 *
 * The newest section is first until the meeting concludes (see `LogOrder`). Then
 * the oldest is, below a notice that says when the meeting ran, and when it will
 * be deleted.
 *
 * Printed, the minutes have a title (see `PrintedTitle`) in place of that notice,
 * and leave out what only a screen has a use for. A section that doesn't fit on
 * what is left of a page starts on the next, and only one longer than a page is
 * split, between its turns.
 *
 * Except in presentation mode, a contents list links to every section and marks
 * the one being read. In a wide window it is beside the minutes, and otherwise in
 * a dialog that a button above them opens, which on phones is a sheet (see
 * `ContentsSheet`). A section's element ID is its URL fragment, so
 * `#log/<agenda item id>` opens the Log tab at that item, as the Agenda tab's
 * links do.
 *
 * `lib/logSections.ts` works out the sections from the log, and
 * `lib/logMarkdown.ts` writes the log out in full, oldest first, for Export.
 */

import { Fragment, memo, useEffect, useId, useMemo, useState } from 'react';
import type {
  LogEntry,
  MeetingState,
  NextSpeakerUndoneLog,
  PollRanLog,
  QueueEntryType,
  TopicSpeaker,
  User,
} from '@tcq/shared';
import {
  MEETING_EXPIRY_MS,
  QUEUE_ENTRY_LABELS,
  introductionTopic,
  mayEditConclusion,
  meetingConcluded,
  meetingNotRunningReason,
  userKey,
} from '@tcq/shared';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import { useTabHidden } from '../contexts/TabDraftsContext.js';
import { useToast } from '../contexts/ToastContext.js';
import type { LogStatus } from '../hooks/useMeetingLog.js';
import { useCurrentSection } from '../hooks/useCurrentSection.js';
import { useDeferredDraw } from '../hooks/useDeferredDraw.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { QUEUE_BEING_RESTORED, useRestoreQueue } from '../hooks/useRestoreQueue.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { sectionHeading } from './ui/headingStyles.js';
import { IDLE_STATUS_HEADINGS } from '../lib/idleStatus.js';
import { exportLog } from '../lib/logMarkdown.js';
import type { LogGroup, LogOrder, LogSection, SectionEvent } from '../lib/logSections.js';
import {
  LOG_SECTION_ID_PREFIX,
  buildLogSections,
  groupSectionsBySession,
  isUnwritten,
  logSectionIds,
  sectionStartTime,
  spansDays,
  withCurrentItem,
} from '../lib/logSections.js';
import { useCoarseNow } from '../lib/clock.js';
import { choicesAllowed } from '../lib/poll.js';
import { parseRestoreText, queueLineParts } from '../lib/queueText.js';
import { formatDateRange, formatDuration, formatLongDate, isSameDay, timeZoneName } from '../lib/timeFormat.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ActionButton } from './ui/ActionButton.js';
import { ClockTime } from './ClockTime.js';
import { CONTENTS_MEDIA_QUERY, ContentsGroup, ContentsLink, ContentsList, ContentsNow } from './ContentsList.js';
import { ContentsSheet } from './ContentsSheet.js';
import { CopyButton } from './ui/CopyButton.js';
import { emptyText } from './ui/textStyles.js';
import { CountUpTimer } from './CountUpTimer.js';
import { EomPill } from './EomPill.js';
import { EomSupport } from './EomSupport.js';
import { ExportButton } from './ExportButton.js';
import { ENTRY_TYPE_STYLES } from './entryTypes.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { KeepSectionInPlace } from './KeepSectionInPlace.js';
import { LocalisedText } from './LocalisedText.js';
import { LogConclusion } from './LogConclusion.js';
import { NowChip } from './NowChip.js';
import { PollResultBar } from './PollResultBar.js';
import { TypingDots } from './TypingDots.js';
import { UserBadge } from './UserBadge.js';

/**
 * The labels for the types of turn the log records. A topic was new when it
 * was raised; in the minutes it's simply the topic.
 */
const TURN_LABELS: Record<QueueEntryType, string> = { ...QUEUE_ENTRY_LABELS, topic: 'Topic' };

/** Muted text for times, durations, and other annotations. */
const MUTED = 'text-body';

/**
 * Text for what is still running: the current item's times and the current
 * speaker's timer. Teal, as the now card marks progress, so it doesn't read
 * as the red of a warning.
 */
const LIVE = 'font-medium text-teal-700 dark:text-teal-400';

/** The heading of the items above the agenda's first session (see `LogGroup`). */
const BEFORE_SESSIONS_HEADING = 'Before the first session';

/** The headings of sections that aren't an agenda item (see `LogSection`). */
const GAP_HEADINGS = {
  before: 'Before the first agenda item',
  between: 'Between agenda items',
} as const;

// -- Session headings --

/** The heading over a group of sections, unless the agenda has no sessions to tell apart. */
function GroupHeading({ group }: { group: LogGroup }) {
  if (group.place === undefined) return null;
  return (
    <h2 className={sectionHeading}>
      {group.place === 'before-sessions' ? (
        BEFORE_SESSIONS_HEADING
      ) : (
        <InlineMarkdown>{group.place.name}</InlineMarkdown>
      )}
    </h2>
  );
}

// -- Section headings --

/** The name of a section's agenda item, as logged, or undefined for one that isn't an item's. */
function sectionItemName(section: LogSection): string | undefined {
  return section.started?.itemName ?? section.finished?.itemName;
}

/** The number of a section's item on the agenda, unless it has left the agenda or isn't an item's. */
function sectionItemNumber(section: LogSection, itemNumbers: ReadonlyMap<string, number>): number | undefined {
  const itemId = section.started?.itemId;
  return itemId === undefined ? undefined : itemNumbers.get(itemId);
}

/**
 * When a section's stretch of the meeting ran. A finished item gives its
 * start and end times and how long it took. The running item runs until
 * now, counting up. Anything else gives only when it started: a gap between
 * items, or an item still open in a log that is behind the meeting.
 *
 * `withDate` puts the date first. The end has its own only when it is on a
 * later day.
 */
function SectionTimes({ section, withDate }: { section: LogSection; withDate: boolean }) {
  const start = sectionStartTime(section);
  const { live, finished } = section;
  if (live) return <LiveSectionTimes start={start} withDate={withDate} />;
  return (
    <p className={`text-sm tabular-nums ${MUTED}`}>
      <ClockTime iso={start} withDate={withDate} />
      {finished && (
        <>
          {/* Each time stays on 1 line, so without this, browsers don't break
              the line between them, and 2 dates are too long for a phone. */}
          –<wbr />
          <ClockTime iso={finished.timestamp} withDate={!isSameDay(start, finished.timestamp)} /> ·{' '}
          {formatDuration(finished.duration, 'narrow')}
        </>
      )}
    </p>
  );
}

function LiveSectionTimes({ start, withDate }: { start: string; withDate: boolean }) {
  // The elapsed time is shown in whole minutes once past the first, so the
  // 15-second clock is fine enough.
  const now = useCoarseNow();
  return (
    <p className={`text-sm tabular-nums ${LIVE}`}>
      <ClockTime iso={start} withDate={withDate} />
      –now · {formatDuration(now - Date.parse(start), 'narrow')}
    </p>
  );
}

// -- A logged speaker's +1s --

/**
 * The +1s an EOM speaker's entry had when it was advanced, after their
 * name. Read-only, and in the order they were given: the log is a record,
 * so it doesn't single out the viewer.
 */
function LoggedSupport({ speaker, users }: { speaker: TopicSpeaker; users: Record<string, User> }) {
  if (!speaker.eom) return null;
  return <EomSupport supporters={speaker.supporters} users={users} viewerKey={null} />;
}

// -- Topic groups --

interface TurnRowProps {
  speaker: TopicSpeaker;
  users: Record<string, User>;
  /**
   * Whether this is the opening turn the item's first presenter is given
   * when it starts. Its topic only restates the item's name, which heads
   * the section, so it's shown as the item's introduction instead.
   */
  introduction: boolean;
  /** Whether the speaker still has the floor. */
  live: boolean;
  /** Whether they have yet to save what it's about, so that its topic is only a stand-in. */
  composing: boolean;
  /** Whether they are disconnected while they do. */
  disconnected: boolean;
}

/**
 * One turn on the floor. As in the queue, what it was about comes first, and
 * who spoke goes beneath, so that the topics start in line however long the
 * names are. The turn's type leads its topic, as no heading groups the turns
 * by type here, and how long it lasted is at the end of the first line.
 */
function TurnRow({ speaker, users, introduction, live, composing, disconnected }: TurnRowProps) {
  return (
    <div className="flex min-w-0 flex-1 break-inside-avoid items-baseline gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-sm text-title">
          {introduction ? (
            'Introduction'
          ) : (
            <>
              <span className={`font-semibold ${ENTRY_TYPE_STYLES[speaker.type].text}`}>
                {TURN_LABELS[speaker.type]}
                {/* For screen readers: on screen, weight and colour set the type apart. */}
                <span className="sr-only">:</span>
              </span>{' '}
              {speaker.eom && <EomPill className="mr-1.5" />}
              {composing ? (
                <TypingDots disconnected={disconnected} />
              ) : isUnwritten(speaker) ? (
                <span className={MUTED}>not written down</span>
              ) : (
                <InlineMarkdown>{speaker.topic}</InlineMarkdown>
              )}
            </>
          )}
        </p>
        <div className={`mt-0.5 flex flex-wrap items-center gap-x-2 text-caption ${MUTED}`}>
          <UserBadge user={users[speaker.userId]} size={20} />
          <LoggedSupport speaker={speaker} users={users} />
        </div>
      </div>
      {live ? (
        <CountUpTimer since={speaker.startTime} className={`shrink-0 text-xs ${LIVE}`} />
      ) : (
        speaker.duration !== undefined && (
          <span className={`shrink-0 text-xs tabular-nums ${MUTED}`}>{formatDuration(speaker.duration, 'narrow')}</span>
        )
      )}
    </div>
  );
}

/**
 * A topic and the responses it drew: the first speaker's turn, then each
 * reply or clarifying question nested below it, in the order they spoke.
 */
function TopicGroup({
  event,
  itemName,
  users,
}: {
  event: SectionEvent & { kind: 'topic' };
  itemName: string | undefined;
  users: Record<string, User>;
}) {
  const [first, ...responses] = event.speakers;
  if (!first) return null;
  // Only the current group's last speaker can still have the floor.
  const floorOf = (speaker: TopicSpeaker) => {
    const live = event.ongoing && speaker.duration === undefined;
    return { live, composing: live && event.composing, disconnected: live && event.disconnected };
  };

  return (
    <li>
      <TurnRow
        speaker={first}
        users={users}
        introduction={itemName !== undefined && first.topic === introductionTopic(itemName)}
        {...floorOf(first)}
      />
      {responses.length > 0 && (
        <ol className="mt-2 space-y-2">
          {responses.map((speaker, i) => (
            <li key={i} className="flex gap-2 pl-1">
              <span aria-hidden="true" className="text-sm text-stone-400 dark:text-stone-500">
                ↳
              </span>
              <TurnRow speaker={speaker} users={users} introduction={false} {...floorOf(speaker)} />
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

// -- Polls --

/**
 * A poll's results as a card: its topic, how many voted, and how many options
 * each could choose, then a row per option with a bar for its count (see
 * `PollResultBar`).
 */
function PollResults({ entry, users }: { entry: PollRanLog; users: Record<string, User> }) {
  const mostVotes = Math.max(0, ...entry.results.map((result) => result.count));
  return (
    <li className="break-inside-avoid rounded-card border border-stone-200 bg-white p-3 dark:border-stone-700 dark:bg-stone-900">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="min-w-0 text-sm font-semibold text-title">
          {entry.topic ? (
            <>
              <span className={MUTED}>Poll:</span> <InlineMarkdown>{entry.topic}</InlineMarkdown>
            </>
          ) : (
            'Poll'
          )}
        </p>
        <span className={`shrink-0 text-xs ${MUTED}`}>
          {entry.totalVoters} voted
          {entry.multiSelect !== undefined && ` · ${choicesAllowed(entry.multiSelect)}`}
        </span>
      </div>
      {entry.requesterId && (
        <p className={`mt-1 text-xs ${MUTED}`}>
          requested by <UserBadge user={users[entry.requesterId]} size={16} className="ml-1" />
        </p>
      )}
      {/* The rows share one grid, so the bars all start where the longest
          label ends, which is at most 60% of the way across the card. */}
      <ul className="mt-2 grid grid-cols-[fit-content(60%)_1fr_auto] items-center gap-x-3 gap-y-1">
        {entry.results.map((result, i) => (
          <li key={i} className="col-span-full grid grid-cols-subgrid items-center text-sm text-label">
            <span className="flex gap-1.5">
              <span className="shrink-0">{result.emoji}</span>{' '}
              <span dir="auto" className="min-w-0 wrap-break-word">
                <LocalisedText>{result.label}</LocalisedText>
              </span>
            </span>
            <PollResultBar count={result.count} mostVotes={mostVotes} />
            <span className="min-w-8 text-right tabular-nums">
              {result.count}
              <span className="sr-only"> vote{result.count !== 1 ? 's' : ''}</span>
            </span>
          </li>
        ))}
      </ul>
    </li>
  );
}

// -- Undone advancements --

/**
 * Says that a chair undid Next speaker, which explains the turn before this,
 * cut short, and the one after, by somebody who had already been speaking.
 */
function UndoNote({ entry, users }: { entry: NextSpeakerUndoneLog; users: Record<string, User> }) {
  return (
    <li className={`text-xs ${MUTED}`}>
      Next speaker undone by <UserBadge user={users[entry.chairId]} size={16} className="ml-1" />
    </li>
  );
}

// -- Sections --

interface LogSectionViewProps {
  section: LogSection;
  /** The section's element ID, and so its URL fragment. */
  id: string;
  /** See `sectionItemNumber`. */
  itemNumber: number | undefined;
  /** Whether its times need their date (see `spansDays`). */
  withDate: boolean;
  users: Record<string, User>;
  /** Whether the viewer chairs the meeting, and so has controls for the queue that the item left. */
  isChair: boolean;
  /** Whether the viewer may change the item's conclusion (see `mayEditConclusion`). */
  canEditConclusion: boolean;
  presenting: boolean;
  /** Whether it is the first of its group, beneath the group's heading. */
  headsGroup: boolean;
}

/**
 * A section of the minutes: its heading and times, the item's conclusion,
 * what happened during it, and the queue that was left when it finished.
 *
 * Memoised, as the log of a long meeting takes a while to render, and the
 * meeting's state changes with every vote and queue entry.
 */
const LogSectionView = memo(function LogSectionView({
  section,
  id,
  itemNumber,
  withDate,
  users,
  isChair,
  canEditConclusion,
  presenting,
  headsGroup,
}: LogSectionViewProps) {
  const headingId = useId();
  const itemName = sectionItemName(section);
  const remainingQueue = section.finished?.remainingQueue;

  return (
    <section
      id={id}
      data-contents-section={id}
      // Takes focus from a link to the section, so that reading and tabbing
      // carry on from there. It isn't a control, so it draws no focus ring.
      tabIndex={-1}
      aria-labelledby={headingId}
      // Once a link has scrolled to this, it is as far from the top as the start
      // of a page is, with the section before it out of view. The first of a
      // group leaves its session's heading in view above it.
      className={`break-inside-avoid outline-none ${
        headsGroup ? 'scroll-mt-[calc(var(--spacing-page)+9*var(--spacing))]' : 'scroll-mt-page'
      }`}
    >
      <div className="flex flex-wrap break-after-avoid items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id={headingId} className="min-w-0 font-semibold text-strong">
          {section.kind !== 'item' ? (
            GAP_HEADINGS[section.kind]
          ) : (
            <>
              {itemNumber !== undefined && (
                <>
                  <span className="font-normal tabular-nums text-stone-500 dark:text-stone-400">
                    <span className="sr-only">Item </span>
                    {itemNumber}
                  </span>
                  <span aria-hidden="true" className="mx-1.5 font-normal text-stone-400 dark:text-stone-500">
                    ·
                  </span>
                </>
              )}
              <InlineMarkdown>{itemName ?? ''}</InlineMarkdown>
              {/* Raised by 0.1em to centre it on the heading's capitals, as
                  `EomPill` is beside a topic. */}
              {section.live && <NowChip className="ml-2 align-[0.1em]" />}
            </>
          )}
        </h3>
        <SectionTimes section={section} withDate={withDate} />
      </div>

      {section.conclusions.length > 0 && (
        <LogConclusion
          versions={section.conclusions}
          users={users}
          canEdit={canEditConclusion}
          presenting={presenting}
          headingId={headingId}
          item={plainDisplayText(itemName ?? '')}
        />
      )}

      {section.events.length > 0 && (
        <ol className="mt-3 space-y-3">
          {section.events.map((event) => {
            switch (event.kind) {
              case 'topic':
                return <TopicGroup key={event.key} event={event} itemName={itemName} users={users} />;
              case 'poll':
                return <PollResults key={event.key} entry={event.entry} users={users} />;
              case 'undo':
                return <UndoNote key={event.key} entry={event.entry} users={users} />;
            }
          })}
        </ol>
      )}

      {remainingQueue && (
        <details className="tcq-print-open mt-3">
          <summary className={`cursor-pointer text-xs print:list-none ${MUTED}`}>Remaining queue</summary>
          {isChair && !presenting && <RemainingQueueActions text={remainingQueue} headingId={headingId} />}
          <pre className="mt-1 whitespace-pre-wrap wrap-break-word rounded-control bg-stone-100 p-2 font-mono text-xs text-body dark:bg-stone-800">
            <QueueText text={remainingQueue} />
          </pre>
        </details>
      )}
    </section>
  );
});

/**
 * A queue as text, with each topic and author isolated, by elements, so that
 * what is copied from it can still be restored.
 */
function QueueText({ text }: { text: string }) {
  return text.split('\n').map((line, i) => (
    <Fragment key={i}>
      {i > 0 && '\n'}
      {queueLineParts(line).map((part, j) => (j % 2 === 0 ? part : <bdi key={j}>{part}</bdi>))}
    </Fragment>
  ));
}

/**
 * Buttons for chairs to copy the queue that an item left behind, or to add it to
 * the current one. A component of its own, so that a change to the meeting
 * renders only it again, and not its whole section of the log.
 */
function RemainingQueueActions({ text, headingId }: { text: string; headingId: string }) {
  const { meeting } = useMeetingState();
  const { showToast } = useToast();
  const disconnected = useDisconnectedReason();
  const { restore, restoring } = useRestoreQueue({ open: false });

  function handleRestore() {
    const entries = parseRestoreText(text);
    if (entries.length === 0) {
      showToast({ message: 'None of these entries can be restored.' });
      return;
    }
    restore(entries, (count) =>
      showToast({
        variant: 'neutral',
        message: `${count} ${count === 1 ? 'entry was' : 'entries were'} added to the queue.`,
      }),
    );
  }

  return (
    <div className="mt-1.5 flex gap-2 print:hidden">
      <CopyButton look="neutral" size="small" getText={() => text} aria-describedby={headingId}>
        Copy queue
      </CopyButton>
      <ActionButton
        look="neutral"
        size="small"
        onClick={handleRestore}
        unavailable={
          disconnected ??
          (meeting ? meetingNotRunningReason(meeting.current) : undefined) ??
          (restoring ? QUEUE_BEING_RESTORED : undefined)
        }
        aria-describedby={headingId}
      >
        Restore queue
      </ActionButton>
    </div>
  );
}

// -- Contents list --

interface LogContentsProps {
  groups: LogGroup[];
  /** Each section's element ID, by its key. */
  sectionIds: Map<string, string>;
  itemNumbers: Map<string, number>;
  /** The element that holds the sections, once rendered. */
  minutes: HTMLElement | null;
  /** Whether it is in a `ContentsSheet`, rather than beside the minutes. */
  inSheet: boolean;
}

/**
 * Links to every section of the minutes, grouped and ordered as they are. A
 * component of its own so that only the list renders again as the reader
 * scrolls from one section to the next.
 */
function LogContents({ groups, sectionIds, itemNumbers, minutes, inSheet }: LogContentsProps) {
  // Names the groups too, as a section that changes group is a new element.
  const rendered = groups.map((group) => [group.key, ...group.sections.map((section) => section.key)].join()).join(';');
  const current = useCurrentSection(minutes, rendered);

  return (
    // Beside the minutes, lowered to bring its first heading level with theirs,
    // which shares a taller row with the Export button, and is at the top until
    // the meeting concludes.
    <ContentsList current={current} inSheet={inSheet} className={inSheet ? '' : 'pt-0.75 max-lg:hidden'}>
      {groups.map((group) => (
        <ContentsGroup
          key={group.key}
          heading={
            group.place === 'before-sessions'
              ? BEFORE_SESSIONS_HEADING
              : group.place && plainDisplayText(group.place.name)
          }
        >
          {group.sections.map((section) => {
            const id = sectionIds.get(section.key)!;
            const title =
              section.kind === 'item' ? plainDisplayText(sectionItemName(section) ?? '') : GAP_HEADINGS[section.kind];
            return (
              <ContentsLink
                key={section.key}
                sectionId={id}
                current={current === id}
                number={sectionItemNumber(section, itemNumbers)}
                numberClassName="mr-2 min-w-[1.5em] text-right"
              >
                <span className="flex items-baseline gap-1.5">
                  <bdi className="truncate" title={title}>
                    {title}
                  </bdi>
                  {section.live && (
                    <>
                      {' '}
                      <ContentsNow />
                    </>
                  )}
                </span>
              </ContentsLink>
            );
          })}
        </ContentsGroup>
      ))}
    </ContentsList>
  );
}

// -- Main component --

interface LogPanelProps {
  /** The meeting's log, oldest first (see `useMeetingLog`). */
  log: readonly LogEntry[];
  /** Whether `log` has been fetched yet. */
  status: LogStatus;
  /** Whether the meeting is in presentation mode, which leaves out the contents list. */
  presenting?: boolean;
}

/** What the panel says in place of the minutes while there is nothing to show in them. */
const NO_LOG: Record<LogStatus, string> = {
  loading: 'Loading…',
  failed: 'Couldn’t load the Log. Trying again…',
  loaded: 'The Log is empty. It fills in as the meeting goes on.',
};

/**
 * The Log tab's contents, in its panel (see MeetingBody).
 *
 * A long log keeps a phone busy for a good part of a second as it is first
 * drawn. So the tab opens without it, which shows at once that the press on it
 * worked, and draws the log next. From then on, the log is kept up to date as
 * the rest of the page is.
 */
export function LogPanel({ log, status, presenting = false }: LogPanelProps) {
  const { meeting } = useMeetingState();
  const hasLog = log.length > 0;
  const drawLog = useDeferredDraw(hasLog);
  // The tab renders this only once the meeting has loaded (see MeetingTab).
  if (!meeting) return null;
  if (hasLog && !drawLog) return <p className={`tcq-show-late ${emptyText}`}>{NO_LOG.loading}</p>;
  return <Minutes meeting={meeting} log={log} status={status} presenting={presenting} />;
}

/** When the meeting started, at the end of the minutes until it concludes. */
function MeetingStart({ iso }: { iso: string }) {
  // Only the year depends on the time, so the 15-second clock is plenty.
  const now = useCoarseNow();
  return (
    <p className={`mt-6 text-xs ${MUTED}`}>
      Meeting started at <ClockTime iso={iso} /> on {formatLongDate(iso, now)}
    </p>
  );
}

interface PrintedTitleProps {
  title: string;
  start: string | undefined;
  /** When the meeting concluded, or undefined if it hasn't. */
  end: string | undefined;
}

/**
 * What heads the minutes on paper, away from the top bar and from whoever could
 * say which meeting they are of: its title, the days it ran on, with their year,
 * and the time zone that the times are in.
 */
function PrintedTitle({ title, start, end }: PrintedTitleProps) {
  return (
    <header className="mb-4 hidden border-b border-stone-300 pb-3 print:block">
      <h1 className="text-2xl font-bold text-strong">
        <bdi>{title}</bdi>
      </h1>
      <p className={`mt-1 text-sm ${MUTED}`}>
        {start !== undefined &&
          `${end === undefined ? `Started on ${formatLongDate(start)}` : formatDateRange(start, end)} · `}
        Times are in {timeZoneName()}
      </p>
    </header>
  );
}

/** When the server will delete the meeting, unless somebody changes it first. */
function deletionTime({ operational }: MeetingState): string {
  return new Date(Date.parse(operational.lastActivityTime) + MEETING_EXPIRY_MS).toISOString();
}

interface ConcludedNoticeProps {
  start: string | undefined;
  end: string | undefined;
  /** When the meeting will be deleted (see `deletionTime`). */
  deletion: string;
}

/**
 * Says, at the top of the minutes, that the meeting has concluded, and on what
 * day it will be deleted. If the log has both when it started and when its last
 * item finished, it also says that the meeting ran between them.
 */
function ConcludedNotice({ start, end, deletion }: ConcludedNoticeProps) {
  // Only the years depend on the time, so the 15-second clock is plenty.
  const now = useCoarseNow();
  return (
    <p
      className="mb-4 rounded-card border border-stone-200 bg-stone-100 px-4 py-2.5 text-sm text-label print:hidden
                 dark:border-stone-700 dark:bg-stone-800"
    >
      <strong className="font-semibold text-strong">{IDLE_STATUS_HEADINGS.concluded}.</strong>
      {start !== undefined && end !== undefined && <WhenItRan start={start} end={end} now={now} />}
      {` It will be deleted on ${formatLongDate(deletion, now)}.`}
    </p>
  );
}

/** When the meeting ran, as a sentence, which gives the day once if it started and ended on the same one. */
function WhenItRan({ start, end, now }: { start: string; end: string; now: number }) {
  const startDay = formatLongDate(start, now);
  const endDay = formatLongDate(end, now);
  return startDay === endDay ? (
    <>
      {' '}
      It ran on {startDay}, from <ClockTime iso={start} /> to <ClockTime iso={end} />.
    </>
  ) : (
    <>
      {' '}
      It ran from <ClockTime iso={start} /> on {startDay}, to <ClockTime iso={end} /> on {endDay}.
    </>
  );
}

/**
 * The panel's content: the log as minutes, with the Export button, and unless
 * the meeting is being presented, the contents list, or the button that opens it.
 */
function Minutes({
  meeting,
  log,
  status,
  presenting,
}: {
  meeting: MeetingState;
  log: readonly LogEntry[];
  status: LogStatus;
  presenting: boolean;
}) {
  const { agenda, current, users } = meeting;
  const isChair = useIsChair();
  const { user } = useMeetingState();
  const viewer = user ? userKey(user) : undefined;
  const { agendaItemId, topicSpeakers, speaker } = current;
  const { sections: loggedSections, meetingStarted } = useMemo(() => buildLogSections(log), [log]);
  const sections = useMemo(
    () => withCurrentItem(loggedSections, { agendaItemId, topicSpeakers, speaker }),
    [loggedSections, agendaItemId, topicSpeakers, speaker],
  );
  const concluded = meetingConcluded(current);
  const lastFinish = sections.findLast((section) => section.finished)?.finished?.timestamp;
  const order: LogOrder = concluded ? 'oldest-first' : 'newest-first';
  const groups = useMemo(() => groupSectionsBySession(sections, agenda, order), [sections, agenda, order]);
  const sectionIds = useMemo(() => logSectionIds(sections), [sections]);
  const itemNumbers = useMemo(() => agendaItemNumbers(agenda), [agenda]);
  const withDates = spansDays(sections);

  const hasSections = sections.length > 0;
  const [minutes, setMinutes] = useState<HTMLElement | null>(null);
  const roomForContents = useMediaQuery(CONTENTS_MEDIA_QUERY);
  const contents = hasSections && !presenting && (
    <LogContents
      groups={groups}
      sectionIds={sectionIds}
      itemNumbers={itemNumbers}
      minutes={minutes}
      inSheet={!roomForContents}
    />
  );

  // The browser looks for the section a URL names before it is there, or on
  // show: the tab draws its content only once it is open, unless a conclusion
  // is being written in it, and the log has to be fetched. So when both are
  // done, go there now.
  const hidden = useTabHidden();
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (hidden || !hasSections || !id.startsWith(LOG_SECTION_ID_PREFIX)) return;
    const section = document.getElementById(id);
    section?.scrollIntoView();
    section?.focus({ preventScroll: true });
  }, [hidden, hasSections]);

  if (!hasSections && !meetingStarted) {
    return <p className={emptyText}>{NO_LOG[status]}</p>;
  }

  return (
    // As the window is resized past `CONTENTS_MEDIA_QUERY`, the list comes or
    // goes only once React has rendered. So CSS makes or removes its column, at
    // the same width (`lg`), and hides a list that is about to go. The minutes
    // would otherwise be squeezed until then, losing the reader's place. Nor
    // does the `display` of this element change, as some browsers then no longer
    // keep the reader's place in it as the meeting moves on.
    <div
      // For MeetingBody, which makes the tab wide enough for both.
      data-has-contents={contents ? '' : undefined}
      className={`grid grid-cols-1 print:block ${
        contents ? 'lg:grid-cols-[clamp(16rem,24vw,18rem)_minmax(0,45rem)] lg:justify-center lg:gap-x-10' : ''
      }`}
    >
      {roomForContents && contents}

      <div ref={setMinutes} className={contents ? 'lg:col-start-2' : ''}>
        <KeepSectionInPlace minutes={minutes} order={order}>
          <PrintedTitle
            title={meeting.title}
            start={meetingStarted?.timestamp}
            end={concluded ? lastFinish : undefined}
          />

          {concluded && (
            <ConcludedNotice start={meetingStarted?.timestamp} end={lastFinish} deletion={deletionTime(meeting)} />
          )}

          {/* The first group's heading shares a row with the buttons; each of the
              others is headed above its sections. */}
          <div className="mb-4 flex break-after-avoid items-center justify-between gap-4">
            <div className="min-w-0">{hasSections && <GroupHeading group={groups[0]} />}</div>
            <div className="flex shrink-0 gap-2">
              {!roomForContents && contents && <ContentsSheet>{contents}</ContentsSheet>}
              <ExportButton onClick={() => exportLog(meeting, log)} />
            </div>
          </div>

          {/* The sections are all siblings, whichever group they are in, as a
              chair can move an item to another session while somebody is writing
              its conclusion. React would draw a section afresh in a new parent,
              and lose what was typed.

              What sets a section apart from the one above it, a heading or a
              rule, is an element of its own, which goes wherever that section
              does. A browser keeps what is being read where it is as a section is
              added above, but not if the margins or padding of the one being read
              change as it stops being the first. */}
          {groups.flatMap((group, i) =>
            group.sections.flatMap((section, j) => [
              j > 0 ? (
                <div
                  key={`rule ${section.key}`}
                  className="my-5 break-after-avoid border-t border-stone-200 dark:border-stone-700"
                />
              ) : (
                i > 0 && (
                  <div key={`heading ${section.key}`} className="mt-8 mb-4 break-after-avoid">
                    <GroupHeading group={group} />
                  </div>
                )
              ),
              <LogSectionView
                key={section.key}
                id={sectionIds.get(section.key)!}
                section={section}
                itemNumber={sectionItemNumber(section, itemNumbers)}
                withDate={withDates}
                users={users}
                isChair={isChair}
                canEditConclusion={viewer !== undefined && mayEditConclusion(meeting, section.started, viewer)}
                presenting={presenting}
                headsGroup={j === 0}
              />,
            ]),
          )}

          {meetingStarted && !concluded && <MeetingStart iso={meetingStarted.timestamp} />}
        </KeepSectionInPlace>
      </div>
    </div>
  );
}
