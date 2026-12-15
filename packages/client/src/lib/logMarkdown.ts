/**
 * The Markdown export of a meeting's log, which the Log tab offers throughout
 * the meeting and the now card once it has concluded.
 */

import type { ConclusionVersion, LogEntry, MeetingState, TopicSpeaker, User, UserKey } from '@tcq/shared';
import { QUEUE_ENTRY_LABELS, conclusionVersions, withEomMarker } from '@tcq/shared';
import { downloadFile } from './download.js';
import { CONCLUSION_CHANGE_LABELS, conclusionHistory, isUnwritten } from './logSections.js';
import { choicesAllowed } from './poll.js';
import { formatDuration } from './timeFormat.js';
import { nameIn } from './userNames.js';

/** Download the meeting's log as a Markdown file, named for the meeting and the current time. */
export function exportLog(meeting: MeetingState, log: readonly LogEntry[]) {
  downloadFile(serialiseLog(meeting, log), `${meeting.id}-${Math.floor(Date.now() / 1000)}.md`, 'text/markdown');
}

function userName(users: Record<UserKey, User>, id: UserKey): string {
  // GitHub users read naturally as `@handle`; handle-less providers (Google/
  // Microsoft/ORCID) have no handle, so fall back to their display name.
  const handle = users[id]?.handle;
  return handle ? `@${handle}` : nameIn(users, id);
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  return d
    .toISOString()
    .replace('T', ' ')
    .replace(/\.\d{3}Z$/, ' UTC');
}

/** A speaker's +1s for the Markdown export, as " (+1: @alice, Bob Brown)", or empty when there are none. */
function supportersSuffix(speaker: TopicSpeaker, users: Record<UserKey, User>): string {
  if (!speaker.supporters || speaker.supporters.length === 0) return '';
  return ` (+1: ${speaker.supporters.map((key) => userName(users, key)).join(', ')})`;
}

/** What a speaker queued to say, or that they never wrote it down. */
function topicText(speaker: TopicSpeaker): string {
  return isUnwritten(speaker) ? '_not written down_' : withEomMarker(speaker.topic, speaker.eom);
}

function serialiseSpeakers(speakers: TopicSpeaker[], users: Record<UserKey, User>): string {
  const lines: string[] = [];
  const first = speakers[0];
  const durationStr = first.duration !== undefined ? ` (${formatDuration(first.duration, 'short')})` : ' (ongoing)';
  lines.push(
    `- **${QUEUE_ENTRY_LABELS[first.type]}:** ${topicText(first)}${durationStr} — ${userName(users, first.userId)}${supportersSuffix(first, users)}`,
  );
  for (const s of speakers.slice(1)) {
    const dur = s.duration !== undefined ? ` (${formatDuration(s.duration, 'short')})` : ' (ongoing)';
    lines.push(
      `  - **${QUEUE_ENTRY_LABELS[s.type]}:** ${topicText(s)}${dur} — ${userName(users, s.userId)}${supportersSuffix(s, users)}`,
    );
  }
  return lines.join('\n');
}

/**
 * A finished item's conclusion as it stands, then who changed it last, if
 * anybody has, and what it said before. No lines if it has never had one.
 */
function serialiseConclusion(versions: readonly ConclusionVersion[], users: Record<UserKey, User>): string[] {
  const { latest, earlier, change } = conclusionHistory(versions);
  const byline = ({ authorId, timestamp }: ConclusionVersion) =>
    `${userName(users, authorId)} (${formatTimestamp(timestamp)})`;
  const lines: string[] = [];
  if (latest.text !== undefined) lines.push('', `**Conclusion:** ${latest.text}`);
  if (change !== undefined) {
    const changed = `${CONCLUSION_CHANGE_LABELS[change]} ${byline(latest)}`;
    lines.push('', earlier.length > 0 ? `${changed}. Earlier versions:` : changed);
  }
  if (earlier.length > 0) {
    // Each on 1 line, so that its line breaks don't end the list.
    lines.push('', ...earlier.map((version) => `- ${version.text?.replace(/\s*\n\s*/g, ' ')} — ${byline(version)}`));
  }
  return lines;
}

/** The whole of the meeting's log as a Markdown document, oldest first. */
function serialiseLog(meeting: MeetingState, log: readonly LogEntry[]): string {
  const lines: string[] = ['# Meeting Log', ''];
  const users = meeting.users;
  const conclusions = conclusionVersions(log);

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
        lines.push(...serialiseConclusion(conclusions.get(entry.id)!, users));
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

      case 'conclusion-edited':
        // Given with the item that it is for.
        break;

      case 'topic-discussed':
        lines.push(serialiseSpeakers(entry.speakers, users));
        lines.push('');
        break;

      case 'next-speaker-undone':
        lines.push(`Next speaker undone — ${userName(users, entry.chairId)} (${formatTimestamp(entry.timestamp)})`);
        lines.push('');
        break;

      case 'poll-ran': {
        const topic = entry.topic ? `**Poll:** ${entry.topic}` : '**Poll**';
        const chair =
          entry.startChairId === entry.endChairId
            ? userName(users, entry.startChairId)
            : `${userName(users, entry.startChairId)} / ${userName(users, entry.endChairId)}`;
        const requester = entry.requesterId ? `, requested by ${userName(users, entry.requesterId)}` : '';
        const voters = `${entry.totalVoters} voter${entry.totalVoters !== 1 ? 's' : ''}`;
        const choices = entry.multiSelect === undefined ? '' : `, ${choicesAllowed(entry.multiSelect)}`;
        lines.push(`${topic} (${formatDuration(entry.duration, 'short')}, ${voters}${choices}) — ${chair}${requester}`);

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
  const speakerTotals = new Map<UserKey, number>();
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
