/**
 * The caller's meetings, shown below the field for joining a meeting on the
 * home page and on the page at a link to no meeting (`MeetingNotFound`), for
 * any authenticated user, so a returning user can find their way back into
 * meetings they've taken part in (as a chair, presenter, or queue speaker, or
 * by joining). They are in 3 lists, by how far along each is: **In progress**,
 * **Coming up**, and **Concluded**.
 *
 * Each row leads with the meeting's title, tagged "Chair" or "Presenter" when
 * the caller chairs the meeting or presents in it. A live meeting, which is one
 * that anyone is connected to right now and that hasn't concluded, says how
 * many are connected and what is being discussed; any other says when it was
 * last active.
 */

import { useId } from 'react';
import { Link } from 'react-router-dom';
import { userKey, type MeetingStatus, type MyMeetingSummary } from '@tcq/shared';
import { useAuth } from '../contexts/AuthContext.js';
import { usePolled } from '../hooks/usePolled.js';
import { sectionHeading } from '../lib/headingStyles.js';
import { RelativeTime } from '../lib/RelativeTime.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';

/**
 * The lists, in the order they are shown: the meetings that the user is most
 * likely to be coming back to first, and those that are over last.
 */
const LISTS: readonly { status: MeetingStatus; heading: string }[] = [
  { status: 'in-progress', heading: 'In progress' },
  { status: 'not-started', heading: 'Coming up' },
  { status: 'concluded', heading: 'Concluded' },
];

/** A row, positioned so its title's link can stretch over it (see `MeetingLink`), and highlighted on hover. */
const ROW_CLASSES = 'relative px-4 py-3 transition-colors hover:bg-stone-100 dark:hover:bg-stone-700/60';

export function MyMeetingsPanel() {
  // The dev user-switcher, and signing in as somebody else in another tab,
  // change the user without reloading the page. The key then starts the lists
  // afresh, so that nothing fetched for one user can appear for the next.
  const { user } = useAuth();
  return user && <MeetingLists key={userKey(user)} />;
}

/** The lists of the signed-in user's meetings. */
function MeetingLists() {
  // Asked for again every 10 seconds, which is also how meetings move between
  // the lists. A failure shows nothing: the panel is best-effort discovery, and
  // a transient network blip shouldn't paint an error onto the home page.
  const { data: meetings } = usePolled<MyMeetingSummary[]>('/api/my-meetings');

  // Hide everything until the meetings arrive and when the caller has no
  // associated meetings — empty lists are just noise on the join screen for a
  // brand-new user.
  if (!meetings || meetings.length === 0) {
    return null;
  }

  return (
    <div className="mt-8 space-y-8">
      {LISTS.map(({ status, heading }) => (
        <MeetingList key={status} heading={heading} meetings={meetings.filter((m) => m.status === status)} />
      ))}
    </div>
  );
}

/** A concluded meeting isn't live, even while people still have it open. */
function isLive(meeting: MyMeetingSummary): boolean {
  return meeting.currentConnections > 0 && meeting.status !== 'concluded';
}

/**
 * One of the lists, or nothing when it has no meetings. Live meetings come
 * first, so that one filling up before it starts isn't below those whose
 * agendas have been edited since its own. Otherwise they keep the order the
 * server gives them in, which is most recently active first.
 */
function MeetingList({ heading, meetings }: { heading: string; meetings: MyMeetingSummary[] }) {
  const headingId = useId();
  if (meetings.length === 0) return null;
  const ordered = [...meetings.filter(isLive), ...meetings.filter((m) => !isLive(m))];
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className={`mb-3 ${sectionHeading}`}>
        {heading}
      </h2>
      {/* One bordered box, with a rule between its rows. */}
      <ul
        className="divide-y divide-stone-200 overflow-hidden rounded-card border border-stone-200 bg-white shadow-sm
                   dark:divide-stone-700 dark:border-stone-700 dark:bg-stone-800"
      >
        {ordered.map((m) =>
          isLive(m) ? <LiveMeetingRow key={m.id} meeting={m} /> : <QuietMeetingRow key={m.id} meeting={m} />,
        )}
      </ul>
    </section>
  );
}

/**
 * The meeting's title, linking to the meeting. Its `::after` stretches over
 * the nearest positioned ancestor, the row, so all of it is clickable while
 * screen readers meet a single link, named by the title. The focus ring is
 * drawn inside that overlay, whose corners match the list's, 1px inside its
 * border, in the first and last rows, so that the list doesn't cut it off.
 */
function MeetingLink({ meeting, className }: { meeting: MyMeetingSummary; className: string }) {
  return (
    <Link
      to={`/meeting/${encodeURIComponent(meeting.id)}`}
      className={`min-w-0 [overflow-wrap:anywhere] after:absolute after:inset-0 focus-visible:outline-none
                  in-[li:first-child]:after:rounded-t-[calc(var(--radius-card)-1px)]
                  in-[li:last-child]:after:rounded-b-[calc(var(--radius-card)-1px)]
                  focus-visible:after:focus-ring focus-visible:after:-outline-offset-2 ${className}`}
    >
      {meeting.title}
    </Link>
  );
}

/**
 * Lays out a row's `MeetingLink` and `RoleTag`. A tag that doesn't fit
 * beside the title wraps onto a line of its own, flush with the title: a
 * flex gap, unlike a margin, only separates items that share a line.
 */
const TITLE_LINE_CLASSES = 'flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1';

/**
 * The caller's role in the meeting, as a small outlined tag after its title,
 * or nothing when they neither chair it nor present in it. Neutral, so it
 * reads apart from the green of a live meeting's status and the teal of
 * Rejoin, and outlined, so it stays clear on the row's hover fill. It sits
 * under the title's link overlay, so clicking it opens the meeting.
 */
function RoleTag({ role }: { role: MyMeetingSummary['role'] }) {
  if (role === undefined) return null;
  return (
    <span
      className="rounded-full border border-stone-300 px-2 text-xs leading-5 font-medium text-stone-600 select-none
                 dark:border-stone-600 dark:text-stone-300"
    >
      {role === 'chair' ? 'Chair' : 'Presenter'}
    </span>
  );
}

/**
 * A meeting someone is connected to right now. Its title leads, then a
 * green pill saying in words that it is live and how many are connected,
 * then what is being discussed, with Rejoin beside it. On phones the title
 * takes the whole first row, and the pill moves down to Rejoin's row; from
 * `sm` up it sits beside the title.
 *
 * Rows are spaced by top margins rather than a row gap, so that a meeting
 * with no item under discussion leaves no empty gap where that line would be.
 */
function LiveMeetingRow({ meeting }: { meeting: MyMeetingSummary }) {
  return (
    <li
      className={`${ROW_CLASSES} grid grid-cols-[minmax(0,1fr)_auto] gap-x-3
                  [grid-template-areas:'title_title'_'now_now'_'status_rejoin']
                  sm:[grid-template-areas:'title_status'_'now_rejoin']`}
    >
      <div className={`${TITLE_LINE_CLASSES} [grid-area:title]`}>
        <MeetingLink meeting={meeting} className="text-base font-semibold text-stone-900 dark:text-stone-100" />
        <RoleTag role={meeting.role} />
      </div>
      {/* On wider screens, level with the title's first line, which is as tall as the pill. */}
      <span
        className="mt-2 inline-flex items-center gap-1.5 self-center justify-self-start whitespace-nowrap rounded-full
                   bg-green-50 contrast-edge px-2.5 py-0.5 text-sm font-medium text-green-700 select-none [grid-area:status] sm:mt-0
                   sm:self-start sm:justify-self-end dark:bg-green-950/60 dark:text-green-400"
      >
        <span aria-hidden="true" className="h-2 w-2 rounded-full bg-green-500" />
        Live · {meeting.currentConnections} connected
      </span>
      {meeting.currentAgendaItemName !== undefined && (
        <p className="mt-1.5 min-w-0 text-sm text-stone-700 [grid-area:now] dark:text-stone-300 [overflow-wrap:anywhere]">
          <span className="text-stone-600 dark:text-stone-300">Now:</span>{' '}
          {plainDisplayText(meeting.currentAgendaItemName)}
        </p>
      )}
      {/* On wider screens, level with the last line of what is being discussed. */}
      <RejoinButton live className="mt-2 self-center justify-self-end [grid-area:rejoin] sm:mt-1.5 sm:self-end" />
    </li>
  );
}

/** A meeting nobody is connected to, or one that has concluded, with when it was last active. */
function QuietMeetingRow({ meeting }: { meeting: MyMeetingSummary }) {
  return (
    <li className={`${ROW_CLASSES} flex items-center justify-between gap-4`}>
      <div className="min-w-0">
        <div className={TITLE_LINE_CLASSES}>
          <MeetingLink meeting={meeting} className="font-medium text-stone-900 dark:text-stone-100" />
          <RoleTag role={meeting.role} />
        </div>
        {/* A meeting titled with its ID would repeat it. */}
        {meeting.title !== meeting.id && (
          <p className="text-sm text-stone-600 dark:text-stone-300 [overflow-wrap:anywhere]">{meeting.id}</p>
        )}
      </div>
      {/* Stacked on phones, to leave the title more of the row. */}
      <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-4">
        <RelativeTime timestamp={meeting.lastActivity} className="text-sm text-stone-600 dark:text-stone-300" />
        <RejoinButton live={false} />
      </div>
    </li>
  );
}

/**
 * "Rejoin", drawn as a button but hidden from screen readers, because the
 * title's link already covers the whole row. A live meeting's is filled
 * teal; a quiet one's, less urgent, is outlined, at the same height.
 * `className` places it in its row.
 */
function RejoinButton({ live, className = '' }: { live: boolean; className?: string }) {
  const colours = live
    ? 'bg-teal-700 py-1 text-on-accent'
    : 'border border-stone-300 bg-white py-[3px] text-stone-700 dark:border-stone-600 dark:bg-stone-900 dark:text-stone-200';
  return (
    <span aria-hidden="true" className={`shrink-0 rounded px-3 text-sm font-medium ${colours} ${className}`}>
      Rejoin
    </span>
  );
}
