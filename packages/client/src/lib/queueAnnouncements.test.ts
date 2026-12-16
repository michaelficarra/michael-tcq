import { describe, it, expect } from 'vitest';
import type { Active, Over, UniqueIdentifier } from '@dnd-kit/core';
import type { QueueEntry, QueueEntryType } from '@tcq/shared';
import type { DropSlot } from './queueLayout.js';
import { queueAnnouncements } from './queueAnnouncements.js';

const entry = (id: string, type: QueueEntryType, topic: string): QueueEntry => ({
  id,
  type,
  topic,
  userId: 'github:bob' as QueueEntry['userId'],
});

const entries = [entry('r1', 'reply', 'I **agree**'), entry('t1', 'topic', 'An idea'), entry('t2', 'topic', 'Another')];

/**
 * The drop slots the announcements are tested with, by the id dnd-kit
 * reports the entry over: a place in the queue and the type it gives.
 */
const slots: Record<string, DropSlot> = {
  'as-topic-at-2': { afterId: 'as-topic-at-2', index: 1, type: 'topic' },
  'as-reply-at-2': { afterId: 'as-reply-at-2', index: 1, type: 'reply' },
  'as-topic-at-3': { afterId: 'as-topic-at-3', index: 2, type: 'topic' },
};
const slotOf = (_active: Active, id: UniqueIdentifier) => slots[String(id)];

// The announcements read only the ids.
const active = (id: string) => ({ id }) as Active;
const over = (id: string) => ({ id }) as Over;

describe('queueAnnouncements', () => {
  const announce = queueAnnouncements(entries, slotOf);

  it('names the picked-up entry by position, type, and plain topic', () => {
    expect(announce.onDragStart({ active: active('r1') })).toBe('Picked up entry 1 of 3, Reply: I agree.');
    const unwritten = { ...entry('t1', 'topic', 'New Topic'), pending: true };
    expect(queueAnnouncements([unwritten], slotOf).onDragStart({ active: active('t1') })).toBe(
      'Picked up entry 1 of 1, New Topic (still being written).',
    );
  });

  it('says where the entry would go, and when it would change type', () => {
    expect(announce.onDragOver({ active: active('r1'), over: over('as-topic-at-2') })).toBe(
      'Entry would move to position 2, becoming a New Topic.',
    );
    expect(announce.onDragOver({ active: active('t2'), over: over('as-topic-at-2') })).toBe(
      'Entry would move to position 2.',
    );
    expect(announce.onDragOver({ active: active('t1'), over: over('as-topic-at-2') })).toBe(
      'Entry would stay at position 2.',
    );
    expect(announce.onDragOver({ active: active('t1'), over: null })).toBe('Entry is no longer over the queue.');
  });

  it('says when the entry would keep its place but change type, across a group header', () => {
    expect(announce.onDragOver({ active: active('t1'), over: over('as-reply-at-2') })).toBe(
      'Entry would stay at position 2, becoming a Reply.',
    );
  });

  it("doesn't talk over the pick-up as the entry starts out where it was", () => {
    // dnd-kit reports the entry over where it started straight after it's
    // picked up; announcing that would replace the pick-up before it was read.
    const fresh = queueAnnouncements(entries, slotOf);
    fresh.onDragStart({ active: active('t1') });
    expect(fresh.onDragOver({ active: active('t1'), over: over('as-topic-at-2') })).toBeUndefined();
    // Coming back to where it started is news.
    expect(fresh.onDragOver({ active: active('t1'), over: over('as-topic-at-3') })).toBe(
      'Entry would move to position 3.',
    );
    expect(fresh.onDragOver({ active: active('t1'), over: over('as-topic-at-2') })).toBe(
      'Entry would stay at position 2.',
    );
  });

  it('confirms the drop, with any type change', () => {
    expect(announce.onDragEnd({ active: active('r1'), over: over('as-topic-at-3') })).toBe(
      'Entry moved to position 3, now a New Topic.',
    );
    expect(announce.onDragEnd({ active: active('t1'), over: over('as-reply-at-2') })).toBe('Entry 2 is now a Reply.');
    expect(announce.onDragEnd({ active: active('t1'), over: over('as-topic-at-2') })).toBe(
      'Entry 2 stays where it was.',
    );
    expect(announce.onDragEnd({ active: active('t1'), over: null })).toBe('Entry 2 stays where it was.');
  });

  it('reports a cancelled drag', () => {
    expect(announce.onDragCancel({ active: active('t1'), over: null })).toBe(
      'Reordering cancelled. Entry 2 stays where it was.',
    );
  });
});
