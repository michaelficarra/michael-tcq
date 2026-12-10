/**
 * The now card: the top of the Queue tab, which answers what everyone
 * glances up to check. Which agenda item is running, and how is it doing
 * against its estimate? Who is speaking, in what role, for how long, and on
 * whose topic? Who is up next?
 *
 * Top to bottom:
 * - **Agenda strip**: the current item's number (as the Agenda tab numbers
 *   it), name, and presenters, over a bar measuring the time used against
 *   the item's estimate (`AgendaProgress`). Participants also get Request
 *   Poll here; chairs start polls from the chair dock. While a poll runs,
 *   its pill takes that place on wider screens, so anyone who hid the poll
 *   can bring it back (see `PollPill`).
 * - **Speaker hero**: the speaker's avatar and name, chips marking a
 *   presenter of the item and the type of their turn unless it is a new
 *   topic, a large timer, and what they queued to say, set larger than
 *   anything else on the tab.
 * - **Topic line**: the topic being discussed, as a single line of context,
 *   except while the person who introduced it holds the floor, when the
 *   speaker hero already shows it.
 * - **Up next**: the head of the queue, with its type, for everyone; the
 *   chair dock, which previews the same person beside Next Speaker, is
 *   hidden in presentation mode.
 *
 * Presentation mode draws the card as it is, scaled up with the rest of the
 * tab on the presentation stage (see `.tcq-stage` in index.css), but without
 * Request Poll. Its avatars are sized on the spacing scale, as the stage
 * scales that but not lengths in pixels.
 *
 * Each part is a region labelled by its own heading, so assistive technology
 * (and the tests) find "Agenda Item", "Speaking", "Topic", and "Up Next".
 * The agenda strip's heading is visually hidden, as the item's name heads it.
 *
 * A meeting can't start until its agenda has an item to start on. Until
 * then, the strip says there is no agenda yet, and in place of the idle
 * speaker hero the card says what happens next: chairs are told to add items
 * and then start, with a link to the Agenda tab, and participants that the
 * chairs are preparing the agenda. Speaking and Up Next are left out while
 * they would name nobody, since the only entry the queue takes then is a
 * Point of Order.
 *
 * On a phone the card condenses, so that the queue starts higher up: the
 * item's name truncates to one line, its presenters and expected end are
 * left out, the bar sits beside the elapsed time, and the "Speaking" heading
 * is left to screen readers. The speaker's topic still wraps in full. Once
 * the card has scrolled away, QueuePanel shows the now strip (`NowStrip`) in
 * its place; `data-now-card` marks the card for it to watch.
 */

import type { AgendaItem, User } from '@tcq/shared';
import { formatShortDuration, isAgendaItem, roundToMinutes, userDisplayName, userKey, userLabel } from '@tcq/shared';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { useNow } from '../lib/secondClock.js';
import { spacing } from '../lib/spacing.js';
import { speakerTimerStart } from '../lib/speakerTimer.js';
import { formatDeadline } from '../lib/timeFormat.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { CountUpTimer } from './CountUpTimer.js';
import { EomPill } from './EomPill.js';
import { EomSupport } from './EomSupport.js';
import { CHIP_CLASSES, EntryTypeChip } from './entryTypes.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { PollPill } from './PollSummary.js';
import { UserAvatar, UserBadge, UserName } from './UserBadge.js';

/** The small uppercase label that heads each part of the card below the agenda strip. */
const LABEL_CLASSES = 'text-xs font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400 select-none';

/** The tinted band behind the agenda strip and the Up Next row. */
const BAND_CLASSES = 'bg-stone-50 dark:bg-stone-800/60';

/** A user's name, or "unknown" for someone the meeting has no record of. */
function nameOf(user: User | undefined): string {
  return user ? userDisplayName(user) : 'unknown';
}

interface NowCardProps {
  /** Open the poll setup form, in which a participant requests a poll. */
  onRequestPoll: () => void;
  /** Show the running poll, which the viewer may have hidden. */
  onShowPoll: () => void;
}

export function NowCard({ onRequestPoll, onShowPoll }: NowCardProps) {
  const { meeting, user } = useMeetingState();
  const isChair = useIsChair();

  if (!meeting) return null;

  const { current, users } = meeting;
  const viewerKey = user ? userKey(user) : null;

  // The current item, and its number as the Agenda tab shows it.
  const agendaItem = meeting.agenda.find(
    (entry): entry is AgendaItem => isAgendaItem(entry) && entry.id === current.agendaItemId,
  );
  const itemNumber = agendaItem && agendaItemNumbers(meeting.agenda).get(agendaItem.id);

  // The topic's timer runs from the topic group's first turn.
  const topicStartTime = current.topicSpeakers[0]?.startTime;
  const speakerStartTime = speakerTimerStart(current);

  const speaker = current.speaker;
  const topic = current.topic;
  const headId = meeting.queue.orderedIds[0];
  const head = headId ? meeting.queue.entries[headId] : undefined;

  // Start Meeting needs an item to start on (see MeetingFooter), so until the
  // agenda has one, the card says what has to happen first.
  const awaitingAgenda = !current.startedAt && !meeting.agenda.some(isAgendaItem);

  // Participants can't start a poll, but they can propose one for a chair
  // to approve.
  const canRequestPoll = !isChair && user !== null && agendaItem !== undefined && !meeting.poll;

  return (
    <div
      data-now-card
      className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-sm
                 dark:border-stone-700 dark:bg-stone-900"
    >
      {/* --- Agenda strip --- */}
      <section
        aria-labelledby="agenda-item-heading"
        className={`border-b border-stone-200 px-4 py-3 dark:border-stone-700 ${BAND_CLASSES}`}
      >
        <h2 id="agenda-item-heading" className="sr-only">
          Agenda Item
        </h2>
        {agendaItem ? (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <p className="min-w-0 font-semibold text-stone-800 max-sm:flex-1 max-sm:truncate dark:text-stone-100">
                <span className="font-normal tabular-nums text-stone-500 dark:text-stone-400">
                  <span className="sr-only">Item </span>
                  {itemNumber}
                </span>
                <span aria-hidden="true" className="mx-1.5 font-normal text-stone-400 dark:text-stone-500">
                  ·
                </span>
                <InlineMarkdown>{agendaItem.name}</InlineMarkdown>
              </p>
              {agendaItem.presenterIds.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 text-sm text-stone-600 max-sm:hidden dark:text-stone-300">
                  {agendaItem.presenterIds.map((pid) => (
                    <UserBadge key={pid} user={users[pid]} size={spacing(4.5)} />
                  ))}
                </div>
              )}
              {canRequestPoll && (
                <button
                  type="button"
                  onClick={onRequestPoll}
                  className="presentation-hidden ml-auto inline-flex h-7 cursor-pointer items-center rounded border
                             border-stone-300 bg-white px-2.5 text-xs text-stone-600 transition-colors hover:bg-stone-100
                             dark:border-stone-600 dark:bg-stone-900 dark:text-stone-400 dark:hover:bg-stone-800"
                >
                  Request Poll
                </button>
              )}
              <PollPill onShow={onShowPoll} className="ml-auto" />
            </div>
            {current.agendaItemStartTime && (
              <AgendaProgress
                since={current.agendaItemStartTime}
                estimateMs={agendaItem.durationMs}
                className="mt-2 text-sm"
              />
            )}
          </>
        ) : (
          // Without a current item, `startedAt` tells a concluded meeting
          // (the chair advanced past the last item) from one not yet started.
          // Adding an agenda item to a concluded meeting starts it (server-side).
          // A poll can outlast the agenda, so its pill has a place here too.
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            {awaitingAgenda ? (
              <p className="font-semibold text-stone-800 dark:text-stone-100">No agenda yet</p>
            ) : (
              <p className="text-stone-500 dark:text-stone-400">
                {current.startedAt ? (
                  <>Meeting concluded &mdash; add a new agenda item to continue.</>
                ) : (
                  <>Waiting for the meeting to start&hellip;</>
                )}
              </p>
            )}
            <PollPill onShow={onShowPoll} className="ml-auto" />
          </div>
        )}
      </section>

      <div className="space-y-3 px-4 py-4">
        {/* --- What happens next, while there is no agenda to start --- */}
        {awaitingAgenda &&
          (isChair ? (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <p className="text-stone-700 dark:text-stone-200">Add agenda items, then start the meeting.</p>
              {/* A link to the tab's fragment, which MeetingPage follows on
                  `hashchange`, as it does for the browser's back button,
                  so this switches tab without being handed a way to. */}
              <a
                href="#agenda"
                className="presentation-hidden inline-flex items-center gap-1.5 rounded bg-teal-700 px-3 py-1.5 text-sm
                           font-medium text-white transition-colors hover:bg-teal-800"
              >
                Go to Agenda <span aria-hidden="true">&rarr;</span>
              </a>
            </div>
          ) : (
            <p className="text-stone-700 dark:text-stone-200">The chairs are preparing the agenda.</p>
          ))}

        {/* --- Speaker hero --- */}
        {(speaker || !awaitingAgenda) && (
          <section aria-labelledby="speaking-heading">
            {speaker ? (
              <>
                <div className="flex items-start gap-3 max-sm:items-center">
                  <UserAvatar user={users[speaker.userId]} size={spacing(12)} />
                  <div className="min-w-0 flex-1">
                    <h2 id="speaking-heading" className={`${LABEL_CLASSES} max-sm:sr-only`}>
                      Speaking
                    </h2>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <UserName
                        user={users[speaker.userId]}
                        markSize={spacing(5)}
                        className="text-lg font-semibold text-stone-900 dark:text-stone-50"
                        organisationClassName="text-base font-normal"
                      />
                      {/* The item's presenters are labelled on every turn they
                          take. A new topic is the plain reason to hold the
                          floor, so that type goes unlabelled, and so does the
                          opening turn the first presenter is given when the
                          item starts, which is nominally one. */}
                      {agendaItem?.presenterIds.includes(speaker.userId) && (
                        <span
                          className={`${CHIP_CLASSES} bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300`}
                        >
                          Presenter
                        </span>
                      )}
                      {speaker.type !== 'topic' && <EntryTypeChip type={speaker.type} />}
                      {speaker.eom && (
                        <EomSupport
                          supporters={speaker.supporters}
                          users={users}
                          viewerKey={viewerKey}
                          avatarSize={spacing(4.5)}
                        />
                      )}
                    </div>
                  </div>
                  {speakerStartTime && (
                    <CountUpTimer
                      since={speakerStartTime}
                      className="shrink-0 text-3xl leading-none font-bold text-stone-900 sm:text-4xl dark:text-stone-50"
                    />
                  )}
                </div>
                <p className="mt-3 text-base text-stone-800 sm:text-xl dark:text-stone-100">
                  {speaker.eom && <EomPill className="mr-1.5" />}
                  <InlineMarkdown>{speaker.topic}</InlineMarkdown>
                </p>
              </>
            ) : (
              <>
                <h2 id="speaking-heading" className={LABEL_CLASSES}>
                  Speaking
                </h2>
                <p className="text-stone-500 dark:text-stone-400">
                  Nobody speaking yet&hellip; enter the queue to get started
                </p>
              </>
            )}
          </section>
        )}

        {/* --- Topic line: hidden while the topic's own introducer speaks --- */}
        {topic && topic.speakerId !== speaker?.id && (
          <section
            aria-labelledby="topic-heading"
            className="flex items-center gap-2 border-t border-stone-100 pt-3 text-sm text-stone-600
                       dark:border-stone-800 dark:text-stone-300"
          >
            <h2 id="topic-heading" className={`shrink-0 ${LABEL_CLASSES}`}>
              Topic
            </h2>
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <UserAvatar user={users[topic.userId]} size={spacing(4.5)} />
              {/* On phones the avatar stands in for the name, which stays
                  available to screen readers. */}
              <span
                className="sr-only font-medium text-stone-700 sm:not-sr-only sm:shrink-0 dark:text-stone-200"
                title={users[topic.userId] && userLabel(users[topic.userId])}
              >
                {nameOf(users[topic.userId])}
              </span>
              <span aria-hidden="true" className="hidden text-stone-400 sm:inline dark:text-stone-500">
                ·
              </span>
              <span className="min-w-0 truncate" title={plainDisplayText(topic.topic)}>
                {topic.eom && <EomPill className="mr-1.5" />}
                <InlineMarkdown>{topic.topic}</InlineMarkdown>
              </span>
              {topic.eom && (
                <EomSupport
                  supporters={topic.supporters}
                  users={users}
                  viewerKey={viewerKey}
                  avatarSize={spacing(4.5)}
                  className="shrink-0"
                />
              )}
            </span>
            {topicStartTime && (
              <CountUpTimer since={topicStartTime} className="shrink-0 text-xs text-stone-600 dark:text-stone-300" />
            )}
          </section>
        )}
      </div>

      {/* --- Up next --- */}
      {(head || !awaitingAgenda) && (
        <section
          aria-labelledby="up-next-heading"
          className={`flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-stone-200 px-4 py-2 text-sm
                      text-stone-700 dark:border-stone-700 dark:text-stone-200 ${BAND_CLASSES}`}
        >
          <h2 id="up-next-heading" className={`mr-1 ${LABEL_CLASSES}`}>
            Up Next
          </h2>
          {head ? (
            <>
              <EntryTypeChip type={head.type} />
              <UserBadge user={users[head.userId]} size={spacing(4.5)} />
            </>
          ) : (
            <span className="text-stone-500 dark:text-stone-400">Nobody in the queue</span>
          )}
        </section>
      )}
    </div>
  );
}

interface AgendaProgressProps {
  /** ISO timestamp when the item started. */
  since: string;
  /** The item's estimate in milliseconds; absent or zero when it has none. */
  estimateMs?: number;
  /** Additional CSS classes for the row, including its text size, which the row inherits otherwise. */
  className?: string;
}

/**
 * The agenda strip's measure of the current item's time: the elapsed time
 * "of" the item's estimate, a bar filling towards the estimate, and when the
 * item is expected to end. Once the estimate is exceeded the bar is full
 * and red, the elapsed time is set in bold red, and the expected end is
 * dropped, since the elapsed time against the estimate already shows the
 * overrun. An item without an estimate shows only its elapsed time.
 *
 * On a phone the expected end is left out, for room. The bar is decorative:
 * the text beside it carries the same information.
 */
export function AgendaProgress({ since, estimateMs, className = '' }: AgendaProgressProps) {
  const now = useNow();
  const startMs = new Date(since).getTime();
  const elapsed = now - startMs;
  const estimate = estimateMs != null && estimateMs > 0 ? estimateMs : undefined;
  const isOver = estimate !== undefined && elapsed > estimate;

  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-stone-500 dark:text-stone-400 ${className}`}>
      <span className="whitespace-nowrap">
        <CountUpTimer
          since={since}
          className={
            isOver ? 'font-bold text-red-700 dark:text-red-400' : 'font-medium text-stone-700 dark:text-stone-200'
          }
        />{' '}
        <span>{estimate !== undefined ? `of ${formatShortDuration(roundToMinutes(estimate))}` : 'elapsed'}</span>
      </span>
      {estimate !== undefined && (
        <span
          aria-hidden="true"
          className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-stone-200 dark:bg-stone-700"
        >
          {/* Steps once a second, with no transition: animating the width
              would lay the page out on every frame for as long as the item
              runs, and at any realistic estimate a step is under a pixel. */}
          <span
            className={`block h-full rounded-full ${isOver ? 'bg-red-600 dark:bg-red-500' : 'bg-teal-600 dark:bg-teal-400'}`}
            style={{ width: `${Math.min(100, Math.max(0, (elapsed / estimate) * 100))}%` }}
          />
        </span>
      )}
      {estimate !== undefined && !isOver && (
        // The deadline's wall-clock time, with a day suffix when it falls on
        // another day.
        <span className="max-sm:hidden">
          expected to end by {formatDeadline(new Date(startMs + estimate).toISOString(), now)}
        </span>
      )}
    </div>
  );
}
