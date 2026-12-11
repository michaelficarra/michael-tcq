/**
 * The now strip: a two-line summary of the now card (`NowCard`) pinned to the
 * top of the Queue tab on a phone once the card has scrolled away, so that a
 * participant scrolling down the queue still sees who is speaking. QueuePanel
 * shows it, over the top of its scrolling content, while `useOutOfView`
 * finds the card out of view above it.
 *
 * - **Line 1**: the speaker's avatar, name, and organisation, what they
 *   queued to say, and the speaker's timer. While nobody holds the floor, it
 *   says so, or where the meeting stands if no agenda item is current.
 * - **Line 2**: the current item's number and name, and the time it has used
 *   against its estimate (`AgendaProgress`).
 *
 * It repeats what the card says, which assistive technology can reach by
 * scrolling (or by the headings that label the card's parts), so it is
 * hidden from assistive technology and holds nothing to focus. It is
 * {@link NOW_STRIP_HEIGHT_PX} tall, which QueuePanel's scroll padding and its
 * use of `useOutOfView` allow for. It takes the taps that land on it, rather
 * than passing them to the queue rows hidden beneath it.
 */

import type { AgendaItem } from '@tcq/shared';
import { isAgendaItem } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { IDLE_STATUS_HEADINGS, idleStatus } from '../lib/idleStatus.js';
import { speakerTimerStart } from '../lib/speakerTimer.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { CountUpTimer } from './CountUpTimer.js';
import { AgendaProgress } from './AgendaProgress.js';
import { UserAvatar, UserName } from './UserBadge.js';

/** The strip's height, in CSS pixels: Tailwind's `h-14`. */
export const NOW_STRIP_HEIGHT_PX = 56;

export function NowStrip() {
  const { meeting } = useMeetingState();
  if (!meeting) return null;

  const { current, users } = meeting;
  const agendaItem = meeting.agenda.find(
    (entry): entry is AgendaItem => isAgendaItem(entry) && entry.id === current.agendaItemId,
  );
  const speaker = current.speaker;
  const speakerUser = speaker && users[speaker.userId];
  const speakerStartTime = speakerTimerStart(current);
  const status = idleStatus(meeting);

  return (
    <div
      aria-hidden="true"
      data-now-strip
      className="absolute inset-x-0 top-0 z-10 flex h-14 flex-col justify-center gap-0.5 border-b border-stone-200
                 bg-white/95 px-4 text-sm shadow-sm backdrop-blur-sm dark:border-stone-700 dark:bg-stone-900/95"
    >
      <div className="flex min-w-0 items-center gap-2">
        {speaker ? (
          <>
            <UserAvatar user={speakerUser} size={20} />
            <UserName
              user={speakerUser}
              markSize={16}
              className="max-w-[40%] shrink-0 truncate font-semibold text-stone-900 dark:text-stone-50"
              organisationClassName="font-normal"
            />
            <span className="min-w-0 flex-1 truncate text-stone-700 dark:text-stone-200">
              {plainDisplayText(speaker.topic)}
            </span>
            {speakerStartTime && (
              <CountUpTimer
                since={speakerStartTime}
                className="shrink-0 font-semibold tabular-nums text-stone-900 dark:text-stone-50"
              />
            )}
          </>
        ) : (
          <span className="text-stone-500 dark:text-stone-400">
            {status ? IDLE_STATUS_HEADINGS[status] : 'Nobody speaking'}
          </span>
        )}
      </div>
      {agendaItem && (
        <div className="flex min-w-0 items-center gap-3 text-xs">
          <span className="min-w-0 flex-1 truncate text-stone-600 dark:text-stone-300">
            <span className="tabular-nums text-stone-500 dark:text-stone-400">
              {agendaItemNumbers(meeting.agenda).get(agendaItem.id)}
            </span>
            <span className="mx-1 text-stone-400 dark:text-stone-500">·</span>
            {plainDisplayText(agendaItem.name)}
          </span>
          {current.agendaItemStartTime && (
            <AgendaProgress
              since={current.agendaItemStartTime}
              estimateMs={agendaItem.durationMs}
              className="min-w-0 flex-1"
            />
          )}
        </div>
      )}
    </div>
  );
}
