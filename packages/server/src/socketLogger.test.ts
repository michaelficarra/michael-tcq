import { describe, it, expect } from 'vitest';
import type { MeetingState, AgendaItem, Session, QueueEntry, CurrentTopic, CurrentSpeaker } from '@tcq/shared';
import { MS_PER_MINUTE, userKey } from '@tcq/shared';
import { githubUser } from './auth/githubUser.js';
import { denormalisePayload, attributionFields } from './socketLogger.js';

function makeMeeting(): MeetingState {
  const alice = githubUser({ id: 1, login: 'alice' });
  const bob = githubUser({ id: 2, login: 'bob' });

  const agendaItem: AgendaItem = {
    kind: 'item',
    id: 'item-1',
    name: 'Item one',
    presenterIds: [userKey(alice)],
    durationMs: 10 * MS_PER_MINUTE,
  };
  const session: Session = {
    kind: 'session',
    id: 'session-1',
    name: 'Morning session',
    capacity: 60,
  };
  const queueEntry: QueueEntry = {
    id: 'qe-1',
    type: 'topic',
    topic: 'My topic',
    userId: userKey(alice),
  };
  const topic: CurrentTopic = {
    speakerId: 'speaker-1',
    userId: userKey(alice),
    topic: 'Discussing things',
    startTime: '2026-04-22T00:00:00.000Z',
  };
  const speaker: CurrentSpeaker = {
    id: 'speaker-1',
    type: 'topic',
    topic: 'Discussing things',
    userId: userKey(alice),
    source: 'queue',
    startTime: '2026-04-22T00:00:00.000Z',
  };

  return {
    id: 'meeting-x',
    createdAt: '2026-04-22T00:00:00.000Z',
    participantIds: [],
    users: { [userKey(alice)]: alice, [userKey(bob)]: bob },
    chairIds: [userKey(alice)],
    agenda: [agendaItem, session],
    queue: {
      entries: { 'qe-1': queueEntry },
      orderedIds: ['qe-1'],
      closed: false,
    },
    current: { topic, speaker, topicSpeakers: [] },
    operational: {
      lastConnectionTime: '2026-04-22T00:00:00.000Z',
      lastActivityTime: '2026-04-22T00:00:00.000Z',
      maxConcurrent: 0,
      version: 0,
    },
  };
}

describe('denormalisePayload', () => {
  it('replaces agenda:reorder ids with the full agenda entries', () => {
    const meeting = makeMeeting();
    const out = denormalisePayload('agenda:reorder', { id: 'item-1', afterId: 'session-1' }, meeting);
    expect(out).toEqual({
      id: { kind: 'item', id: 'item-1', name: 'Item one', presenterIds: ['github:1'], durationMs: 10 * MS_PER_MINUTE },
      afterId: { kind: 'session', id: 'session-1', name: 'Morning session', capacity: 60 },
    });
  });

  it('preserves null afterId (move-to-start sentinel)', () => {
    const meeting = makeMeeting();
    const out = denormalisePayload('agenda:reorder', { id: 'item-1', afterId: null }, meeting) as {
      id: unknown;
      afterId: unknown;
    };
    expect(out.afterId).toBeNull();
    expect(out.id).toMatchObject({ name: 'Item one' });
  });

  it('replaces queue:remove id with the queue entry', () => {
    const meeting = makeMeeting();
    const out = denormalisePayload('queue:remove', { id: 'qe-1' }, meeting);
    expect(out).toEqual({
      id: { id: 'qe-1', type: 'topic', topic: 'My topic', userId: 'github:1' },
    });
  });

  it('replaces meeting:updateChairs selections with User objects', () => {
    const meeting = makeMeeting();
    // A mix of selection shapes: a `{handle}` resolved by handle scan and a
    // `{provider,accountId}` resolved via the meeting's users map. Both
    // denormalise to the stored User for readable logging.
    const out = denormalisePayload(
      'meeting:updateChairs',
      { chairs: [{ handle: 'alice' }, { provider: 'github', accountId: '2' }] },
      meeting,
    ) as { chairs: unknown[] };
    expect(out.chairs).toEqual([githubUser({ id: 1, login: 'alice' }), githubUser({ id: 2, login: 'bob' })]);
  });

  it('replaces queue:add currentTopicSpeakerId with the current topic', () => {
    const meeting = makeMeeting();
    const out = denormalisePayload(
      'queue:add',
      { type: 'reply', topic: 'My reply', currentTopicSpeakerId: 'speaker-1' },
      meeting,
    ) as { currentTopicSpeakerId: unknown };
    expect(out.currentTopicSpeakerId).toMatchObject({
      speakerId: 'speaker-1',
      topic: 'Discussing things',
    });
  });

  it('replaces meeting:nextAgendaItem currentAgendaItemId with the agenda item', () => {
    const meeting = makeMeeting();
    const out = denormalisePayload('meeting:nextAgendaItem', { currentAgendaItemId: 'item-1' }, meeting) as {
      currentAgendaItemId: unknown;
    };
    expect(out.currentAgendaItemId).toMatchObject({ name: 'Item one' });
  });

  it('leaves unknown ids untouched so the log still shows something useful', () => {
    const meeting = makeMeeting();
    const out = denormalisePayload('agenda:delete', { id: 'does-not-exist' }, meeting);
    expect(out).toEqual({ id: 'does-not-exist' });
  });

  it('returns the payload unchanged when there is no joined meeting', () => {
    const out = denormalisePayload('agenda:reorder', { id: 'item-1', afterId: null }, undefined);
    expect(out).toEqual({ id: 'item-1', afterId: null });
  });

  it('passes non-object payloads through (e.g. the `join` meetingId string)', () => {
    const meeting = makeMeeting();
    const out = denormalisePayload('join', 'meeting-x', meeting);
    expect(out).toBe('meeting-x');
  });
});

describe('attributionFields', () => {
  it('nests user identity fields under a `user` key', () => {
    const fields = attributionFields({
      provider: 'github',
      accountId: 'octocat',
      handle: 'Octocat',
      name: 'Octocat',
      organisation: 'GitHub',
      avatarUrl: 'https://github.com/Octocat.png?size=80',
      isAdmin: true,
    });
    expect(fields).toEqual({ user: { provider: 'github', accountId: 'octocat', handle: 'Octocat', isAdmin: true } });
  });
});
