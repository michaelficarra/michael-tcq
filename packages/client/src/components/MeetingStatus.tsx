/**
 * The top of the now card (`NowCard`) while no agenda item is current: where
 * the meeting stands (see `idleStatus`), and what the viewer can do about it,
 * in place of the current item.
 *
 * - **No agenda yet**: chairs are told to add items and then start, with a
 *   link to the Agenda tab, and participants that the chairs are preparing
 *   the agenda.
 * - **Not started**: who starts the meeting, and the item it will start on.
 *   While the agenda beside the queue is closed, the heading's row is the
 *   switch that opens it, as the current item's is (see `AgendaSwitch`).
 * - **Paused**: which session ended, and when; who resumes the meeting; and the
 *   item it will resume with, and its session. It has the same switch. If
 *   chairs have left nothing to resume with, it tells them what they can do.
 * - **Concluded**: the log, to read or to export, and for chairs, who alone
 *   can add agenda items, how to continue.
 *
 * Presentation mode shows the status without the controls, and as the whole
 * room reads it, it says what a participant would read, even when it is a chair
 * who is presenting.
 */

import type { ReactNode } from 'react';
import type { LogEntry, MeetingState } from '@tcq/shared';
import { nextAgendaItem, sessionOf } from '@tcq/shared';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import type { AgendaBesideState } from '../hooks/useAgendaBeside.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { IDLE_STATUS_HEADINGS, type IdleStatus } from '../lib/idleStatus.js';
import { exportLog } from '../lib/logMarkdown.js';
import { pressAnywhere } from '../lib/pressAnywhere.js';
import { spacing } from '../lib/spacing.js';
import { ActionButton } from './ActionButton.js';
import { AgendaSwitch } from './AgendaSwitch.js';
import { TimeAndDay } from './ClockTime.js';
import { DurationPill } from './DurationPill.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { UserBadge } from './UserBadge.js';

interface MeetingStatusProps {
  status: IdleStatus;
  /** The agenda beside the queue, or `null` while it can't be opened. */
  agendaBeside: AgendaBesideState | null;
  /** The meeting's log, oldest first, which is empty until it has loaded. */
  log: readonly LogEntry[];
  /** Whether it is on the presentation stage, for a whole room to read. */
  presenting: boolean;
}

export function MeetingStatus({ status, agendaBeside, log, presenting }: MeetingStatusProps) {
  const { meeting } = useMeetingState();
  const isChair = useIsChair() && !presenting;
  if (!meeting) return null;

  const opensAgenda = agendaBeside !== null && !agendaBeside.open;

  return (
    <section aria-labelledby="meeting-status-heading">
      {/* The controls wrap below the text where the 2 don't fit side by side. */}
      <div
        onClick={opensAgenda ? pressAnywhere : undefined}
        className={`flex flex-wrap items-center gap-x-4 gap-y-3 p-4 ${
          opensAgenda ? 'cursor-pointer transition-colors select-none hover:bg-teal-50 dark:hover:bg-teal-950/40' : ''
        }`}
      >
        {opensAgenda && <AgendaSwitch open={false} onToggle={agendaBeside.toggle} />}
        <div className="min-w-0 grow">
          <h2 id="meeting-status-heading" className="text-lg font-semibold text-stone-900 dark:text-stone-50">
            {IDLE_STATUS_HEADINGS[status]}
          </h2>
          <StatusDetail status={status} meeting={meeting} isChair={isChair} />
        </div>
        {status === 'no-agenda' && isChair && <TabLink href="#agenda">Go to Agenda</TabLink>}
        {status === 'concluded' && <LogActions meeting={meeting} log={log} />}
      </div>
      <ItemToCome meeting={meeting} />
    </section>
  );
}

/** The line below the heading: what has to happen next, as far as it concerns the viewer. */
function StatusDetail({ status, meeting, isChair }: { status: IdleStatus; meeting: MeetingState; isChair: boolean }) {
  const className = 'text-sm text-stone-600 dark:text-stone-300';
  switch (status) {
    case 'no-agenda':
      return (
        <p className={className}>
          {isChair ? 'Add agenda items, then start the meeting.' : 'The chairs are preparing the agenda.'}
        </p>
      );
    case 'not-started':
      return <p className={className}>{isChair ? 'Start it when you’re ready.' : 'A chair will start it.'}</p>;
    case 'paused':
      return (
        <p className={className}>
          <WhenPaused meeting={meeting} /> <HowToResume meeting={meeting} isChair={isChair} />
        </p>
      );
    case 'concluded':
      // An item added at the end of the agenda becomes current at once.
      return (
        isChair && (
          <p className={className}>
            <a
              href="#agenda"
              className="font-medium text-teal-700 underline underline-offset-2 transition-colors hover:text-teal-800
                         dark:text-teal-400 dark:hover:text-teal-300"
            >
              Add an item
            </a>{' '}
            to continue.
          </p>
        )
      );
  }
}

/** Which session ended as the meeting paused, and when, as a sentence. */
function WhenPaused({ meeting }: { meeting: MeetingState }) {
  const { paused } = meeting.current;
  if (!paused) return null;
  // There is none if a chair has since deleted or moved its header.
  const session = sessionOf(meeting.agenda, paused.afterId);
  return (
    <>
      {session ? (
        <>
          <InlineMarkdown>{session.name}</InlineMarkdown> ended
        </>
      ) : (
        'It paused'
      )}{' '}
      at <TimeAndDay iso={paused.since} />.
    </>
  );
}

/**
 * What has to happen for a paused meeting to go on. With nothing left on the
 * agenda, only chairs can do anything about it, so only they are told.
 */
function HowToResume({ meeting, isChair }: { meeting: MeetingState; isChair: boolean }) {
  if (nextAgendaItem(meeting)) return isChair ? 'Resume when you’re ready.' : 'A chair will resume the meeting.';
  return isChair && 'There’s nothing left on the agenda. Add an item, or conclude the meeting.';
}

/**
 * The item that the meeting will start or resume with, if there is one, with
 * its number on the Agenda tab, and, if it resumes, the session it is in.
 */
function ItemToCome({ meeting }: { meeting: MeetingState }) {
  const { agenda, current, users } = meeting;
  const item = nextAgendaItem(meeting);
  if (!item) return null;
  const session = current.paused && sessionOf(agenda, item.id);
  return (
    <div className="px-4 pb-4">
      <h3 className="text-xs font-bold tracking-wider text-stone-500 uppercase select-none dark:text-stone-400">
        {current.paused ? 'Next up' : 'First up'}
        {session && (
          <>
            {' '}
            <span className="font-semibold tracking-normal normal-case">
              · <InlineMarkdown>{session.name}</InlineMarkdown>
            </span>
          </>
        )}
      </h3>
      <div className="mt-1 flex items-start gap-3">
        <div className="flex min-w-0 grow flex-wrap items-center gap-x-3 gap-y-1">
          <p className="min-w-0 font-medium text-stone-800 dark:text-stone-100">
            <span className="mr-2 font-normal text-stone-500 tabular-nums dark:text-stone-400">
              <span className="sr-only">Item </span>
              {agendaItemNumbers(agenda).get(item.id)}
            </span>
            <InlineMarkdown>{item.name}</InlineMarkdown>
          </p>
          {item.presenterIds.map((pid) => (
            <UserBadge
              key={pid}
              user={users[pid]}
              size={spacing(4.5)}
              className="text-sm text-stone-600 dark:text-stone-300"
            />
          ))}
        </div>
        {item.durationMs != null && item.durationMs > 0 && (
          <DurationPill durationMs={item.durationMs} isPast={false} pastCapacity={false} className="mt-0.5 shrink-0" />
        )}
      </div>
    </div>
  );
}

/** What there is to do with a concluded meeting's log: export it, or read it on the Log tab. */
function LogActions({ meeting, log }: { meeting: MeetingState; log: readonly LogEntry[] }) {
  const loaded = log.length > 0;
  return (
    <div className="presentation-hidden flex gap-2">
      {/* Shown before it can be used, so that its arrival doesn't move the link. */}
      <ActionButton
        onClick={() => exportLog(meeting, log)}
        unavailable={loaded ? undefined : 'The log hasn’t loaded yet'}
        title="Download the log as a Markdown file"
        className="cursor-pointer rounded border border-stone-300 px-3 py-1.5 text-sm font-medium text-stone-700
                   transition-colors not-aria-disabled:hover:bg-stone-100 aria-disabled:cursor-not-allowed
                   aria-disabled:opacity-50 dark:border-stone-600 dark:text-stone-200
                   dark:not-aria-disabled:hover:bg-stone-800"
      >
        Export
      </ActionButton>
      <TabLink href="#log">Read the Log</TabLink>
    </div>
  );
}

/**
 * The status's main action: a link to another tab's fragment, which
 * MeetingPage follows on `hashchange`, as it does for the browser's back
 * button, so this switches tab without being handed a way to.
 */
function TabLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      className="presentation-hidden inline-flex items-center gap-1.5 rounded border border-transparent bg-teal-700 px-3
                 py-1.5 text-sm font-medium text-on-accent transition-colors hover:bg-teal-800"
    >
      {children} <span aria-hidden="true">&rarr;</span>
    </a>
  );
}
