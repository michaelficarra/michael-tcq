import { describe, it, expect } from 'vitest';
import type { Active, Over } from '@dnd-kit/core';
import { listAnnouncements } from './listAnnouncements.js';

const items = [
  { id: 'a', name: 'Opening' },
  { id: 'b', name: 'Iterator **helpers**' },
  { id: 'c', name: 'Closing' },
];

// The announcements read only the ids.
const active = (id: string) => ({ id }) as Active;
const over = (id: string) => ({ id }) as Over;

describe('listAnnouncements', () => {
  it('names the item picked up, and its place', () => {
    const announce = listAnnouncements(items);
    expect(announce.onDragStart({ active: active('b') })).toBe('Picked up “Iterator helpers”, 2 of 3.');
  });

  it('says what the item would go after, in either direction', () => {
    const announce = listAnnouncements(items);
    expect(announce.onDragOver({ active: active('a'), over: over('b') })).toBe(
      'It would go after “Iterator helpers”, 2 of 3.',
    );
    expect(announce.onDragOver({ active: active('c'), over: over('b') })).toBe('It would go after “Opening”, 2 of 3.');
    expect(announce.onDragOver({ active: active('c'), over: over('a') })).toBe('It would go first.');
    expect(announce.onDragOver({ active: active('c'), over: null })).toBe('It would stay where it was.');
  });

  it('leaves the pick-up to be heard, rather than saying at once that the item is where it started', () => {
    const announce = listAnnouncements(items);
    announce.onDragStart({ active: active('b') });
    expect(announce.onDragOver({ active: active('b'), over: over('b') })).toBeUndefined();
    expect(announce.onDragOver({ active: active('b'), over: over('a') })).toBe('It would go first.');
    expect(announce.onDragOver({ active: active('b'), over: over('b') })).toBe('It would stay where it was.');
  });

  it('says where the item ended up', () => {
    const announce = listAnnouncements(items);
    expect(announce.onDragEnd({ active: active('a'), over: over('c') })).toBe(
      'Moved “Opening” after “Closing”, 3 of 3.',
    );
    expect(announce.onDragEnd({ active: active('b'), over: over('a') })).toBe('Moved “Iterator helpers” first.');
    expect(announce.onDragEnd({ active: active('b'), over: over('b') })).toBe('“Iterator helpers” stays where it was.');
    expect(announce.onDragCancel({ active: active('b'), over: null })).toBe(
      'Reordering cancelled. “Iterator helpers” stays where it was.',
    );
  });

  it('says nothing of an item deleted during the drag', () => {
    const announce = listAnnouncements(items);
    expect(announce.onDragEnd({ active: active('gone'), over: over('a') })).toBeUndefined();
  });
});
