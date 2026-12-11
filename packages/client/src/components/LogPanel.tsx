/**
 * Log tab panel: the meeting's minutes.
 *
 * Each agenda item is a section, newest first, headed by the item's number
 * (as the agenda numbers it now), its name, and the clock times it ran
 * between. Its conclusion follows as a callout, then what happened during
 * the item, oldest first, as minutes read: each topic discussed, with the
 * replies and clarifying questions it drew nested under it, each poll run,
 * with its results, and each Next Speaker that a chair undid. Sections are grouped under the agenda's sessions,
 * rather than by day, as a session can span midnight for some participants
 * and not for others.
 *
 * In a wide window, except in presentation mode, a contents list beside the
 * minutes links to every section and marks the one being read. A section's element ID is its URL
 * fragment, so `#log/<agenda item id>` opens the Log tab at that item, as
 * the Agenda tab's links do.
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
import { QUEUE_ENTRY_LABELS, introductionTopic } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import type { LogStatus } from '../hooks/useMeetingLog.js';
import { useCurrentSection } from '../hooks/useCurrentSection.js';
import { useMediaQuery } from '../hooks/useMediaQuery.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { exportLog } from '../lib/logMarkdown.js';
import type { LogGroup, LogSection, SectionEvent } from '../lib/logSections.js';
import {
  LOG_SECTION_ID_PREFIX,
  buildLogSections,
  groupSectionsBySession,
  logSectionIds,
  sectionStartTime,
  withCurrentItem,
} from '../lib/logSections.js';
import { useCoarseNow } from '../lib/clock.js';
import { formatClockTime, formatDuration, formatFullTimestamp, formatLongDate } from '../lib/timeFormat.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ContentsGroup, ContentsLink, ContentsList } from './ContentsList.js';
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
 * Matches windows with room for the contents list beside the minutes: 1024px
 * at the default text size.
 */
export const LOG_CONTENTS_MEDIA_QUERY = '(width >= 64rem)';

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

/** The heading of the items above the agenda's first session (see `LogGroup`). */
const BEFORE_SESSIONS_HEADING = 'Before the first session';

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

// -- Session headings --

/** The heading over a group of sections, unless the agenda has no sessions to tell apart. */
function GroupHeading({ group }: { group: LogGroup }) {
  if (group.place === undefined) return null;
  return (
    <h2 className="text-xs font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400">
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
  const now = useCoarseNow();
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

// -- Undone advancements --

/**
 * Says that a chair undid Next Speaker, which explains the turn before this,
 * cut short, and the one after, by somebody who had already been speaking.
 */
function UndoNote({ entry, users }: { entry: NextSpeakerUndoneLog; users: Record<string, User> }) {
  return (
    <li className={`text-xs ${MUTED}`}>
      Next Speaker undone by <UserBadge user={users[entry.chairId]} size={16} className="ml-1" />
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
  users: Record<string, User>;
}

/**
 * A section of the minutes: its heading and times, the item's conclusion,
 * what happened during it, and the queue that was left when it finished.
 *
 * Memoised, as the log of a long meeting takes a while to render, and the
 * meeting's state changes with every vote and queue entry.
 */
const LogSectionView = memo(function LogSectionView({ section, id, itemNumber, users }: LogSectionViewProps) {
  const headingId = useId();
  const itemName = sectionItemName(section);
  const conclusion = section.finished?.conclusion;
  const remainingQueue = section.finished?.remainingQueue;

  return (
    <section
      id={id}
      data-contents-section
      // Takes focus from a link to the section, so that reading and tabbing
      // carry on from there. It isn't a control, so it draws no focus ring.
      tabIndex={-1}
      aria-labelledby={headingId}
      // Sections stand apart by margins, with a rule midway, so that the one
      // before is out of view once a link has scrolled to this one, and
      // isn't marked in the contents list in its place. The first of a group
      // leaves its session's heading in view.
      className="scroll-mt-1 border-stone-200 outline-none not-first:mt-5 not-first:border-t not-first:pt-5
                 first:scroll-mt-14 dark:border-stone-700"
    >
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
          {section.events.map((event) => {
            switch (event.kind) {
              case 'topic':
                return <TopicGroup key={event.key} event={event} itemName={itemName} users={users} />;
              case 'poll':
                return <PollCard key={event.key} entry={event.entry} users={users} />;
              case 'undo':
                return <UndoNote key={event.key} entry={event.entry} users={users} />;
            }
          })}
        </ol>
      )}

      {remainingQueue && (
        <details className="mt-3">
          <summary className={`cursor-pointer text-xs ${MUTED}`}>Remaining queue</summary>
          <pre className="mt-1 whitespace-pre-wrap wrap-break-word rounded bg-stone-100 p-2 font-mono text-xs text-stone-600 dark:bg-stone-800 dark:text-stone-300">
            {remainingQueue}
          </pre>
        </details>
      )}
    </section>
  );
});

// -- Contents list --

interface LogContentsProps {
  groups: LogGroup[];
  /** Each section's element ID, by its key. */
  sectionIds: Map<string, string>;
  itemNumbers: Map<string, number>;
  /** The element that holds the sections, once rendered. */
  minutes: HTMLElement | null;
}

/**
 * Links to every section of the minutes, grouped and ordered as they are. A
 * component of its own so that only the list renders again as the reader
 * scrolls from one section to the next.
 */
function LogContents({ groups, sectionIds, itemNumbers, minutes }: LogContentsProps) {
  // Names the groups too, as a section that changes group is a new element.
  const rendered = groups.map((group) => [group.key, ...group.sections.map((section) => section.key)].join()).join(';');
  const current = useCurrentSection(minutes, rendered);

  return (
    // Lowered to bring its first heading level with that of the minutes, which
    // shares a taller row with the Export button.
    <ContentsList current={current} className="pt-0.75">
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
                  <span className="truncate" title={title}>
                    {title}
                  </span>
                  {/* Plainer than the heading's `NowChip`, whose outline would compete with the mark. */}
                  {section.live && (
                    <>
                      {' '}
                      <span className={`inline-flex shrink-0 items-center gap-1 ${LIVE}`}>
                        <span aria-hidden="true" className="size-2 rounded-full bg-current" />
                        Now
                      </span>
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
  hidden?: boolean;
  /** Whether the meeting is in presentation mode, which leaves out the contents list. */
  presenting?: boolean;
}

/** What the panel says in place of the minutes while there is nothing to show in them. */
const NO_LOG: Record<LogStatus, string> = {
  loading: 'Loading…',
  failed: 'Couldn’t load the log. Trying again…',
  loaded: 'No events yet. The log will populate as the meeting progresses.',
};

export function LogPanel({ log, status, hidden = false, presenting = false }: LogPanelProps) {
  const { meeting } = useMeetingState();

  // When hidden (not the active tab) or meeting state not yet loaded, render
  // only the empty tabpanel shell. Keeping the shell in the DOM avoids the
  // mount/unmount race on tab switch that motivated this refactor; skipping
  // the inner content avoids re-rendering every log entry on every state
  // broadcast for tabs the user isn't currently looking at.
  //
  // The panel is as wide as the minutes, and with the contents list, as wide
  // as both, the gap between them, and the padding.
  return (
    <div
      id="panel-log"
      role="tabpanel"
      aria-label="Log"
      hidden={hidden}
      className="mx-auto max-w-3xl p-4 has-[nav]:max-w-[68.5rem] sm:p-6"
    >
      {!hidden && meeting && <Minutes meeting={meeting} log={log} status={status} presenting={presenting} />}
    </div>
  );
}

/** When the meeting started. The only date in the minutes that shows without hovering over a time. */
function MeetingStart({ iso }: { iso: string }) {
  // Only the year depends on the time, so the 15-second clock is plenty.
  const now = useCoarseNow();
  return (
    <p className={`mt-6 text-xs ${MUTED}`}>
      Meeting started at <ClockTime iso={iso} /> on {formatLongDate(iso, now)}
    </p>
  );
}

/**
 * The panel's content: the log as minutes, with the Export button, and the
 * contents list where there is room, unless the meeting is being presented.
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
  const { agendaItemId, topicSpeakers } = current;
  const { sections: loggedSections, meetingStarted } = useMemo(() => buildLogSections(log), [log]);
  const sections = useMemo(
    () => withCurrentItem(loggedSections, { agendaItemId, topicSpeakers }),
    [loggedSections, agendaItemId, topicSpeakers],
  );
  const groups = useMemo(() => groupSectionsBySession(sections, agenda), [sections, agenda]);
  const sectionIds = useMemo(() => logSectionIds(sections), [sections]);
  const itemNumbers = useMemo(() => agendaItemNumbers(agenda), [agenda]);

  const hasSections = sections.length > 0;
  const showContents = useMediaQuery(LOG_CONTENTS_MEDIA_QUERY) && hasSections && !presenting;
  const [minutes, setMinutes] = useState<HTMLElement | null>(null);

  // The browser looks for the section a URL names before there is one: the
  // tab renders its content only once it is open, and the log has to be
  // fetched. So when both are done, go there now.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!hasSections || !id.startsWith(LOG_SECTION_ID_PREFIX)) return;
    const section = document.getElementById(id);
    section?.scrollIntoView();
    section?.focus({ preventScroll: true });
  }, [hasSections]);

  if (!hasSections && !meetingStarted) {
    return <p className="text-stone-500 dark:text-stone-400 text-sm">{NO_LOG[status]}</p>;
  }

  return (
    <div
      className={showContents ? 'grid grid-cols-[clamp(16rem,24vw,18rem)_minmax(0,45rem)] justify-center gap-x-10' : ''}
    >
      {showContents && (
        <LogContents groups={groups} sectionIds={sectionIds} itemNumbers={itemNumbers} minutes={minutes} />
      )}

      <div ref={setMinutes}>
        {/* The newest group's heading shares a row with the Export button;
            each older group is headed above its sections. */}
        <div className="mb-4 flex items-center justify-between gap-4">
          <div className="min-w-0">{hasSections && <GroupHeading group={groups[0]} />}</div>
          <ExportButton onClick={() => exportLog(meeting, log)} />
        </div>

        {groups.map((group, i) => (
          <Fragment key={group.key}>
            {i > 0 && (
              <div className="mt-8 mb-4">
                <GroupHeading group={group} />
              </div>
            )}
            <div>
              {group.sections.map((section) => (
                <LogSectionView
                  key={section.key}
                  id={sectionIds.get(section.key)!}
                  section={section}
                  itemNumber={sectionItemNumber(section, itemNumbers)}
                  users={users}
                />
              ))}
            </div>
          </Fragment>
        ))}

        {meetingStarted && <MeetingStart iso={meetingStarted.timestamp} />}
        <div data-contents-end aria-hidden="true" />
      </div>
    </div>
  );
}
