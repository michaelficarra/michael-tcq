/**
 * Test helper for constructing a MeetingState fixture.
 *
 * Accepts overrides on top of sensible defaults (empty users, empty agenda,
 * queue open, no current speaker/topic). Callers pass the nested subobjects
 * directly, `{ queue, current, poll?, ... }`, and of `operational` only the
 * fields that matter to them.
 */
import type { ActivePoll, MeetingState } from '@tcq/shared';
import { asUserKey } from '@tcq/shared';

export interface MakeMeetingDefaults {
  id?: string;
  users?: MeetingState['users'];
  chairIds?: MeetingState['chairIds'];
  agenda?: MeetingState['agenda'];
}

export type MakeMeetingOverrides = Partial<Omit<MeetingState, 'operational'>> & {
  operational?: Partial<MeetingState['operational']>;
};

export function makeMeeting(overrides?: MakeMeetingOverrides, defaults: MakeMeetingDefaults = {}): MeetingState {
  const { queue, current, operational, ...rest } = overrides ?? {};

  return {
    id: defaults.id ?? 'test-meeting',
    title: defaults.id ?? 'test-meeting',
    createdAt: '2026-01-01T00:00:00.000Z',
    participantIds: [],
    users: defaults.users ?? {},
    chairIds: defaults.chairIds ?? [],
    agenda: defaults.agenda ?? [],
    queue: queue ?? { entries: {}, orderedIds: [], closed: false },
    current: current ?? { topicSpeakers: [] },
    operational: {
      lastConnectionTime: '2026-01-01T00:00:00.000Z',
      lastActivityTime: '2026-01-01T00:00:00.000Z',
      maxConcurrent: 0,
      version: 0,
      ...operational,
    },
    ...rest,
  };
}

/**
 * A `current` context for a meeting that is under way — an agenda item is
 * active. The `makeMeeting` default is the pre-start state, in which nothing can
 * be queued, so tests exercising the queue controls need to opt into this
 * instead.
 *
 * Spread it when adding fields (e.g. a current topic) so `agendaItemId`
 * survives: `current: { ...RUNNING_CURRENT, topic: … }`.
 */
export const RUNNING_CURRENT: MeetingState['current'] = {
  topicSpeakers: [],
  startedAt: '2026-01-01T00:00:00.000Z',
  agendaItemId: 'item-1',
};

/** A `current` context for a meeting that has concluded. */
export const CONCLUDED_CURRENT: MeetingState['current'] = {
  topicSpeakers: [],
  startedAt: RUNNING_CURRENT.startedAt,
};

/**
 * A `current` context for a meeting that has paused after the agenda entry with
 * `afterId`, or at the top of the agenda if that is null.
 */
export function pausedAfter(afterId: string | null, since = '2026-01-01T12:00:00.000Z'): MeetingState['current'] {
  return { topicSpeakers: [], startedAt: RUNNING_CURRENT.startedAt, paused: { afterId, since } };
}

/** Convenience: construct an ActivePoll with sensible defaults. */
export function makePoll(overrides?: Partial<ActivePoll>): ActivePoll {
  return {
    options: [],
    reactions: [],
    startTime: '2026-01-01T00:00:00.000Z',
    startChairId: asUserKey(''),
    multiSelect: true,
    ...overrides,
  };
}
