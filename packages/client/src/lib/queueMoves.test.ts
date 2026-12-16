import { describe, it, expect } from 'vitest';
import { queueMoveError, type QueueEntry, type QueueEntryType, type UserKey } from '@tcq/shared';
import { dropSlots, groupRuns, queueItems, type QueueDrag } from './queueLayout.js';
import type { EntryMoves } from './moves.js';
import { queueEndSlot, queueGroupEnds, queueMoves } from './queueMoves.js';

const ALICE: UserKey = 'github:alice';
const BOB: UserKey = 'github:bob';

const CHAIR = { isChair: true, key: ALICE };
const BOB_PARTICIPATING = { isChair: false, key: BOB };

/**
 * A queue of entries written as `[type, topic, author]`, with the topic as each one's id, as `mover` may move them.
 * Those in `pending` are still being written.
 */
function queueOf(
  rows: [QueueEntryType, string, UserKey?][],
  mover: { isChair: boolean; key: UserKey | null },
  pending: string[] = [],
) {
  const entries = rows.map(([type, topic, userId = ALICE]): QueueEntry => ({
    id: topic,
    type,
    topic,
    userId,
    ...(pending.includes(topic) ? { pending: true } : {}),
  }));
  const types = entries.map((entry) => entry.type);
  const owners = entries.map((entry) => entry.userId);
  const runs = groupRuns(types);
  const items = queueItems(
    entries.map((entry) => entry.id),
    runs,
  );
  const moveError = (from: number) => (to: number, type: QueueEntryType) =>
    queueMoveError({ types, owners }, from, to, type, mover);
  return {
    moves(topic: string) {
      const activeIndex = entries.findIndex((entry) => entry.topic === topic);
      const slots = dropSlots(items, types, activeIndex).filter(
        (slot) => moveError(activeIndex)(slot.index, slot.type) === null,
      );
      const drag: QueueDrag = { items, activeIndex, slots };
      return queueMoves(entries, drag);
    },
    ends(topic: string) {
      const index = entries.findIndex((entry) => entry.topic === topic);
      return queueGroupEnds(runs, index, moveError(index));
    },
    endSlot(topic: string, end: 'top' | 'bottom') {
      return queueEndSlot(
        runs,
        entries.findIndex((entry) => entry.topic === topic),
        end,
      );
    },
  };
}

/** Each place's group, label, and note, as the dialog lists them. */
const listed = (moves: EntryMoves | null) => moves?.places.map(({ group, label, note }) => [group, label, note?.text]);

describe('queueMoves', () => {
  it('offers both sides of each group header, saying when a place would change the type', () => {
    const queue = queueOf(
      [
        ['reply', 'R1'],
        ['reply', 'R2'],
        ['topic', 'T1'],
        ['topic', 'T2'],
      ],
      CHAIR,
    );
    const moves = queue.moves('T2')!;
    expect(moves.name).toBe('T2');
    expect(listed(moves)).toEqual([
      ['Replies', 'At the top of Replies', 'Becomes a Reply in this position'],
      ['Replies', 'After 1, “R1”', 'Becomes a Reply in this position'],
      ['Replies', 'After 2, “R2”', 'Becomes a Reply in this position'],
      ['New Topics', 'At the top of New Topics', undefined],
      ['New Topics', 'After 3, “T1”', undefined],
    ]);
    // Where it is now.
    expect(moves.places.find((place) => place.id === moves.current)?.label).toBe('After 3, “T1”');
  });

  it('keeps the place of a group’s only entry, which is at the top of its group', () => {
    const queue = queueOf(
      [
        ['question', 'Q1'],
        ['topic', 'T1'],
      ],
      CHAIR,
    );
    const moves = queue.moves('Q1')!;
    expect(listed(moves)).toEqual([
      ['Clarifying Questions', 'At the top of Clarifying Questions', undefined],
      ['New Topics', 'At the top of New Topics', 'Becomes a New Topic in this position'],
      ['New Topics', 'After 2, “T1”', 'Becomes a New Topic in this position'],
    ]);
    expect(moves.places.find((place) => place.id === moves.current)?.label).toBe('At the top of Clarifying Questions');
  });

  it('offers a participant only what the server would accept', () => {
    const queue = queueOf(
      [
        ['reply', 'A1', ALICE],
        ['topic', 'B1', BOB],
        ['topic', 'B2', BOB],
        ['topic', 'A2', ALICE],
      ],
      BOB_PARTICIPATING,
    );
    expect(listed(queue.moves('B2'))).toEqual([
      ['New Topics', 'At the top of New Topics', undefined],
      ['New Topics', 'After 2, “B1”', undefined],
      ['New Topics', 'After 4, “A2”', undefined],
    ]);
  });

  it('gives nothing for an entry that a queue out of priority order leaves no place for', () => {
    // As a meeting saved before the server kept the order might be.
    const queue = queueOf(
      [
        ['topic', 'A1', ALICE],
        ['topic', 'B1', BOB],
        ['reply', 'A2', ALICE],
      ],
      BOB_PARTICIPATING,
    );
    expect(queue.moves('B1')).toBeNull();
  });

  it('names entries in plain text, shortening long ones', () => {
    const queue = queueOf(
      [
        ['topic', `**Bold** ${'a'.repeat(100)}`],
        ['topic', 'T2'],
      ],
      CHAIR,
    );
    const { label } = queue.moves('T2')!.places[1];
    expect(label).toMatch(/^After 1, “Bold a+…”$/);
    expect(label).toHaveLength('After 1, “”'.length + 80);
  });

  it('names an entry that is still being written by its type', () => {
    const queue = queueOf(
      [
        ['topic', 'New Topic'],
        ['topic', 'T2'],
      ],
      CHAIR,
      ['New Topic'],
    );
    expect(queue.moves('T2')!.places[1].label).toBe('After 1, “New Topic (still being written)”');
    expect(queue.moves('New Topic')!.name).toBe('New Topic (still being written)');
  });
});

describe('queueGroupEnds', () => {
  const queue = queueOf(
    [
      ['reply', 'R1'],
      ['topic', 'T1'],
      ['topic', 'T2'],
      ['topic', 'T3'],
    ],
    CHAIR,
  );

  it('lets an entry go to either end of its group', () => {
    expect(queue.ends('T2')).toEqual({ group: 'New Topics', blocked: { top: null, bottom: null } });
    // Within the group, so as the type it already has.
    expect(queue.endSlot('T2', 'top')).toEqual({ index: 1, type: 'topic' });
    expect(queue.endSlot('T2', 'bottom')).toEqual({ index: 3, type: 'topic' });
  });

  it('says when the entry is already there', () => {
    expect(queue.ends('T1').blocked).toEqual({ top: 'The entry is already at the top of New Topics.', bottom: null });
    expect(queue.ends('T3').blocked).toEqual({
      top: null,
      bottom: 'The entry is already at the bottom of New Topics.',
    });
    expect(queue.ends('R1').blocked).toEqual({
      top: 'The entry is already at the top of Replies.',
      bottom: 'The entry is already at the bottom of Replies.',
    });
  });

  it('gives a participant the server’s reason when they would pass someone else', () => {
    const theirs = queueOf(
      [
        ['topic', 'A1', ALICE],
        ['topic', 'B1', BOB],
        ['topic', 'A2', ALICE],
      ],
      BOB_PARTICIPATING,
    );
    expect(theirs.ends('B1').blocked).toEqual({
      top: 'You can only move your entry above your own entries.',
      bottom: null,
    });
  });
});
