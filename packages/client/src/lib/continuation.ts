/**
 * Working out what the dialog that ends an agenda item offers, and what the step
 * then leads to: a choice of what comes next, and a continuation of the item,
 * whether to offer one and where it can go. The server makes the same changes
 * to the agenda itself (see `MeetingManager.nextAgendaItem`).
 */

import {
  continuationName,
  currentAgendaItem,
  endsSession,
  insertAfter,
  isAgendaItem,
  isSession,
  itemsToCome,
  moveAfter,
  MS_PER_MINUTE,
  nextAgendaItem,
  roundToMinutes,
  sessionOf,
  type AgendaItem,
  type MeetingState,
  type Session,
} from '@tcq/shared';
import { computeContainment } from './containment.js';

/** What the meeting's place in its agenda is worked out from. */
type AgendaPosition = Pick<MeetingState, 'agenda' | 'current'>;

/** How little of an item's estimate is left when a continuation of it is first offered. */
const NEARLY_OVER_MS = MS_PER_MINUTE;

/** The shortest estimate suggested for a continuation, in minutes. */
const MIN_SUGGESTED_MINUTES = 15;

/** How much of the current item's estimate is left at `now`, which is negative once it is over, or undefined without one. */
function timeLeft({ agenda, current }: AgendaPosition, now: number): number | undefined {
  const estimate = currentAgendaItem({ agenda, current })?.durationMs;
  if (!estimate || current.agendaItemStartTime === undefined) return undefined;
  return estimate - (now - Date.parse(current.agendaItemStartTime));
}

/**
 * Whether the current item looks unfinished at `now`: somebody is still waiting
 * to speak about it, or it has had all its time, give or take a minute.
 */
export function continuationDue(meeting: AgendaPosition & Pick<MeetingState, 'queue'>, now: number): boolean {
  if (!currentAgendaItem(meeting)) return false;
  return meeting.queue.orderedIds.length > 0 || (timeLeft(meeting, now) ?? Infinity) <= NEARLY_OVER_MS;
}

/** The estimate to suggest for the current item's continuation, in minutes: the time it has left, unless that is short. */
export function suggestedEstimate(meeting: AgendaPosition, now: number): number {
  return Math.max(MIN_SUGGESTED_MINUTES, roundToMinutes(timeLeft(meeting, now) ?? 0));
}

/**
 * `meeting` with its agenda as it will be as the current item ends, if the item
 * `id` has been chosen to come next: with that item just after the current one.
 * It is `meeting` itself if none has, or if that one is no longer to come.
 */
export function withItemNext(meeting: MeetingState, id: string | undefined): MeetingState {
  const { agendaItemId } = meeting.current;
  if (id === undefined || agendaItemId === undefined) return meeting;
  if (!itemsToCome(meeting).some((item) => item.id === id)) return meeting;
  return { ...meeting, agenda: moveAfter(meeting.agenda, id, agendaItemId) };
}

/** The item that comes after the current one, if any, and whether the meeting pauses before it (see `endsSession`). */
export interface NextStep {
  starting: AgendaItem | undefined;
  pauses: boolean;
}

/** Stands in for the ID that the server gives a continuation. */
const CONTINUATION_ID = 'continuation';

/**
 * What ending the current item leads to, once its continuation is on the agenda
 * just after the entry `afterId`, or without one if that is undefined.
 */
export function nextStep(meeting: AgendaPosition, afterId?: string): NextStep {
  const item = currentAgendaItem(meeting);
  let { agenda } = meeting;
  if (item && afterId !== undefined) {
    const { presenterIds } = item;
    const name = continuationName(item.name);
    agenda = insertAfter(agenda, { kind: 'item', id: CONTINUATION_ID, name, presenterIds }, afterId);
  }
  const position = { agenda, current: meeting.current };
  return { starting: nextAgendaItem(position), pauses: endsSession(position) };
}

/** What a chair has chosen about the current item's continuation, whether or not they go on to add it. */
export interface ContinuationDraft {
  /**
   * The session that it goes at the end of, or undefined until one is chosen.
   * Until then, and if that session goes, the default is used (see
   * `defaultContinuationPlace`).
   */
  sessionId?: string;
  /** The estimate in minutes, as typed, or undefined until the chair first looks at adding a continuation. */
  minutes?: string;
}

/** Somewhere that the current item's continuation can go. */
export interface ContinuationPlace {
  /** The session at whose end it is, or undefined for the end of an agenda without sessions. */
  session: Session | undefined;
  /** The entry that the continuation goes just after. */
  afterId: string;
}

/**
 * Where the current item's continuation can go: the end of each session from the
 * one the item is in, or of an agenda without sessions. A place where it would
 * start as soon as the item ends is left out, as that isn't coming back to it
 * later. On the last item, that can leave none.
 */
export function continuationPlaces(meeting: AgendaPosition): ContinuationPlace[] {
  const item = currentAgendaItem(meeting);
  if (!item) return [];
  const { agenda } = meeting;
  const places: ContinuationPlace[] = [{ session: sessionOf(agenda, item.id), afterId: item.id }];
  for (const entry of agenda.slice(agenda.indexOf(item) + 1)) {
    if (isSession(entry)) places.push({ session: entry, afterId: entry.id });
    else places[places.length - 1].afterId = entry.id;
  }
  // The items above the first session have no name to be offered under.
  const named = places.filter(({ session }) => session !== undefined || places.length === 1);
  return named.filter(({ afterId }) => {
    const { starting, pauses } = nextStep(meeting, afterId);
    return starting?.id !== CONTINUATION_ID || pauses;
  });
}

/** Which of `places` to suggest: the next session, when people are fresh, or else the only one there is. */
export function defaultContinuationPlace(
  { agenda, current }: AgendaPosition,
  places: readonly ContinuationPlace[],
): ContinuationPlace | undefined {
  const currentSession = sessionOf(agenda, current.agendaItemId);
  return places.find(({ session }) => session !== currentSession) ?? places[0];
}

/**
 * The time that each session's items take, in milliseconds, by the session's ID,
 * for a chair to see where a continuation fits. The current item counts as
 * ending at `now`, as adding its continuation ends it: one that ends early
 * leaves its session more time than the agenda shows until then.
 */
export function sessionTotalsOnceEnded({ agenda, current }: AgendaPosition, now: number): Map<string, number> {
  const { agendaItemId, agendaItemStartTime } = current;
  if (agendaItemStartTime === undefined) return computeContainment(agenda).runTotal;
  const durationMs = now - Date.parse(agendaItemStartTime);
  return computeContainment(
    agenda.map((entry) => (entry.id === agendaItemId && isAgendaItem(entry) ? { ...entry, durationMs } : entry)),
  ).runTotal;
}
