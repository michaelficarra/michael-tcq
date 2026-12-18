/**
 * The now card: the top of the Queue tab, which answers what everyone
 * glances up to check. Which agenda item is running, and how is it doing
 * against its estimate? Who is speaking, in what role, for how long, and on
 * whose topic? Who is up next?
 *
 * Top to bottom:
 * - **Agenda strip**: the current item's number (as the Agenda tab numbers
 *   it), name, and presenters, over a bar measuring the time used against
 *   the item's estimate (`AgendaProgress`). While there is room to open the
 *   agenda beside the queue, the strip is the switch that opens it (see
 *   `AgendaSwitch`); while that is open, it has what the strip says, and the
 *   strip is left out.
 * - **Speaker hero**: the speaker's avatar and name, chips marking a
 *   presenter of the item and the type of their turn unless it is a new
 *   topic, a large timer, and what they queued to say, set larger than
 *   anything else on the tab. If they were called while still writing it, or
 *   the viewer was editing it, the editor is here instead, having moved from
 *   the entry's row, except on phones (see `SpeakerTopic`). During the viewer's
 *   own turn the heading reads "You’re speaking", and this part and the topic
 *   line have a teal tint, and the teal edge that marks the viewer's own
 *   entries in the queue.
 *
 *   The author of an EOM entry has asked not to speak, so once it is called
 *   this part is headed "Message from", or "Your message" to its author, and
 *   has no timer.
 * - **Topic line**: the topic being discussed, as a single line of context,
 *   except while the person who introduced it holds the floor, when the
 *   speaker hero already shows it.
 * - **Up next**: the head of the queue, with its type, for everyone.
 *
 * Presentation mode draws the card as it is, scaled up with the rest of the
 * tab on the presentation stage (see `.tcq-stage` in index.css), with 3
 * exceptions. It never holds an editor, as the stage has nothing to act on. As
 * a whole room is reading it, it doesn't mark a turn as the viewer's own, or
 * tell a chair what to do while no item is current. And it leaves out Up next,
 * as the presented queue, which never scrolls away, starts with the same entry
 * just below. Its avatars are sized on the spacing scale, as the stage scales
 * that but not lengths in pixels.
 *
 * Each part is a region labelled by its own heading, so assistive technology
 * (and the tests) find "Agenda item", "Speaking" (or one of the headings that
 * `speakerHeading` gives in its place), "Topic", and "Up next". The agenda
 * strip's heading is visually hidden, as the item's name heads it.
 *
 * While no agenda item is current, before the meeting starts, while it is
 * paused, and after it concludes, the card says where the meeting stands
 * instead (see `MeetingStatus`). Nobody can then speak or be queued, so
 * Speaking and Up next are left out.
 *
 * On a phone the card condenses, so that the queue starts higher up: the
 * item's name truncates to one line, its presenters and expected end are
 * left out, and the bar sits beside the elapsed time. The speaker's topic
 * still wraps in full. Once the card has scrolled away, QueuePanel shows the
 * now strip (`NowStrip`) in its place; `data-now-card` marks the card for it
 * to watch.
 */

import { useId, useRef } from 'react';
import type { CurrentSpeaker, LogEntry } from '@tcq/shared';
import { currentAgendaItem, userKey } from '@tcq/shared';
import { useIsChair, useMeetingState } from '../contexts/MeetingContext.js';
import { usePointsOfOrder } from '../contexts/PointsOfOrderContext.js';
import { useTopicEditing } from '../contexts/TopicDraftsContext.js';
import { useFormsInSheet } from '../contexts/FormSheetContext.js';
import type { AgendaBesideState } from '../hooks/useAgendaBeside.js';
import { useAbandonEntry } from '../hooks/useAbandonEntry.js';
import { useDisconnectedReason } from '../hooks/useDisconnectedReason.js';
import { useIsOwnTurn } from '../hooks/useIsOwnTurn.js';
import { agendaItemNumbers } from '../lib/agendaNumbers.js';
import { calledHint } from '../lib/calledHint.js';
import { subheading, subheadingType } from './ui/headingStyles.js';
import { idleStatus } from '../lib/idleStatus.js';
import { pressAnywhere } from '../lib/pressAnywhere.js';
import { ownTurn } from '../lib/rowStyles.js';
import { spacing } from '../lib/spacing.js';
import { speakerHeading } from '../lib/speakerHeading.js';
import { speakerTimerStart } from '../lib/speakerTimer.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ActionButton } from './ui/ActionButton.js';
import { emptyText } from './ui/textStyles.js';
import { AgendaProgress } from './AgendaProgress.js';
import { AgendaSwitch } from './AgendaSwitch.js';
import { CountUpTimer } from './CountUpTimer.js';
import { EomPill } from './EomPill.js';
import { EomSupport } from './EomSupport.js';
import { CHIP_CLASSES, EntryTypeChip } from './entryTypes.js';
import { InlineMarkdown } from './InlineMarkdown.js';
import { MeetingStatus } from './MeetingStatus.js';
import { TopicEditor } from './TopicEditor.js';
import { SheetedTopicEditor } from './SheetedTopicEditor.js';
import { TypingDots } from './TypingDots.js';
import { UserAvatar, UserBadge, UserName } from './UserBadge.js';

/**
 * Cuts the speaker's topic short while the meeting is presented, by how many
 * points of order are up, to leave room for at least 1 queue entry. The sums
 * are for a 16:9 screen, the shallowest that the stage is laid out for, with
 * the bar of a hidden poll below it. A phone held upright has more height.
 */
const PRESENTED_TOPIC_LINES = [
  'line-clamp-5',
  'line-clamp-5 sm:line-clamp-3',
  'line-clamp-5 sm:line-clamp-3',
  'line-clamp-5 sm:line-clamp-2',
  'line-clamp-5 sm:line-clamp-1',
];

interface NowCardProps {
  /** The agenda beside the queue, or `null` while it can't be opened. */
  agendaBeside?: AgendaBesideState | null;
  /** The meeting's log, oldest first (see `useMeetingLog`), for exporting once the meeting has concluded. */
  log: readonly LogEntry[];
  /** Whether the card is on the presentation stage, where there is nothing to act on. */
  presenting?: boolean;
}

export function NowCard({ agendaBeside = null, log, presenting = false }: NowCardProps) {
  const { meeting, user } = useMeetingState();
  const hasFloor = useIsOwnTurn();
  const pointCount = usePointsOfOrder().points.length;

  if (!meeting) return null;

  const { current, users } = meeting;
  const viewerKey = user ? userKey(user) : null;

  // The current item, and its number as the Agenda tab shows it.
  const agendaItem = currentAgendaItem(meeting);
  const itemNumber = agendaItem && agendaItemNumbers(meeting.agenda).get(agendaItem.id);

  const speakerStartTime = speakerTimerStart(current);

  const speaker = current.speaker;
  // On a projector, which a room watches, the turn isn't marked as anybody's own.
  const isOwnTurn = hasFloor && !presenting;
  // The chips' own tints are too close to the teal one to show against it.
  const chipOutline = isOwnTurn ? 'ring-1 ring-quiet contrast-more:ring-0' : '';
  const topic = current.topic;
  const headId = meeting.queue.orderedIds[0];
  const head = headId ? meeting.queue.entries[headId] : undefined;

  const status = idleStatus(meeting);

  return (
    <div
      data-now-card
      className="overflow-hidden rounded-card border border-stone-200 bg-white shadow-sm
                 dark:border-stone-700 dark:bg-stone-900"
    >
      {/* --- Agenda strip, or where the meeting stands without a current item --- */}
      {status && <MeetingStatus status={status} agendaBeside={agendaBeside} log={log} presenting={presenting} />}
      {agendaItem && !agendaBeside?.open && (
        <section
          aria-labelledby="agenda-item-heading"
          onClick={agendaBeside ? pressAnywhere : undefined}
          className={`border-b border-stone-200 px-4 py-3 bg-band dark:border-stone-700 ${
            agendaBeside ? 'flex cursor-pointer items-center gap-3 transition-colors select-none hover:bg-tint' : ''
          }`}
        >
          <h2 id="agenda-item-heading" className="sr-only">
            Agenda item
          </h2>
          {agendaBeside && <AgendaSwitch open={false} onToggle={agendaBeside.toggle} />}
          <div className="min-w-0 flex-1">
            <div
              className={`flex flex-wrap items-center gap-x-3 gap-y-1 ${
                // 1 line, so presenters who would go below the name are left out.
                presenting && pointCount > 0 ? 'sm:h-6 sm:overflow-hidden' : ''
              }`}
            >
              <p
                className={`min-w-0 font-semibold text-title max-sm:flex max-sm:flex-1 ${
                  presenting ? (pointCount > 0 ? 'sm:line-clamp-1' : 'sm:line-clamp-2') : ''
                }`}
              >
                <span className="font-normal tabular-nums text-stone-500 dark:text-stone-400">
                  <span className="sr-only">Item </span>
                  {itemNumber}
                </span>
                <span aria-hidden="true" className="mx-1.5 font-normal text-stone-400 dark:text-stone-500">
                  ·
                </span>
                <InlineMarkdown className="max-sm:truncate">{agendaItem.name}</InlineMarkdown>
              </p>
              {agendaItem.presenterIds.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 text-sm text-body max-sm:hidden">
                  {agendaItem.presenterIds.map((pid) => (
                    <UserBadge key={pid} user={users[pid]} size={spacing(4.5)} />
                  ))}
                </div>
              )}
            </div>
            {current.agendaItemStartTime && (
              <AgendaProgress
                since={current.agendaItemStartTime}
                estimateMs={agendaItem.durationMs}
                className="mt-2 text-sm"
              />
            )}
          </div>
        </section>
      )}

      {!status && (
        <div className={`space-y-3 p-4 ${isOwnTurn ? ownTurn : ''}`}>
          {/* --- Speaker hero --- */}
          <section aria-labelledby="speaking-heading" data-focus-home="">
            {speaker ? (
              <>
                <div className="flex items-start gap-3 max-sm:items-center">
                  <UserAvatar user={users[speaker.userId]} size={spacing(12)} />
                  <div className="min-w-0 flex-1">
                    <h2
                      id="speaking-heading"
                      className={`select-none ${isOwnTurn ? `text-teal-700 dark:text-teal-400 ${subheadingType}` : subheading}`}
                    >
                      {speakerHeading(speaker, isOwnTurn)}
                    </h2>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <UserName
                        user={users[speaker.userId]}
                        markSize={spacing(5)}
                        className="text-lg font-semibold text-strong"
                        organisationClassName="text-base font-normal text-body"
                      />
                      {/* The item's presenters are labelled on every turn they
                          take. A new topic is the plain reason to hold the
                          floor, so that type goes unlabelled, and so does the
                          opening turn the first presenter is given when the
                          item starts, which is nominally one. */}
                      {agendaItem?.presenterIds.includes(speaker.userId) && (
                        <span
                          className={`${CHIP_CLASSES} contrast-edge bg-stone-100 text-label dark:bg-stone-800 ${chipOutline}`}
                        >
                          Presenter
                        </span>
                      )}
                      {speaker.type !== 'topic' && <EntryTypeChip type={speaker.type} className={chipOutline} />}
                      {speaker.eom && (
                        <EomSupport
                          supporters={speaker.supporters}
                          users={users}
                          viewerKey={viewerKey}
                          avatarSize={spacing(4.5)}
                          pressable={!presenting}
                        />
                      )}
                    </div>
                  </div>
                  {speakerStartTime && (
                    <CountUpTimer
                      since={speakerStartTime}
                      className="shrink-0 text-3xl leading-none font-bold text-strong sm:text-4xl"
                    />
                  )}
                </div>
                <div className="mt-3">
                  {presenting ? (
                    <SavedTopic
                      speaker={speaker}
                      className={PRESENTED_TOPIC_LINES[Math.min(pointCount, PRESENTED_TOPIC_LINES.length - 1)]}
                    />
                  ) : (
                    <SpeakerTopic key={speaker.id} speaker={speaker} isOwnTurn={isOwnTurn} />
                  )}
                </div>
              </>
            ) : (
              <>
                <h2 id="speaking-heading" className={`select-none ${subheading}`}>
                  Speaking
                </h2>
                <p className={emptyText}>Nobody is speaking. Enter the queue to get started.</p>
              </>
            )}
          </section>

          {/* --- Topic line: hidden while the topic's own introducer speaks --- */}
          {topic && topic.speakerId !== speaker?.id && (
            <section
              aria-labelledby="topic-heading"
              className={`flex items-center gap-2 border-t pt-3 text-sm text-body dark:border-stone-800
                          ${isOwnTurn ? 'border-teal-100' : 'border-stone-100'}`}
            >
              <h2 id="topic-heading" className={`shrink-0 select-none ${subheading}`}>
                Topic
              </h2>
              {/* On phones, the +1s go below the topic where they would leave it too narrow. */}
              <span className="flex min-w-0 flex-1 items-center gap-x-1.5 gap-y-1 max-sm:flex-wrap">
                <UserAvatar user={users[topic.userId]} size={spacing(4.5)} />
                {/* On phones the avatar stands in for the name, which stays
                  available to screen readers. */}
                <UserName
                  user={users[topic.userId]}
                  markSize={spacing(4.5)}
                  showOrganisation={false}
                  className="sr-only font-medium text-label sm:not-sr-only sm:shrink-0"
                />
                <span aria-hidden="true" className="hidden text-stone-400 sm:inline dark:text-stone-500">
                  ·
                </span>
                <span
                  className="flex max-w-max min-w-0 flex-1 basis-24 items-center gap-1.5"
                  title={plainDisplayText(topic.topic)}
                >
                  {topic.eom && <EomPill />}
                  <InlineMarkdown className="truncate">{topic.topic}</InlineMarkdown>
                </span>
                {topic.eom && (
                  <EomSupport
                    supporters={topic.supporters}
                    users={users}
                    viewerKey={viewerKey}
                    avatarSize={spacing(4.5)}
                    pressable={!presenting}
                    className="shrink-0"
                  />
                )}
              </span>
              <CountUpTimer since={topic.startTime} className="shrink-0 text-xs text-body" />
            </section>
          )}
        </div>
      )}

      {/* --- Up next --- */}
      {!presenting && !status && (
        <section
          aria-labelledby="up-next-heading"
          className={`flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-stone-200 px-4 py-2 text-sm
                      text-label dark:border-stone-700 bg-band`}
        >
          <h2 id="up-next-heading" className={`mr-1 select-none ${subheading}`}>
            Up next
          </h2>
          {head ? (
            <>
              <EntryTypeChip type={head.type} />
              <UserBadge user={users[head.userId]} size={spacing(4.5)} />
            </>
          ) : (
            <span className={emptyText}>Nobody is in the queue.</span>
          )}
        </section>
      )}
    </div>
  );
}

/** What the current speaker queued to say, or typing dots until they have saved it. */
function SavedTopic({ speaker, className = '' }: { speaker: CurrentSpeaker; className?: string }) {
  return (
    <p className={`text-base text-title sm:text-xl ${className}`}>
      {speaker.pending ? (
        <TypingDots disconnected={speaker.disconnected} />
      ) : (
        <>
          {speaker.eom && <EomPill className="mr-1.5" />}
          <InlineMarkdown>{speaker.topic}</InlineMarkdown>
        </>
      )}
    </p>
  );
}

interface SpeakerTopicProps {
  speaker: CurrentSpeaker;
  isOwnTurn: boolean;
}

/**
 * What the current speaker queued to say, as everyone has it, unless the
 * viewer had it open in an editor as the entry was called. That may be the
 * speaker, partway through a new entry or an edit to a saved one, or a chair
 * partway through an edit. The editor is then here, as they left it. Speakers
 * who were writing a new entry in another window can open it here instead.
 *
 * Only a chair can end the turn, so a speaker who gives up on a new entry
 * keeps the floor, with the default topic for its type.
 *
 * On a phone the editor is in a sheet instead (see `FormSheet`), over a card
 * that shows the topic as everyone else has it.
 *
 * Keyed by the turn, so that whether one is being edited says nothing of the
 * next.
 */
function SpeakerTopic({ speaker, isOwnTurn }: SpeakerTopicProps) {
  const abandonEntry = useAbandonEntry();
  const { addedHere } = useMeetingState();
  const isChair = useIsChair();
  const composing = speaker.pending === true && isOwnTurn && addedHere.has(speaker.id);
  const [editing, setEditing] = useTopicEditing(speaker.id, composing, isOwnTurn || isChair);
  const disconnected = useDisconnectedReason();
  const editsInSheet = useFormsInSheet();
  const placeRef = useRef<HTMLDivElement>(null);
  const hintId = useId();

  const saved = (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <SavedTopic speaker={speaker} className="min-w-0" />
      {/* As the entry's menu offered in the queue. */}
      {isOwnTurn && speaker.pending && (
        <ActionButton
          unavailable={disconnected}
          onClick={() => setEditing(true)}
          aria-label="Edit your topic"
          look="outline"
        >
          Edit
        </ActionButton>
      )}
    </div>
  );
  if (!editing) return saved;

  const editor = {
    entry: speaker,
    onSaved: () => setEditing(false),
    onCancel: () => {
      if (speaker.pending) abandonEntry(speaker.id);
      setEditing(false);
    },
  };
  if (editsInSheet) {
    return (
      <div ref={placeRef}>
        {saved}
        <SheetedTopicEditor {...editor} placeRef={placeRef} called />
      </div>
    );
  }
  return (
    <>
      <TopicEditor {...editor} place="card" describedBy={isOwnTurn ? hintId : undefined} />
      {isOwnTurn && (
        <p id={hintId} className="mt-2 text-sm text-body">
          {calledHint(speaker.type)}
        </p>
      )}
    </>
  );
}
