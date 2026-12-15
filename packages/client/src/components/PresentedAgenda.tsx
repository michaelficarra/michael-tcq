/**
 * The Agenda tab as presentation mode shows it: the whole agenda, with the
 * chairs, prologue, and epilogue around it, in type that a room can read, and
 * nothing to act on. Any points of order are above it.
 *
 * Each row says only what a room needs of it. A finished item keeps to 1
 * line, cutting a longer name short, as what is still to come matters more.
 * The current one is drawn largest, with its presenters and its time against
 * its estimate. The rest have their presenters and estimates, and a session's
 * header says how far the session runs over or under.
 *
 * The list scrolls to follow the meeting, keeping the items either side of
 * the current one in view with it (see `useFollowAgenda`), and can be
 * scrolled by hand to look ahead. While the meeting is paused, it follows the
 * item that it will resume with. The line below it names the next session, or
 * says where the meeting stands while no item is current.
 */

import { memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { AgendaItem, MeetingState, Session } from '@tcq/shared';
import { computePastSessions, isAgendaItem, isSession, nextAgendaItem, passedEntries } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useContainment } from '../hooks/useContainment.js';
import { useFollowAgenda, type AgendaRowPlace } from '../hooks/useFollowAgenda.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { isFocusFree } from '../lib/focusOnce.js';
import { comingSession, placeInAgenda } from '../lib/followAgenda.js';
import { IDLE_STATUS_HEADINGS, idleStatus } from '../lib/idleStatus.js';
import { tabOfFragment } from '../lib/meetingTabs.js';
import { currentRow } from '../lib/rowStyles.js';
import { nameIn } from '../lib/userNames.js';
import { AgendaEstimateBar, AgendaTimeLeft, AgendaTimeUsed } from './AgendaProgress.js';
import { ChairsSection } from './ChairsSection.js';
import { DurationPill } from './DurationPill.js';
import { EditableMarkdownSection } from './EditableMarkdownSection.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { PointsOfOrderCard } from './PointsOfOrder.js';
import { PresentedBottomLine, PresentedStage } from './PresentedStage.js';
import { SessionTime } from './SessionTime.js';

export function PresentedAgenda() {
  const { meeting } = useMeetingState();

  // The list follows the meeting, wherever the tab was. So if the URL still
  // names a session whose link was followed, it no longer should, or the tab
  // would go back there, rather than to the current item, once this ends.
  useEffect(() => {
    if (tabOfFragment(window.location.hash) === 'agenda') window.history.replaceState(null, '', '#agenda');
  }, []);

  if (!meeting) return null;
  return (
    <PresentedStage>
      <PointsOfOrderCard presenting />
      <PresentedList meeting={meeting} />
      <PresentedBottomLine>
        <WhatComesNext meeting={meeting} />
      </PresentedBottomLine>
    </PresentedStage>
  );
}

/**
 * Give the list the focus, for the keys that scroll to work from the start, but
 * without the ring that would show the room. The ring is for whoever comes to
 * the list by Tab. Leaves the focus on any control that someone is using.
 */
function focusQuietly(list: HTMLElement) {
  if (!isFocusFree()) return;
  list.dataset.quiet = '';
  list.addEventListener('blur', function onBlur() {
    // The window may have lost the focus, as it can on entering fullscreen. The
    // list then has it back as soon as the window does.
    if (!document.hasFocus()) return;
    delete list.dataset.quiet;
    list.removeEventListener('blur', onBlur);
  });
  list.focus({ preventScroll: true });
}

/** What the list scrolls: the agenda, and what sits above and below it. */
function PresentedList({ meeting }: { meeting: MeetingState }) {
  const { agenda, current, users, prologue, epilogue } = meeting;
  const listRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const spaceRef = useRef<HTMLDivElement>(null);
  useFollowAgenda({ listRef, contentRef, spaceRef }, meeting);
  useLayoutEffect(() => focusQuietly(listRef.current!), []);

  const itemNumbers = useMemo(() => agendaItemNumbers(agenda), [agenda]);
  // Counting any time that the current item has run over its estimate, as the
  // Agenda tab does. The rows draw the items of `agenda`, with their estimates.
  const { containment } = useContainment(agenda);

  const currentItemId = current.agendaItemId;
  const currentIndex = agenda.findIndex((entry) => entry.id === currentItemId);
  const passed = passedEntries(meeting);
  // As on the Agenda tab, the capacity of a session that is over no longer matters.
  const pastSessionIds = computePastSessions(agenda, passed);

  // With no current item to follow, the list goes to the item that a paused
  // meeting will resume with, and stays with the last one once the meeting has
  // concluded. It stays at the top until the meeting starts.
  const started = current.startedAt !== undefined;
  const placeWithoutCurrent = started ? (nextAgendaItem(meeting) ?? agenda.findLast(isAgendaItem)) : undefined;
  const followedId = currentItemId ?? placeWithoutCurrent?.id;
  const surroundings = followedId === undefined ? {} : placeInAgenda(agenda, followedId);
  const placeOf = (id: string): AgendaRowPlace | undefined => {
    switch (id) {
      case followedId:
        return 'current';
      case surroundings.sessionId:
        return 'session';
      case surroundings.previousId:
        return 'previous';
      case surroundings.nextId:
        return 'next';
    }
  };

  return (
    // Draws the list's focus ring, which the fade would cut short.
    <div className="flex min-h-0 flex-1 has-[>:focus-visible:not([data-quiet])]:focus-ring">
      <div
        ref={listRef}
        // With no scroll bar, the arrow keys need somewhere to land.
        role="group"
        aria-label="Agenda"
        tabIndex={0}
        // `relative` so that rows give their place in the list as their offset.
        className="tcq-fade-end scrollbar-hide relative min-w-0 flex-1 overflow-y-auto outline-none"
      >
        {/* A `flow-root`, so that its height takes in the margin of the last thing in it. */}
        <div ref={contentRef} className="flow-root">
          {/* Padded for the rings around the chairs' avatars, which the list would otherwise cut off. */}
          <div className="p-1 pb-4">
            <ChairsSection />
          </div>
          <EditableMarkdownSection kind="prologue" value={prologue} isChair={false} ariaLabel="Agenda prologue" />

          {agenda.length === 0 ? (
            <p className="mb-4 text-stone-600 italic dark:text-stone-300">No agenda items yet.</p>
          ) : (
            <ol aria-label="Agenda items" className="mb-4">
              {agenda.map((entry, index) => {
                const place = placeOf(entry.id);
                if (isSession(entry)) {
                  return (
                    <SessionRow
                      key={entry.id}
                      session={entry}
                      place={place}
                      runTotal={containment.runTotal.get(entry.id) ?? 0}
                      isPast={pastSessionIds.has(entry.id)}
                    />
                  );
                }
                const row = { item: entry, place, number: itemNumbers.get(entry.id) ?? 0 };
                const presenters = entry.presenterIds.map((id) => nameIn(users, id)).join(', ');
                if (index === currentIndex) {
                  return (
                    <CurrentRow
                      key={entry.id}
                      {...row}
                      presenters={presenters}
                      startTime={current.agendaItemStartTime}
                    />
                  );
                }
                const isPast = index < passed;
                const sessionOverrun = containment.overflowBy.get(entry.id);
                return (
                  <ItemRow
                    key={entry.id}
                    {...row}
                    presenters={isPast ? '' : presenters}
                    isPast={isPast}
                    pastCapacity={sessionOverrun !== undefined && !pastSessionIds.has(sessionOverrun)}
                  />
                );
              })}
            </ol>
          )}

          <EditableMarkdownSection kind="epilogue" value={epilogue} isChair={false} ariaLabel="Agenda epilogue" />
        </div>
        <div ref={spaceRef} />
      </div>
    </div>
  );
}

/** The bottom line's text: the next session and how long it is, or where the meeting stands while no item is current. */
function WhatComesNext({ meeting }: { meeting: MeetingState }) {
  const status = idleStatus(meeting);
  if (status) return IDLE_STATUS_HEADINGS[status];
  const coming = comingSession(meeting.agenda, meeting.current.agendaItemId);
  if (!coming) return null;
  const { session, itemCount } = coming;
  return (
    <>
      Next: <InlineMarkdown>{session.name}</InlineMarkdown>, {itemCount} {itemCount === 1 ? 'item' : 'items'}
    </>
  );
}

interface SessionRowProps {
  session: Session;
  place: AgendaRowPlace | undefined;
  /** The sum of the durations of every item in the session's run, as they stand now, in milliseconds. */
  runTotal: number;
  /** Whether the session's whole run has concluded. */
  isPast: boolean;
}

/** A session's header: its name, and its time. Memoised, as `ItemRow` is. */
const SessionRow = memo(function SessionRow({ session, place, runTotal, isPast }: SessionRowProps) {
  return (
    <li
      data-place={place}
      // Padded rather than spaced apart, so that the list scrolls to it with the padding above.
      className="flex items-baseline gap-4 border-b border-stone-400 px-4 pt-3 pb-1.5 dark:border-stone-500"
    >
      <span className="min-w-0 flex-1 text-lg font-bold tracking-wide text-stone-700 uppercase dark:text-stone-200">
        <InlineMarkdown>{session.name}</InlineMarkdown>
      </span>
      <SessionTime runTotal={runTotal} capacity={session.capacity} isPast={isPast} className="shrink-0 text-lg" />
    </li>
  );
});

interface RowProps {
  item: AgendaItem;
  place: AgendaRowPlace | undefined;
  /** The item's number, as on the Agenda tab. */
  number: number;
  /** The names of the item's presenters, or an empty string to name none. */
  presenters: string;
}

/** The column of numbers, which every row keeps to. */
const NUMBER_CLASSES = 'w-8 shrink-0 text-right font-semibold tabular-nums select-none';

interface ItemRowProps extends RowProps {
  isPast: boolean;
  /** Whether it is beyond the capacity of a session that isn't over. */
  pastCapacity: boolean;
}

/**
 * Any item but the current one. Memoised so that a change to the meeting, which
 * redraws the list, redraws only the rows that it changes.
 */
const ItemRow = memo(function ItemRow({ item, place, number, presenters, isPast, pastCapacity }: ItemRowProps) {
  return (
    <li
      data-place={place}
      className={`flex items-start gap-4 border-b border-stone-200 px-4 py-2 text-lg dark:border-stone-700 ${
        isPast ? 'text-stone-500 dark:text-stone-400' : 'text-stone-900 dark:text-stone-100'
      }`}
    >
      <span className={NUMBER_CLASSES}>{number}</span>
      <div className={`min-w-0 flex-1 ${isPast ? 'truncate' : ''}`}>
        <InlineMarkdown className={isPast ? '' : 'font-medium'}>{item.name}</InlineMarkdown>
        {presenters && <p className="text-base text-stone-600 dark:text-stone-300">{presenters}</p>}
      </div>
      {item.durationMs != null && item.durationMs > 0 && (
        <DurationPill
          durationMs={item.durationMs}
          isPast={isPast}
          pastCapacity={pastCapacity}
          large
          className="shrink-0"
        />
      )}
    </li>
  );
});

interface CurrentRowProps extends RowProps {
  /** ISO timestamp when the item started. */
  startTime: string | undefined;
}

/** The current item, larger than the rest, with its time used against its estimate, and how much is left. */
function CurrentRow({ item, place, number, presenters, startTime }: CurrentRowProps) {
  const time = startTime === undefined ? undefined : { since: startTime, estimateMs: item.durationMs };
  return (
    <li
      data-place={place}
      aria-current="true"
      className={`flex items-start gap-4 rounded-control bg-teal-100 px-4 py-3 text-2xl text-stone-900 dark:bg-teal-900/50
                  dark:text-stone-50 ${currentRow}`}
    >
      <span className={NUMBER_CLASSES}>{number}</span>
      <div className="min-w-0 flex-1">
        <InlineMarkdown className="font-bold">{item.name}</InlineMarkdown>
        {presenters && <p className="text-lg text-stone-700 dark:text-stone-200">{presenters}</p>}
        {time && <AgendaEstimateBar {...time} className="mt-2" />}
      </div>
      {time && (
        // On lines as tall as those of the name and the presenters, which they sit level with.
        <div className="flex shrink-0 flex-col items-end text-stone-700 dark:text-stone-200">
          <AgendaTimeUsed {...time} />
          <AgendaTimeLeft {...time} className="text-lg" />
        </div>
      )}
    </li>
  );
}
