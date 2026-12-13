/**
 * The strips along the top of the meeting's tabs that say what the now card
 * (`NowCard`) does, where the card is out of sight. Both hold a line about the
 * speaker (`SpeakerLine`), and have the card's teal edge and tint during the
 * viewer's own turn. Neither holds anything to focus.
 *
 * - **The now strip** (`NowStrip`) stands in for the card on a phone's Queue
 *   tab, once the card has scrolled away.
 * - **The speaker strip** (`SpeakerStrip`) is above every other tab, as they
 *   have no card, at every width.
 */

import { useRef, type ReactNode } from 'react';
import type { MeetingState } from '@tcq/shared';
import { currentAgendaItem, userKey } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { usePublishedHeight } from '../hooks/usePublishedHeight.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { IDLE_STATUS_HEADINGS, idleStatus } from '../lib/idleStatus.js';
import { ownTurn } from '../lib/rowStyles.js';
import { speakerHeading } from '../lib/speakerHeading.js';
import { speakerTimerStart } from '../lib/speakerTimer.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { CountUpTimer } from './CountUpTimer.js';
import { AgendaProgress } from './AgendaProgress.js';
import { EomPill } from './EomPill.js';
import { TypingDots } from './TypingDots.js';
import { UserAvatar, UserName } from './UserBadge.js';

/**
 * The speaker's avatar, name, and organisation, what they queued to say, or
 * typing dots until they have saved it, and their timer. An EOM entry has its
 * label before what they said, and no timer, as they aren't speaking. While
 * nobody holds the floor, it says so, or where the meeting stands if no agenda
 * item is current.
 */
function SpeakerLine({ meeting }: { meeting: MeetingState }) {
  const { current, users } = meeting;
  const speaker = current.speaker;
  const speakerUser = speaker && users[speaker.userId];
  const speakerStartTime = speakerTimerStart(current);
  const status = idleStatus(meeting);

  return (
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
            {speaker.eom && <EomPill className="mr-1.5" />}
            {speaker.pending ? <TypingDots /> : plainDisplayText(speaker.topic)}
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
  );
}

/** Whether the viewer has the floor. */
function useIsOwnTurn(): boolean {
  const { meeting, user } = useMeetingState();
  return user !== null && meeting?.current.speaker?.userId === userKey(user);
}

/**
 * What a strip says, with the strip's padding. It fills the strip, so that the
 * teal edge and tint that mark the viewer's own turn do too.
 */
function StripContent({ children }: { children: ReactNode }) {
  const isOwnTurn = useIsOwnTurn();
  return (
    <div
      data-own-turn={isOwnTurn || undefined}
      className={`flex flex-1 flex-col justify-center gap-0.5 px-4 sm:px-6 ${
        isOwnTurn ? `${ownTurn} pl-3.25 sm:pl-5.25` : ''
      }`}
    >
      {children}
    </div>
  );
}

/** The now strip's height, in CSS pixels: Tailwind's `h-14`. */
export const NOW_STRIP_HEIGHT_PX = 56;

/**
 * A two-line summary of the now card, pinned to the top of the Queue tab on a
 * phone once the card has scrolled away, so that a participant scrolling down
 * the queue still sees who is speaking. QueuePanel shows it, over the top of
 * its scrolling content, while `useOutOfView` finds the card out of view above
 * it.
 *
 * Under the speaker's line, it gives the current item's number and name, and
 * the time it has used against its estimate (`AgendaProgress`).
 *
 * It repeats what the card says, which assistive technology can reach by
 * scrolling (or by the headings that label the card's parts), so it is
 * hidden from assistive technology. It is {@link NOW_STRIP_HEIGHT_PX} tall,
 * which QueuePanel's scroll padding and its use of `useOutOfView` allow for.
 * It takes the taps that land on it, rather than passing them to the queue
 * rows hidden beneath it.
 */
export function NowStrip() {
  const { meeting } = useMeetingState();
  if (!meeting) return null;

  const { current } = meeting;
  const agendaItem = currentAgendaItem(meeting);

  return (
    <div
      aria-hidden="true"
      data-now-strip
      className="absolute inset-x-0 top-0 z-10 flex h-14 flex-col border-b border-stone-200 bg-white/95 text-sm
                 shadow-sm backdrop-blur-sm dark:border-stone-700 dark:bg-stone-900/95"
    >
      <StripContent>
        <SpeakerLine meeting={meeting} />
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
      </StripContent>
    </div>
  );
}

/**
 * Who is speaking, above every tab but Queue, so that the entry buttons and the
 * chair dock below never act on somebody out of sight. It leaves out the
 * current agenda item, which the Agenda and the Log mark themselves.
 *
 * It stays while an item is current, whether or not anybody holds the floor,
 * so that the tab doesn't shift between speakers. Before the meeting starts
 * and after it concludes there is no speaker to expect, so it is there only
 * while somebody has the floor, as a Point of Order can give it to them.
 *
 * MeetingBody puts it in a row of its own above the page's scroller, so
 * unlike the now strip it covers nothing. Nor does it repeat a card on the same
 * tab, so assistive technology reads it, as a region with the name that the
 * now card's has (see `speakerHeading`).
 */
export function SpeakerStrip() {
  const { meeting } = useMeetingState();
  if (!meeting || (idleStatus(meeting) && !meeting.current.speaker)) return null;
  return <ShownSpeakerStrip meeting={meeting} />;
}

/** The speaker strip while it is there, mounted only then so that its height is published only then. */
function ShownSpeakerStrip({ meeting }: { meeting: MeetingState }) {
  const isOwnTurn = useIsOwnTurn();
  const ref = useRef<HTMLElement>(null);
  usePublishedHeight(ref, '--tcq-speaker-strip-height');
  return (
    <section
      ref={ref}
      aria-label={speakerHeading(meeting.current.speaker, isOwnTurn)}
      data-speaker-strip
      className="z-10 flex h-11 shrink-0 flex-col border-b border-stone-200 bg-white text-sm shadow-sm
                 dark:border-stone-700 dark:bg-stone-900"
    >
      <StripContent>
        <SpeakerLine meeting={meeting} />
      </StripContent>
    </section>
  );
}
