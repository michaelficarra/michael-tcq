import { describe, it, expect } from 'vitest';
import {
  asUserKey,
  indexAfterTypeChange,
  queueMoveError,
  queueTypeFits,
  QUEUE_CHANGED_REASON,
  type QueueEntryType,
  type UserKey,
} from '@tcq/shared';

// Shorthands, highest priority first.
const P: QueueEntryType = 'point-of-order';
const Q: QueueEntryType = 'question';
const R: QueueEntryType = 'reply';
const T: QueueEntryType = 'topic';

describe('queueTypeFits', () => {
  it('fits a type between neighbours of the same or adjacent priorities', () => {
    // Inserting at index 1 of [R, T]: between a Reply and a New Topic.
    expect(queueTypeFits([R, T], 1, R)).toBe(true);
    expect(queueTypeFits([R, T], 1, T)).toBe(true);
  });

  it('refuses a type that outranks the entry above or is outranked by the one below', () => {
    expect(queueTypeFits([R, T], 1, Q)).toBe(false);
    expect(queueTypeFits([Q, R], 1, T)).toBe(false);
  });

  it('only constrains the side that has a neighbour at either end of the queue', () => {
    expect(queueTypeFits([R, T], 0, P)).toBe(true);
    expect(queueTypeFits([R, T], 0, T)).toBe(false);
    expect(queueTypeFits([R, T], 2, T)).toBe(true);
    expect(queueTypeFits([R, T], 2, R)).toBe(false);
    expect(queueTypeFits([], 0, T)).toBe(true);
  });
});

describe('indexAfterTypeChange', () => {
  it('leaves an entry where it is when its new type already fits there', () => {
    // The last Reply becoming the first New Topic needs no move.
    expect(indexAfterTypeChange([R, R, T], 1, T)).toBe(1);
    expect(indexAfterTypeChange([T], 0, P)).toBe(0);
  });

  it('moves a promoted entry up to the end of its new group', () => {
    // The second New Topic becoming a Clarifying Question passes the first
    // New Topic and the Reply, but stays behind the existing question.
    expect(indexAfterTypeChange([Q, R, T, T], 3, Q)).toBe(1);
  });

  it('moves a demoted entry down to the start of its new group', () => {
    // The first question becoming a New Topic passes the other question and
    // the Reply, but stays ahead of the New Topics it was already ahead of.
    expect(indexAfterTypeChange([Q, Q, R, T, T], 0, T)).toBe(2);
  });

  it('moves to where the new group would be when it has no entries yet', () => {
    expect(indexAfterTypeChange([P, Q, T, T], 3, R)).toBe(2);
    expect(indexAfterTypeChange([Q, T, T], 0, R)).toBe(0);
    expect(indexAfterTypeChange([Q, T, T], 0, P)).toBe(0);
  });
});

describe('queueMoveError', () => {
  const alice = asUserKey('github:1');
  const bob = asUserKey('github:2');
  const chair = { isChair: true, key: asUserKey('github:9') };
  const asAlice = { isChair: false, key: alice };
  const queue = (types: QueueEntryType[], owners: UserKey[]) => ({ types, owners });

  it('lets a chair make any move whose type fits', () => {
    const q = queue([R, T, T], [bob, bob, bob]);
    // T2 to the end of the Replies, or to the start of the New Topics: the
    // same index, two types.
    expect(queueMoveError(q, 2, 1, R, chair)).toBeNull();
    expect(queueMoveError(q, 2, 1, T, chair)).toBeNull();
    expect(queueMoveError(q, 2, 0, R, chair)).toBeNull();
  });

  it("refuses a type that doesn't fit where the entry lands", () => {
    const q = queue([R, T, T], [bob, bob, bob]);
    expect(queueMoveError(q, 2, 2, R, chair)).toBe(QUEUE_CHANGED_REASON);
    expect(queueMoveError(q, 1, 0, T, chair)).toBe(QUEUE_CHANGED_REASON);
  });

  it("refuses moves of someone else's entry by a participant", () => {
    const q = queue([T, T], [bob, bob]);
    expect(queueMoveError(q, 0, 1, T, asAlice)).toMatch(/your own/i);
  });

  it('lets a participant move their entry down, keeping or lowering its type', () => {
    const q = queue([R, T, T], [alice, bob, bob]);
    expect(queueMoveError(q, 0, 2, T, asAlice)).toBeNull();
    // Lowering in place, below the New Topics header, is deferring too.
    expect(queueMoveError(q, 0, 0, T, asAlice)).toBeNull();
  });

  it('lets a participant move their entry up only across their own entries', () => {
    const q = queue([T, T, T], [bob, alice, alice]);
    expect(queueMoveError(q, 2, 1, T, asAlice)).toBeNull();
    expect(queueMoveError(q, 2, 0, T, asAlice)).toMatch(/above your own/i);
  });

  it('lets a participant raise their type to that of an own entry it moves above', () => {
    const q = queue([R, T], [alice, alice]);
    expect(queueMoveError(q, 1, 0, R, asAlice)).toBeNull();
  });

  it("refuses a participant's raise that passes none of their entries of that type", () => {
    // Just above the New Topics header: a Reply at the same index, passing
    // nobody. And a raise past an own entry to a type higher than it.
    expect(queueMoveError(queue([R, T], [bob, alice]), 1, 1, R, asAlice)).toMatch(/type/i);
    expect(queueMoveError(queue([R, T], [alice, alice]), 1, 1, R, asAlice)).toMatch(/type/i);
    expect(queueMoveError(queue([P, R, T], [bob, alice, alice]), 2, 1, P, asAlice)).not.toBeNull();
  });
});
