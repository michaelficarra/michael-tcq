/**
 * Log tab panel: the meeting's minutes.
 *
 * Each agenda item is a section, newest first, headed by the item's number
 * (as the agenda numbers it now), its name, and the clock times it ran
 * between. Its conclusion follows as a callout, then what happened during
 * the item, oldest first, as minutes read: each topic discussed, with the
 * replies and clarifying questions it drew nested under it, and each poll
 * run, with its results. Sections are grouped under a heading for the day
 * they started on, since a meeting can run for several days.
 *
 * `lib/logSections.ts` works out the sections from the log, and
 * `lib/logMarkdown.ts` writes the log out in full, oldest first, for Export.
 */

import { Fragment, useId, useMemo } from 'react';
import type { LogEntry, MeetingState, PollRanLog, QueueEntryType, TopicSpeaker, User } from '@tcq/shared';
import { QUEUE_ENTRY_LABELS, introductionTopic } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { exportLog } from '../lib/logMarkdown.js';
import type { LogSection, SectionEvent } from '../lib/logSections.js';
import { buildLogSections, groupSectionsByDay, sectionStartTime } from '../lib/logSections.js';
import { formatClockTime, formatDayHeading, formatDuration, formatFullTimestamp, useNow } from '../lib/timeFormat.js';
import { CountUpTimer } from './CountUpTimer.js';
import { EomPill } from './EomPill.js';
import { EomSupport } from './EomSupport.js';
import { ExportButton } from './ExportButton.js';
import { ENTRY_TYPE_STYLES } from './entryTypes.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { LocalisedText } from './LocalisedText.js';
import { NowChip } from './NowChip.js';
import { PollResultBar } from './PollResultBar.js';
import { UserBadge } from './UserBadge.js';

/**
 * The labels for the types of turn the log records. A topic was new when it
 * was raised; in the minutes it's simply the topic.
 */
const TURN_LABELS: Record<QueueEntryType, string> = { ...QUEUE_ENTRY_LABELS, topic: 'Topic' };

/** Muted text for times, durations, and other annotations. */
const MUTED = 'text-stone-600 dark:text-stone-300';

/**
 * Text for what is still running: the current item's times and the current
 * speaker's timer. Teal, as the now card marks progress, so it doesn't read
 * as the red of a warning.
 */
const LIVE = 'font-medium text-teal-700 dark:text-teal-400';

/** The small uppercase label that heads each day. */
const DAY_HEADING_CLASSES = 'text-xs font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400';

/** The headings of sections that aren't an agenda item (see `LogSection`). */
const GAP_HEADINGS = {
  before: 'Before the first agenda item',
  between: 'Between agenda items',
} as const;

/** An instant's wall-clock time, with the full date and time on hover. */
function ClockTime({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={formatFullTimestamp(iso)}>
      {formatClockTime(iso)}
    </time>
  );
}

// -- Day headings --

/** The heading over the sections that started on the day of `date`. */
function DayHeading({ date }: { date: string }) {
  // Only the year depends on the time, so the 15-second clock is plenty.
  const now = useNow();
  return <h2 className={DAY_HEADING_CLASSES}>{formatDayHeading(date, now)}</h2>;
}

// -- Section headings --

/**
 * When a section's stretch of the meeting ran. A finished item gives its
 * start and end times and how long it took. The running item runs until
 * now, counting up. Anything else gives only when it started: a gap between
 * items, or an item still open in a log that is behind the meeting.
 */
function SectionTimes({ section }: { section: LogSection }) {
  const start = sectionStartTime(section);
  if (section.live) return <LiveSectionTimes start={start} />;
  return (
    <p className={`shrink-0 text-sm tabular-nums ${MUTED}`}>
      <ClockTime iso={start} />
      {section.finished && (
        <>
          –<ClockTime iso={section.finished.timestamp} /> · {formatDuration(section.finished.duration, 'narrow')}
        </>
      )}
    </p>
  );
}

function LiveSectionTimes({ start }: { start: string }) {
  // The elapsed time is shown in whole minutes once past the first, so the
  // 15-second clock is fine enough.
  const now = useNow();
  return (
    <p className={`shrink-0 text-sm tabular-nums ${LIVE}`}>
      <ClockTime iso={start} />
      –now · {formatDuration(now - Date.parse(start), 'narrow')}
    </p>
  );
}

// -- A logged speaker's +1s --

/**
 * The +1s an EOM speaker's entry had when it was advanced, after their
 * topic. Read-only, and in the order they were given: the log is a record,
 * so it doesn't single out the viewer.
 */
function LoggedSupport({ speaker, users }: { speaker: TopicSpeaker; users: Record<string, User> }) {
  if (!speaker.eom) return null;
  return <EomSupport supporters={speaker.supporters} users={users} viewerKey={null} className="ml-2" />;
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
}

/** One turn on the floor: who spoke, in what role, about what, and for how long. */
function TurnRow({ speaker, users, introduction, live }: TurnRowProps) {
  return (
    <div className="flex min-w-0 flex-1 items-start gap-3">
      <div className="min-w-0 flex-1 text-sm text-stone-700 dark:text-stone-200">
        <UserBadge
          user={users[speaker.userId]}
          size={20}
          className="mr-2 font-medium text-stone-800 dark:text-stone-100"
        />
        {introduction ? (
          <span>Introduction</span>
        ) : (
          <>
            <span className={`mr-1 font-semibold ${ENTRY_TYPE_STYLES[speaker.type].text}`}>
              {TURN_LABELS[speaker.type]}:
            </span>
            {speaker.eom && <EomPill className="mr-1.5" />}
            <InlineMarkdown>{speaker.topic}</InlineMarkdown>
          </>
        )}
        <LoggedSupport speaker={speaker} users={users} />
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
  const isLive = (speaker: TopicSpeaker) => event.ongoing && speaker.duration === undefined;

  return (
    <li>
      <TurnRow
        speaker={first}
        users={users}
        introduction={itemName !== undefined && first.topic === introductionTopic(itemName)}
        live={isLive(first)}
      />
      {responses.length > 0 && (
        <ol className="mt-1 space-y-1">
          {responses.map((speaker, i) => (
            <li key={i} className="flex gap-2 pl-1">
              <span aria-hidden="true" className="text-sm text-stone-400 dark:text-stone-500">
                ↳
              </span>
              <TurnRow speaker={speaker} users={users} introduction={false} live={isLive(speaker)} />
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

// -- Polls --

/**
 * A poll's results as a card: its topic and how many voted, then a row per
 * option with a bar for its count (see `PollResultBar`).
 */
function PollCard({ entry, users }: { entry: PollRanLog; users: Record<string, User> }) {
  const mostVotes = Math.max(0, ...entry.results.map((result) => result.count));
  return (
    <li className="rounded-lg border border-stone-200 bg-white p-3 dark:border-stone-700 dark:bg-stone-900">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="min-w-0 text-sm font-semibold text-stone-800 dark:text-stone-100">
          {entry.topic ? (
            <>
              <span className={MUTED}>Poll:</span> <InlineMarkdown>{entry.topic}</InlineMarkdown>
            </>
          ) : (
            'Poll'
          )}
        </p>
        <span className={`shrink-0 text-xs ${MUTED}`}>
          {entry.totalVoters} voter{entry.totalVoters !== 1 ? 's' : ''}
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
          <li
            key={i}
            className="col-span-full grid grid-cols-subgrid items-center text-sm text-stone-700 dark:text-stone-200"
          >
            <span className="flex gap-1.5">
              <span className="shrink-0">{result.emoji}</span>{' '}
              <span className="min-w-0 wrap-break-word">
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

// -- Sections --

interface LogSectionViewProps {
  section: LogSection;
  itemNumbers: Map<string, number>;
  users: Record<string, User>;
}

/**
 * A section of the minutes: its heading and times, the item's conclusion,
 * what happened during it, and the queue that was left when it finished.
 */
function LogSectionView({ section, itemNumbers, users }: LogSectionViewProps) {
  const headingId = useId();
  const itemName = section.started?.itemName ?? section.finished?.itemName;
  const itemId = section.started?.itemId;
  const itemNumber = itemId !== undefined ? itemNumbers.get(itemId) : undefined;
  const conclusion = section.finished?.conclusion;
  const remainingQueue = section.finished?.remainingQueue;

  return (
    <section aria-labelledby={headingId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id={headingId} className="min-w-0 font-semibold text-stone-900 dark:text-stone-50">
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
        <SectionTimes section={section} />
      </div>

      {conclusion && (
        <p
          className="mt-2 rounded-r-md border-l-4 border-teal-600 bg-teal-50 px-3 py-2 text-sm text-stone-800
                     dark:border-teal-400 dark:bg-teal-950/50 dark:text-stone-100"
        >
          <span className="sr-only">Conclusion: </span>
          <InlineMarkdown>{conclusion}</InlineMarkdown>
        </p>
      )}

      {section.events.length > 0 && (
        <ol className="mt-3 space-y-2">
          {section.events.map((event) =>
            event.kind === 'topic' ? (
              <TopicGroup key={event.key} event={event} itemName={itemName} users={users} />
            ) : (
              <PollCard key={event.key} entry={event.entry} users={users} />
            ),
          )}
        </ol>
      )}

      {remainingQueue && (
        <details className="mt-3">
          <summary className={`cursor-pointer text-xs ${MUTED}`}>Remaining queue</summary>
          <pre className="mt-1 whitespace-pre-wrap rounded bg-stone-100 p-2 font-mono text-xs text-stone-600 dark:bg-stone-800 dark:text-stone-300">
            {remainingQueue}
          </pre>
        </details>
      )}
    </section>
  );
}

// -- Main component --

interface LogPanelProps {
  /** The meeting's log, oldest first (see `useMeetingLog`). */
  log: readonly LogEntry[];
  hidden?: boolean;
}

export function LogPanel({ log, hidden = false }: LogPanelProps) {
  const { meeting } = useMeetingState();

  // When hidden (not the active tab) or meeting state not yet loaded, render
  // only the empty tabpanel shell. Keeping the shell in the DOM avoids the
  // mount/unmount race on tab switch that motivated this refactor; skipping
  // the inner content avoids re-rendering every log entry on every state
  // broadcast for tabs the user isn't currently looking at.
  return (
    <div id="panel-log" role="tabpanel" aria-label="Log" hidden={hidden} className="p-4 sm:p-6 max-w-3xl mx-auto">
      {!hidden && meeting && <Minutes meeting={meeting} log={log} />}
    </div>
  );
}

/** The panel's content: the log as minutes, with the Export button. */
function Minutes({ meeting, log }: { meeting: MeetingState; log: readonly LogEntry[] }) {
  const { agenda, current, users } = meeting;
  const { agendaItemId, topicSpeakers } = current;
  const { sections, meetingStarted } = useMemo(
    () => buildLogSections(log, { agendaItemId, topicSpeakers }),
    [log, agendaItemId, topicSpeakers],
  );
  const days = useMemo(() => groupSectionsByDay([...sections].reverse()), [sections]);
  const itemNumbers = useMemo(() => agendaItemNumbers(agenda), [agenda]);

  if (sections.length === 0 && !meetingStarted) {
    return (
      <p className="text-stone-500 dark:text-stone-400 text-sm">
        No events yet. The log will populate as the meeting progresses.
      </p>
    );
  }

  // The newest day's heading shares a row with the Export button; each
  // older day is headed above its sections.
  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-4">
        {days.length > 0 ? <DayHeading date={days[0].date} /> : <span />}
        <ExportButton onClick={() => exportLog(meeting, log)} />
      </div>

      {days.map((day, i) => (
        <Fragment key={day.key}>
          {i > 0 && (
            <div className="mt-8 mb-4">
              <DayHeading date={day.date} />
            </div>
          )}
          {/* Padding rather than margins, so each rule falls midway between
              the sections it separates. */}
          <div className="divide-y divide-stone-200 dark:divide-stone-700 *:py-5 *:first:pt-0 *:last:pb-0">
            {day.sections.map((section) => (
              <LogSectionView key={section.key} section={section} itemNumbers={itemNumbers} users={users} />
            ))}
          </div>
        </Fragment>
      ))}

      {meetingStarted && (
        <p className={`mt-6 text-xs ${MUTED}`}>
          Meeting started at <ClockTime iso={meetingStarted.timestamp} />
        </p>
      )}
    </>
  );
}
