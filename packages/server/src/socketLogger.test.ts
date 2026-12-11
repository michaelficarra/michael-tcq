import { describe, it, expect } from 'vitest';
import type { MeetingState, AgendaItem, Session, QueueEntry, CurrentTopic, CurrentSpeaker } from '@tcq/shared';
import { MS_PER_MINUTE, userKey } from '@tcq/shared';
import { githubUser } from './auth/githubUser.js';
import { denormalisePayload, attributionFields, truncateForLog } from './socketLogger.js';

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
    title: 'meeting-x',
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

  it('replaces the afterId of agenda:add and session:add with the agenda entry', () => {
    const meeting = makeMeeting();
    const item = denormalisePayload('agenda:add', { name: 'New', presenters: [], afterId: 'session-1' }, meeting);
    const session = denormalisePayload('session:add', { name: 'New', capacity: 30, afterId: 'item-1' }, meeting);
    expect(item).toMatchObject({ afterId: { kind: 'session', name: 'Morning session' } });
    expect(session).toMatchObject({ afterId: { kind: 'item', name: 'Item one' } });
  });

  it('replaces queue:remove id with the queue entry', () => {
    const meeting = makeMeeting();
    const out = denormalisePayload('queue:remove', { id: 'qe-1' }, meeting);
    expect(out).toEqual({
      id: { id: 'qe-1', type: 'topic', topic: 'My topic', userId: 'github:1' },
    });
  });

  it('leaves a queue entry ID that names something every object inherits as it was sent', () => {
    const meeting = makeMeeting();
    expect(denormalisePayload('queue:edit', { id: '__proto__' }, meeting)).toEqual({ id: '__proto__' });
    expect(denormalisePayload('queue:reorder', { id: 'x', afterId: 'constructor' }, meeting)).toEqual({
      id: 'x',
      afterId: 'constructor',
    });
  });

  it('replaces queue:support id with the queue entry, keeping whether it was given', () => {
    const meeting = makeMeeting();
    const out = denormalisePayload('queue:support', { id: 'qe-1', supported: true }, meeting);
    expect(out).toEqual({
      id: { id: 'qe-1', type: 'topic', topic: 'My topic', userId: 'github:1' },
      supported: true,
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

  it('replaces each queue:restore author ref with the known user', () => {
    const meeting = makeMeeting();
    const out = denormalisePayload(
      'queue:restore',
      {
        entries: [
          { type: 'topic', topic: 'Known', asUsername: 'alice' },
          { type: 'topic', topic: 'Unknown', asUsername: 'stranger' },
          { type: 'topic', topic: 'Own' },
        ],
      },
      meeting,
    ) as { entries: unknown[] };
    expect(out.entries).toEqual([
      { type: 'topic', topic: 'Known', asUsername: githubUser({ id: 1, login: 'alice' }) },
      { type: 'topic', topic: 'Unknown', asUsername: 'stranger' },
      { type: 'topic', topic: 'Own' },
    ]);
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

describe('truncateForLog', () => {
  it('leaves small values unchanged', () => {
    const value = { name: 'Item', presenters: [{ handle: 'alice' }], durationMs: 5, done: false, note: null };
    expect(truncateForLog(value)).toEqual(value);
  });

  it('shortens long strings, saying how much was cut', () => {
    expect(truncateForLog('x'.repeat(1_200))).toBe(`${'x'.repeat(500)}… [700 more characters]`);
  });

  it('shortens long arrays, saying how many elements were cut', () => {
    const out = truncateForLog(Array.from({ length: 80 }, (_, i) => i)) as unknown[];
    expect(out).toHaveLength(51);
    expect(out[49]).toBe(49);
    expect(out[50]).toBe('… [30 more elements]');
  });

  it('applies at every depth', () => {
    const out = truncateForLog({ entries: [{ topic: 'y'.repeat(600) }] });
    expect(out).toEqual({ entries: [{ topic: `${'y'.repeat(500)}… [100 more characters]` }] });
  });

  it('stops descending into deeply nested values', () => {
    let nested: unknown = 'bottom';
    for (let i = 0; i < 100_000; i++) nested = [nested];
    let out = truncateForLog(nested);
    let depth = 0;
    while (Array.isArray(out)) {
      out = out[0];
      depth++;
    }
    expect(depth).toBeLessThan(20);
    expect(out).toBe('[nested too deeply]');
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
