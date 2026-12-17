/**
 * The abbreviated agenda beside the queue, on the Queue tab of a wide window
 * (see `useAgendaBeside`), for seeing what comes next without leaving the
 * queue.
 *
 * While it is open, it takes over the now card's agenda line: the current
 * item is drawn here with its presenters and progress, and the now card
 * starts at the speaker. Every other item is a number, a name, and a time.
 * Nothing can be edited; that is for the Agenda tab.
 *
 * The list scrolls as a whole, under the header, without a scroll bar. A fade
 * along its bottom edge shows that there is more below (`.tcq-fade-end` in
 * index.css), and **Back to top** floats over its top edge once it has been
 * scrolled, so that the first item in view isn't taken for the next one.
 *
 * It opens with the current item in view, and returns to it when the agenda
 * moves on. Other changes to the agenda leave what is being read where it is
 * (see `KeepPlace`), unless they take the current item out of view, as moving it
 * can. As only the end of the item goes out of view, because something above it
 * has grown, or the list has got shorter, with the window or as a poll's bar
 * appears, the list scrolls only as far as keeps all of it in view.
 *
 * Until the meeting starts, and while it is paused, a line above the list says
 * what it is waiting for.
 */

import { memo, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import type { AgendaEntry, AgendaItem, Session } from '@tcq/shared';
import { currentAgendaItem, isAgendaItem, isSession, passedEntries, userKey } from '@tcq/shared';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { useContainment } from '../hooks/useContainment.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { sectionHeading } from './ui/headingStyles.js';
import { pressAnywhere } from '../lib/pressAnywhere.js';
import { prefersReducedMotion } from '../lib/reducedMotion.js';
import { currentRow, rowLine } from '../lib/rowStyles.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { AgendaProgress } from './AgendaProgress.js';
import { AgendaSwitch } from './AgendaSwitch.js';
import { DurationPill } from './DurationPill.js';
import { ChevronDownIcon } from './icons.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { KeepPlace } from './KeepPlace.js';
import { NowChip } from './NowChip.js';
import { SessionCapacityBar } from './SessionCapacityBar.js';
import { SessionTime } from './SessionTime.js';
import { UserBadge } from './UserBadge.js';
import { ActionButton } from './ui/ActionButton.js';

/**
 * How far the list must be scrolled, in pixels, for Back to top to show: far
 * enough that a nudge doesn't bring it up over a row still in view.
 */
const SCROLLED_PX = 8;

/** The room left above the current item when the list opens scrolled to it, in pixels: Back to top's. */
const BACK_TO_TOP_PX = 44;

/** The room at the bottom of the list where it fades, in pixels: `.tcq-fade-end`'s. */
const FADE_PX = 36;

/** Scroll the list to the current item, or to its top if the item is in view from there, or there is none. */
function scrollToCurrent(scroller: HTMLElement, current: HTMLElement | null) {
  const inViewFromTop = !current || current.offsetTop + current.offsetHeight <= scroller.clientHeight - FADE_PX;
  scroller.scrollTop = inViewFromTop ? 0 : current.offsetTop - BACK_TO_TOP_PX;
}

/** Whether all of the current item is in view, clear of the fade, with the list scrolled to where it is. */
function isInView(scroller: HTMLElement, current: HTMLElement | null): boolean {
  if (!current) return false;
  const top = current.offsetTop - scroller.scrollTop;
  return top >= 0 && top + current.offsetHeight <= scroller.clientHeight - FADE_PX;
}

/** Scroll the list down just far enough for all of the current item to be in view, or if it is too tall, its start. */
function scrollDownToCurrent(scroller: HTMLElement, current: HTMLElement) {
  const bottom = current.offsetTop + current.offsetHeight + FADE_PX - scroller.clientHeight;
  scroller.scrollTop = Math.max(scroller.scrollTop, Math.min(bottom, current.offsetTop - BACK_TO_TOP_PX));
}

/**
 * Put the current item back in view after the agenda has changed: just far
 * enough if its end is all that went out of view, as when something above it has
 * grown, and otherwise wherever it was moved to.
 */
function returnToCurrent(scroller: HTMLElement, current: HTMLElement | null) {
  const startsInView =
    current !== null &&
    current.offsetTop >= scroller.scrollTop &&
    current.offsetTop < scroller.scrollTop + scroller.clientHeight - FADE_PX;
  if (startsInView) scrollDownToCurrent(scroller, current);
  else scrollToCurrent(scroller, current);
}

interface AgendaBesideProps {
  /** What to list (see `currentAgenda`). */
  entries: AgendaEntry[];
  /** Close the panel. */
  onToggle: () => void;
}

export function AgendaBeside({ entries, onToggle }: AgendaBesideProps) {
  const { meeting, user } = useMeetingState();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const currentRef = useRef<HTMLLIElement>(null);
  const [scrolled, setScrolled] = useState(false);

  const agenda = meeting?.agenda;
  const itemNumbers = useMemo(() => agendaItemNumbers(agenda ?? []), [agenda]);
  // Counting any time that the current item has run over its estimate. The
  // rows draw the items of `entries` themselves, with their estimates.
  const { containment } = useContainment(entries);

  // Whether all of the current item was in view when the agenda or the list's
  // height last changed, or the list was scrolled.
  const currentInViewRef = useRef(false);
  const currentItemId = meeting?.current.agendaItemId;
  // Both before paint, so the list is never seen in the wrong place, and after
  // `KeepPlace`, inside this, has put it where it was.
  useLayoutEffect(() => {
    if (scrollerRef.current) scrollToCurrent(scrollerRef.current, currentRef.current);
  }, [currentItemId]);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const current = currentRef.current;
    if (!scroller) return;
    if (currentInViewRef.current && !isInView(scroller, current)) returnToCurrent(scroller, current);
    currentInViewRef.current = isInView(scroller, current);
    // Not `entries`, which can be a new array whenever somebody is called to speak.
  }, [agenda, currentItemId]);
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || typeof ResizeObserver === 'undefined') return;
    // Called before paint too.
    const observer = new ResizeObserver(() => {
      const current = currentRef.current;
      if (current && currentInViewRef.current && !isInView(scroller, current)) scrollDownToCurrent(scroller, current);
      currentInViewRef.current = isInView(scroller, current);
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  if (!meeting) return null;

  const viewerKey = user ? userKey(user) : null;
  const currentIndex = entries.findIndex((entry) => entry.id === currentItemId);
  // How many of `entries`, which run to the end of the agenda, are behind the
  // meeting, not counting the earlier ones left out of them.
  const passed = passedEntries(meeting) - (meeting.agenda.length - entries.length);
  const currentItem = currentAgendaItem(meeting);

  function backToTop() {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    // The button goes once the list is at its top, so it hands its focus on.
    scroller.focus({ preventScroll: true });
    scroller.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }

  return (
    <aside aria-labelledby="agenda-beside-heading" className="flex w-96 shrink-0 py-page pl-page">
      <div
        className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-card border border-stone-200 bg-white shadow-sm
                   dark:border-stone-700 dark:bg-stone-900"
      >
        <div
          onClick={pressAnywhere}
          className="flex shrink-0 cursor-pointer items-center gap-2.5 border-b border-stone-200 bg-band py-1.75
                     pr-4 pl-2 transition-colors select-none hover:bg-tint dark:border-stone-700"
        >
          <AgendaSwitch open onToggle={onToggle} />
          <h2 id="agenda-beside-heading" className={`flex-1 ${sectionHeading}`}>
            Agenda
          </h2>
        </div>

        {/* Draws the list's focus ring, which the fade would cut short. */}
        <div className="relative flex min-h-0 flex-1 rounded-b-[calc(var(--radius-card)-1px)] has-[>.tcq-fade-end:focus-visible]:focus-ring has-[>.tcq-fade-end:focus-visible]:-outline-offset-2">
          {scrolled && (
            <ActionButton
              look="custom"
              onClick={backToTop}
              className="absolute top-2 left-1/2 z-10 inline-flex -translate-x-1/2 cursor-pointer items-center gap-1
                         rounded-full border border-stone-300 bg-white py-1 pr-3 pl-2 text-sm font-semibold
                         whitespace-nowrap text-teal-800 shadow-md transition-colors hover:bg-stone-100
                         dark:border-stone-600 dark:bg-stone-800 dark:text-teal-200 dark:hover:bg-stone-700"
            >
              <ChevronDownIcon className="size-4 rotate-180" />
              Back to top
            </ActionButton>
          )}
          <div
            ref={scrollerRef}
            // With no scroll bar, the arrow keys need somewhere to land.
            role="group"
            aria-label="Agenda items"
            tabIndex={0}
            onScroll={(e) => {
              setScrolled(e.currentTarget.scrollTop > SCROLLED_PX);
              currentInViewRef.current = isInView(e.currentTarget, currentRef.current);
            }}
            // `relative` so that rows give their place in the list as their offset.
            className="tcq-fade-end scrollbar-hide relative min-w-0 flex-1 overflow-y-auto overscroll-contain scroll-pt-11
                       px-2 outline-none"
          >
            {(meeting.current.startedAt === undefined || meeting.current.paused) && (
              <p className="px-2 pt-2.5 pb-1 text-sm text-stone-500 dark:text-stone-400">
                Waiting for the meeting to {meeting.current.paused ? 'resume' : 'start'}&hellip;
              </p>
            )}
            <KeepPlace listRef={listRef} scrollerRef={scrollerRef} order={[agenda]}>
              <ol ref={listRef} aria-label="Agenda items">
                {entries.map((entry, index) => {
                  if (isSession(entry)) {
                    const runItems = containment.runItems.get(entry.id) ?? NO_ITEMS;
                    const hasCurrent = runItems.some((item) => item.id === currentItemId);
                    return (
                      <SessionRow
                        key={entry.id}
                        session={entry}
                        runTotal={containment.runTotal.get(entry.id) ?? 0}
                        runItems={runItems}
                        pastCount={Math.min(runItems.length, Math.max(0, passed - index - 1))}
                        currentItemId={hasCurrent ? currentItemId : undefined}
                        currentEstimateMs={hasCurrent ? currentItem?.durationMs : undefined}
                      />
                    );
                  }
                  if (!isAgendaItem(entry)) return null;
                  const number = itemNumbers.get(entry.id) ?? 0;
                  const isOwn = viewerKey !== null && entry.presenterIds.includes(viewerKey);
                  return index === currentIndex ? (
                    <CurrentItemRow key={entry.id} ref={currentRef} item={entry} number={number} isOwn={isOwn} />
                  ) : (
                    <ItemRow
                      key={entry.id}
                      item={entry}
                      number={number}
                      isOwn={isOwn}
                      isPast={index < passed}
                      pastCapacity={containment.overflowBy.has(entry.id)}
                    />
                  );
                })}
              </ol>
            </KeepPlace>
          </div>
        </div>
      </div>
    </aside>
  );
}

// A stable identity for a session without items, so its memoised row holds.
const NO_ITEMS: readonly AgendaItem[] = [];

/**
 * The edge that marks the viewer's own items, as on the Agenda tab, and the
 * room for it, which every item has so that their numbers are in line.
 */
const ownEdge = (isOwn: boolean) => `pl-2.75 ${isOwn ? 'left-edge-own' : ''}`;

interface SessionRowProps {
  session: Session;
  /** The sum of the durations of `runItems`, in milliseconds. */
  runTotal: number;
  /** The items of the session's run, in agenda order, as they stand now (see `useContainment`). */
  runItems: readonly AgendaItem[];
  /** How many of the run's leading items are past. */
  pastCount: number;
  /** The current agenda item's id, when it's one of the run's items. */
  currentItemId: string | undefined;
  /** That item's estimate in milliseconds, if it has one. */
  currentEstimateMs: number | undefined;
}

/** A session's header: its name on 1 line, its time, and its capacity bar. */
const SessionRow = memo(function SessionRow({
  session,
  runTotal,
  runItems,
  pastCount,
  currentItemId,
  currentEstimateMs,
}: SessionRowProps) {
  return (
    <li className="my-1 border-y border-stone-300 bg-stone-100 px-2 pt-1 pb-1.5 dark:border-stone-600 dark:bg-stone-800">
      <div className="flex items-baseline gap-2">
        <span className={`flex min-w-0 flex-1 ${sectionHeading}`} title={plainDisplayText(session.name)}>
          <InlineMarkdown className="truncate">{session.name}</InlineMarkdown>
        </span>
        {/* The current session and those after it aren't past yet. */}
        <SessionTime runTotal={runTotal} capacity={session.capacity} isPast={false} className="shrink-0 text-xs" />
      </div>
      <SessionCapacityBar
        runItems={runItems}
        capacity={session.capacity}
        pastCount={pastCount}
        currentItemId={currentItemId}
        currentEstimateMs={currentEstimateMs}
      />
    </li>
  );
});

interface ItemRowProps {
  item: AgendaItem;
  /** The item's number, as on the Agenda tab. */
  number: number;
  /** Whether the viewer is one of its presenters. */
  isOwn: boolean;
  /** Whether it has been covered, which fades it. */
  isPast: boolean;
  /** Whether it is beyond its session's capacity. */
  pastCapacity: boolean;
}

/** Any item but the current one: its number, name, and time. */
const ItemRow = memo(function ItemRow({ item, number, isOwn, isPast, pastCapacity }: ItemRowProps) {
  return (
    <li
      className={`flex items-start gap-2 rounded-control contrast-more:rounded-none ${rowLine} border-stone-100 py-1.25 pr-2 text-sm
                  dark:border-stone-800 ${ownEdge(isOwn)} ${
                    isPast ? 'text-stone-500 dark:text-stone-400' : 'font-medium text-title'
                  }`}
    >
      <span className="w-5 shrink-0 text-right font-semibold tabular-nums select-none">{number}</span>
      <span className="min-w-0 flex-1">
        <InlineMarkdown>{item.name}</InlineMarkdown>
      </span>
      {item.durationMs != null && item.durationMs > 0 && (
        <DurationPill durationMs={item.durationMs} isPast={isPast} pastCapacity={pastCapacity} className="shrink-0" />
      )}
    </li>
  );
});

/**
 * The current item: what the now card's agenda line says of it, as a region
 * of the same name, with its progress on lines of its own.
 */
function CurrentItemRow({
  item,
  number,
  isOwn,
  ref,
}: {
  item: AgendaItem;
  number: number;
  isOwn: boolean;
  ref: Ref<HTMLLIElement>;
}) {
  const { meeting } = useMeetingState();
  const startTime = meeting?.current.agendaItemStartTime;
  return (
    <li
      ref={ref}
      aria-current="true"
      className={`my-1 rounded-control contrast-more:rounded-none pt-2.5 pr-2 pb-3 ${currentRow} ${ownEdge(isOwn)}`}
    >
      <section aria-labelledby="agenda-item-heading">
        <h3 id="agenda-item-heading" className="sr-only">
          Agenda item
        </h3>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-label">
          <NowChip />
          <span className="-ml-1 flex-1 font-semibold tabular-nums">
            <span className="sr-only">Item </span>
            {number}
          </span>
          {item.presenterIds.map((pid) => (
            <UserBadge key={pid} user={meeting?.users[pid]} size={16} />
          ))}
        </div>
        <p className="mt-2 text-lg leading-6 font-semibold text-strong">
          <InlineMarkdown>{item.name}</InlineMarkdown>
        </p>
        {startTime && (
          <AgendaProgress since={startTime} estimateMs={item.durationMs} layout="panel" className="mt-2 text-sm" />
        )}
      </section>
    </li>
  );
}
