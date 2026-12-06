import { describe, it, expect } from 'vitest';
import type { User } from '@tcq/shared';
import { MS_PER_MINUTE, placeholderUser, userKey } from '@tcq/shared';
import { makeMeeting } from '../test/makeMeeting.js';
import { serializeAgenda } from './agendaExport.js';

const alice: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice Anderson',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};
// A free-text (placeholder) presenter: `name` holds the typed name verbatim.
const bob = placeholderUser('Bob the Builder');

describe('serializeAgenda', () => {
  it('serialises the flat agenda into the import/export document format', () => {
    const meeting = makeMeeting({
      users: { [userKey(alice)]: alice, [userKey(bob)]: bob },
      agenda: [
        { kind: 'session', id: 's1', name: 'Morning', capacity: 60 },
        { kind: 'session', id: 's2', name: 'Afternoon', capacity: 120 },
        { kind: 'item', id: 'a', name: 'Welcome', presenterIds: [userKey(alice)], durationMs: 5 * MS_PER_MINUTE },
        { kind: 'item', id: 'b', name: 'Two presenters', presenterIds: [userKey(alice), userKey(bob)] },
        { kind: 'item', id: 'c', name: 'No presenter', presenterIds: [] },
      ],
    });

    expect(serializeAgenda(meeting.agenda, meeting.users)).toEqual([
      { type: 'session', name: 'Morning', capacity: 60 },
      { type: 'session', name: 'Afternoon', capacity: 120 },
      { type: 'topic', name: 'Welcome', presenters: ['Alice Anderson'], duration: 5 },
      { type: 'topic', name: 'Two presenters', presenters: ['Alice Anderson', 'Bob the Builder'] },
      { type: 'topic', name: 'No presenter' },
    ]);
  });

  it('drops presenter ids that are absent from the users map', () => {
    const meeting = makeMeeting({
      users: {},
      agenda: [{ kind: 'item', id: 'a', name: 'Orphan', presenterIds: [userKey(alice)] }],
    });

    expect(serializeAgenda(meeting.agenda, meeting.users)).toEqual([{ type: 'topic', name: 'Orphan' }]);
  });

  it('exports an exact realised duration as unrounded fractional minutes', () => {
    const durationMs = 10 * MS_PER_MINUTE + 40_001;
    const meeting = makeMeeting({
      agenda: [{ kind: 'item', id: 'a', name: 'Done', presenterIds: [], durationMs }],
    });

    const [exported] = serializeAgenda(meeting.agenda, meeting.users);
    expect(exported).toEqual({ type: 'topic', name: 'Done', duration: durationMs / MS_PER_MINUTE });
    // Converting back to milliseconds, as the import does, recovers the
    // exact value.
    expect(exported.type === 'topic' && Math.round(exported.duration! * MS_PER_MINUTE)).toBe(durationMs);
  });

  it('exports a realised duration of under 30s rather than omitting it', () => {
    const meeting = makeMeeting({
      agenda: [{ kind: 'item', id: 'a', name: 'Skipped', presenterIds: [], durationMs: 20_000 }],
    });

    expect(serializeAgenda(meeting.agenda, meeting.users)).toEqual([
      { type: 'topic', name: 'Skipped', duration: 20_000 / MS_PER_MINUTE },
    ]);
  });
});
