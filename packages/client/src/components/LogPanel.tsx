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
 * `lib/logSections.ts` works out the sections from the log. The Markdown
 * export below writes the log out in full, oldest first.
 */

import { Fragment, useId, useMemo } from 'react';
import type {
  DurationStyle,
  LogEntry,
  MeetingState,
  PollRanLog,
  QueueEntryType,
  TopicSpeaker,
  User,
} from '@tcq/shared';
import {
  QUEUE_ENTRY_LABELS,
  formatDuration as formatDurationParts,
  introductionTopic,
  withEomMarker,
} from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useMeetingLog } from '../hooks/useMeetingLog.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { downloadFile } from '../lib/download.js';
import type { LogSection, SectionEvent } from '../lib/logSections.js';
import { buildLogSections, groupSectionsByDay, sectionStartTime } from '../lib/logSections.js';
import { formatClockTime, formatDayHeading, formatFullTimestamp, useNow } from '../lib/timeFormat.js';
import { CountUpTimer } from './CountUpTimer.js';
import { EomPill } from './EomPill.js';
import { EomSupport } from './EomSupport.js';
import { ENTRY_TYPE_STYLES } from './entryTypes.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { LocalisedText } from './LocalisedText.js';
import { UserBadge } from './UserBadge.js';

// -- Formatting --

/**
 * Format a duration in ms for reading. Sub-minute durations show seconds;
 * from a minute up, seconds are dropped: "45s", "12m", "1h 5m" in the
 * narrow style the panel uses, or "45 sec", "12 min", "1 hr, 5 min" in the
 * short style the export uses. Delegates display to the shared
 * `Intl.DurationFormat` helper.
 */
function formatDuration(ms: number, style: DurationStyle): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return formatDurationParts({ seconds: totalSeconds }, style);
  const minutes = Math.floor(totalSeconds / 60);
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  const parts = hours === 0 ? { minutes } : remainingMinutes === 0 ? { hours } : { hours, minutes: remainingMinutes };
  return formatDurationParts(parts, style);
}

/**
 * The labels for the types of turn the log records. A topic was new when it
 * was raised; in the minutes it's simply the topic.
 */
const TURN_LABELS: Record<QueueEntryType, string> = { ...QUEUE_ENTRY_LABELS, topic: 'Topic' };

/** Muted text for times, durations, and other annotations. */
const MUTED = 'text-stone-600 dark:text-stone-300';

/** Text for what is still running: the current item's times and the current speaker's timer. */
const LIVE = 'font-medium text-orange-700 dark:text-orange-400';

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
 * option with a bar for its count. The bars are scaled so the option with the
 * most votes fills its bar, so they use the card's full width even when the
 * votes are spread thinly. The bars are decorative; the counts beside them
 * carry the same information.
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
        {entry.results.map((result, i) => {
          const fill = mostVotes > 0 ? result.count / mostVotes : 0;
          return (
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
              <span aria-hidden="true" className="h-2 overflow-hidden rounded-full bg-stone-200 dark:bg-stone-700">
                <span
                  className="block h-full rounded-full bg-teal-600 dark:bg-teal-400"
                  style={{ width: `${Math.round(fill * 1000) / 10}%` }}
                />
              </span>
              <span className="min-w-8 text-right tabular-nums">
                {result.count}
                <span className="sr-only"> vote{result.count !== 1 ? 's' : ''}</span>
              </span>
            </li>
          );
        })}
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

// -- Plain-text export --

function userName(users: Record<string, User>, id: string): string {
  const u = users[id];
  // GitHub users read naturally as `@handle`; handle-less providers (Google/
  // Microsoft/ORCID) have no handle, so fall back to their display name rather
  // than the opaque `provider:accountId` key. The key shows only when the user
  // isn't in the meeting map at all.
  if (u?.handle) return `@${u.handle}`;
  return u?.name ?? id;
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  return d
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d{3}Z$/, ' UTC');
}

/** A speaker's +1s for the Markdown export, as " (+1: @alice, Bob Brown)", or empty when there are none. */
function supportersSuffix(speaker: TopicSpeaker, users: Record<string, User>): string {
  if (!speaker.supporters || speaker.supporters.length === 0) return '';
  return ` (+1: ${speaker.supporters.map((key) => userName(users, key)).join(', ')})`;
}

function serialiseSpeakers(speakers: TopicSpeaker[], users: Record<string, User>): string {
  const lines: string[] = [];
  const first = speakers[0];
  const durationStr = first.duration !== undefined ? ` (${formatDuration(first.duration, 'short')})` : ' (ongoing)';
  lines.push(
    `- **${QUEUE_ENTRY_LABELS[first.type]}:** ${withEomMarker(first.topic, first.eom)}${durationStr} — ${userName(users, first.userId)}${supportersSuffix(first, users)}`,
  );
  for (const s of speakers.slice(1)) {
    const dur = s.duration !== undefined ? ` (${formatDuration(s.duration, 'short')})` : ' (ongoing)';
    lines.push(
      `  - **${QUEUE_ENTRY_LABELS[s.type]}:** ${withEomMarker(s.topic, s.eom)}${dur} — ${userName(users, s.userId)}${supportersSuffix(s, users)}`,
    );
  }
  return lines.join('\n');
}

function serialiseLog(meeting: MeetingState, log: LogEntry[]): string {
  const lines: string[] = ['# Meeting Log', ''];
  const users = meeting.users;

  for (const entry of log) {
    switch (entry.type) {
      case 'meeting-started':
        lines.push(`Meeting started — ${userName(users, entry.chairId)} (${formatTimestamp(entry.timestamp)})`);
        lines.push('');
        break;

      case 'agenda-item-started': {
        lines.push(`## ${entry.itemName}`);
        lines.push('');
        // Items can have no presenters; in that case omit the presenter
        // segment entirely rather than emit an empty `Presenters: `.
        const segments: string[] = [];
        if (entry.itemPresenterIds.length > 0) {
          const presenters = entry.itemPresenterIds.map((id) => userName(users, id)).join(', ');
          const label = entry.itemPresenterIds.length === 1 ? 'Presenter' : 'Presenters';
          segments.push(`${label}: ${presenters}`);
        }
        segments.push(`Started: ${formatTimestamp(entry.timestamp)}`);
        segments.push(`Chair: ${userName(users, entry.chairId)}`);
        lines.push(segments.join(' | '));
        lines.push('');
        break;
      }

      case 'agenda-item-finished': {
        const parts = entry.participantIds.map((id) => userName(users, id)).join(', ');
        lines.push(
          `**Finished** (${formatDuration(entry.duration, 'short')}, ${entry.participantIds.length} participant${entry.participantIds.length !== 1 ? 's' : ''}) — ${userName(users, entry.chairId)}`,
        );
        if (entry.participantIds.length > 0) {
          lines.push(`Participants: ${parts}`);
        }
        if (entry.conclusion) {
          lines.push('');
          lines.push(`**Conclusion:** ${entry.conclusion}`);
        }
        if (entry.remainingQueue) {
          lines.push('');
          lines.push('<details><summary>Remaining queue</summary>');
          lines.push('');
          lines.push('```');
          lines.push(entry.remainingQueue);
          lines.push('```');
          lines.push('');
          lines.push('</details>');
        }
        lines.push('');
        break;
      }

      case 'topic-discussed':
        lines.push(serialiseSpeakers(entry.speakers, users));
        lines.push('');
        break;

      case 'poll-ran': {
        const topic = entry.topic ? `**Poll:** ${entry.topic}` : '**Poll**';
        const chair =
          entry.startChairId === entry.endChairId
            ? userName(users, entry.startChairId)
            : `${userName(users, entry.startChairId)} / ${userName(users, entry.endChairId)}`;
        const requester = entry.requesterId ? `, requested by ${userName(users, entry.requesterId)}` : '';
        lines.push(
          `${topic} (${formatDuration(entry.duration, 'short')}, ${entry.totalVoters} voter${entry.totalVoters !== 1 ? 's' : ''}) — ${chair}${requester}`,
        );

        lines.push('');
        for (const r of entry.results) {
          lines.push(`- ${r.emoji} ${r.label}: ${r.count}`);
        }
        lines.push('');
        break;
      }
    }
  }

  // Current (ongoing) topic speakers
  if (meeting.current.topicSpeakers.length > 0) {
    lines.push(serialiseSpeakers(meeting.current.topicSpeakers, users));
    lines.push('');
  }

  // Participant summary sorted by total speaking time. Seed with every
  // user who has connected via socket (tracked on `participantIds`) so
  // attendees who never spoke still appear in the table with 0s.
  const speakerTotals = new Map<string, number>();
  for (const id of meeting.participantIds) {
    speakerTotals.set(id, 0);
  }
  for (const entry of log) {
    if (entry.type === 'topic-discussed') {
      for (const s of entry.speakers) {
        speakerTotals.set(s.userId, (speakerTotals.get(s.userId) ?? 0) + (s.duration ?? 0));
      }
    }
  }
  for (const s of meeting.current.topicSpeakers) {
    speakerTotals.set(s.userId, (speakerTotals.get(s.userId) ?? 0) + (s.duration ?? 0));
  }

  if (speakerTotals.size > 0) {
    const sorted = [...speakerTotals.entries()].sort((a, b) => b[1] - a[1]);

    lines.push('## Participants');
    lines.push('');
    lines.push('| Speaker | Time |');
    lines.push('| --- | --- |');
    for (const [id, total] of sorted) {
      const dur = formatDuration(total, 'short');
      lines.push(`| ${userName(users, id)} | ${dur} |`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

// -- Main component --

export function LogPanel({ hidden = false }: { hidden?: boolean } = {}) {
  const { meeting } = useMeetingState();
  // The log is fetched separately from the realtime state to keep
  // broadcasts small. The hook handles initial fetch + push-driven
  // refresh in response to `log:dirty` socket events.
  const { entries: log } = useMeetingLog(meeting?.id);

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
function Minutes({ meeting, log }: { meeting: MeetingState; log: LogEntry[] }) {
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
        <button
          onClick={() =>
            downloadFile(
              serialiseLog(meeting, log),
              `${meeting.id}-${Math.floor(Date.now() / 1000)}.md`,
              'text/markdown',
            )
          }
          className="shrink-0 text-xs border border-stone-300 dark:border-stone-600 rounded px-2 py-0.5
                     text-stone-600 dark:text-stone-400 hover:bg-stone-100 dark:hover:bg-stone-800 transition-colors cursor-pointer presentation-hidden"
        >
          Export
        </button>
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
