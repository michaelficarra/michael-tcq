import { describe, it, expect } from 'vitest';
import type { Active, Over } from '@dnd-kit/core';
import type { QueueEntry, QueueEntryType } from '@tcq/shared';
import { queueAnnouncements } from './queueAnnouncements.js';

const entry = (id: string, type: QueueEntryType, topic: string): QueueEntry => ({
  id,
  type,
  topic,
  userId: 'github:bob' as QueueEntry['userId'],
});

const entries = [entry('r1', 'reply', 'I **agree**'), entry('t1', 'topic', 'An idea'), entry('t2', 'topic', 'Another')];

// The announcements read only the ids.
const active = (id: string) => ({ id }) as Active;
const over = (id: string) => ({ id }) as Over;

describe('queueAnnouncements', () => {
  const announce = queueAnnouncements(entries, () => true);

  it('names the picked-up entry by position, type, and plain topic', () => {
    expect(announce.onDragStart({ active: active('r1') })).toBe('Picked up entry 1 of 3, Reply: I agree.');
  });

  it('says where the entry would go, and when it would change type', () => {
    expect(announce.onDragOver({ active: active('r1'), over: over('t1') })).toBe(
      'Entry would move to position 2, becoming a New Topic.',
    );
    expect(announce.onDragOver({ active: active('t2'), over: over('t1') })).toBe('Entry would move to position 2.');
    expect(announce.onDragOver({ active: active('t1'), over: over('t1') })).toBe('Entry would stay at position 2.');
    expect(announce.onDragOver({ active: active('t1'), over: null })).toBe('Entry is no longer over the queue.');
  });

  it("doesn't talk over the pick-up as the entry starts out over itself", () => {
    // dnd-kit reports the entry over itself straight after it's picked up;
    // announcing that would replace the pick-up before it was read.
    const fresh = queueAnnouncements(entries, () => true);
    fresh.onDragStart({ active: active('t1') });
    expect(fresh.onDragOver({ active: active('t1'), over: over('t1') })).toBeUndefined();
    // Coming back to where it started is news.
    expect(fresh.onDragOver({ active: active('t1'), over: over('t2') })).toBe('Entry would move to position 3.');
    expect(fresh.onDragOver({ active: active('t1'), over: over('t1') })).toBe('Entry would stay at position 2.');
  });

  it('confirms the drop, with any type change', () => {
    expect(announce.onDragEnd({ active: active('r1'), over: over('t2') })).toBe(
      'Entry moved to position 3, now a New Topic.',
    );
    expect(announce.onDragEnd({ active: active('t1'), over: over('t1') })).toBe('Entry 2 stays where it was.');
    expect(announce.onDragEnd({ active: active('t1'), over: null })).toBe('Entry 2 stays where it was.');
  });

  it('reports a cancelled drag', () => {
    expect(announce.onDragCancel({ active: active('t1'), over: null })).toBe(
      'Reordering cancelled. Entry 2 stays where it was.',
    );
  });

  it('says a move the viewer may not make leaves the entry where it was', () => {
    // A participant may not move their entry above someone else's.
    const bounded = queueAnnouncements(entries, (from, to) => to >= from);
    expect(bounded.onDragOver({ active: active('t2'), over: over('r1') })).toBe('Entry can’t move to position 1.');
    expect(bounded.onDragEnd({ active: active('t2'), over: over('r1') })).toBe('Entry 3 stays where it was.');
  });
});
