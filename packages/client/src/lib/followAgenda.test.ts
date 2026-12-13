import { describe, expect, it } from 'vitest';
import type { AgendaEntry } from '@tcq/shared';
import { comingSession, followScrollTop, placeInAgenda } from './followAgenda.js';

const session = (id: string): AgendaEntry => ({ kind: 'session', id, name: id, capacity: 60 });
const item = (id: string): AgendaEntry => ({ kind: 'item', id, name: id, presenterIds: [] });

/** Two sessions of 3 items, with an item before them that belongs to neither. */
const AGENDA = [
  item('welcome'),
  session('morning'),
  item('a'),
  item('b'),
  item('c'),
  session('afternoon'),
  item('d'),
  item('e'),
  item('f'),
];

describe('placeInAgenda', () => {
  it('names the session an item is in, and the items either side of it', () => {
    expect(placeInAgenda(AGENDA, 'b')).toEqual({ sessionId: 'morning', previousId: 'a', nextId: 'c' });
  });

  it('looks past a session header for the items either side', () => {
    expect(placeInAgenda(AGENDA, 'a')).toEqual({ sessionId: 'morning', previousId: 'welcome', nextId: 'b' });
    expect(placeInAgenda(AGENDA, 'c')).toEqual({ sessionId: 'morning', previousId: 'b', nextId: 'd' });
  });

  it('looks past a session without items', () => {
    const agenda = [item('a'), session('lunch'), session('afternoon'), item('b')];
    expect(placeInAgenda(agenda, 'a').nextId).toBe('b');
    expect(placeInAgenda(agenda, 'b')).toEqual({ sessionId: 'afternoon', previousId: 'a', nextId: undefined });
  });

  it('names no session, or item either side, where there is none', () => {
    expect(placeInAgenda(AGENDA, 'welcome')).toEqual({ sessionId: undefined, previousId: undefined, nextId: 'a' });
    expect(placeInAgenda(AGENDA, 'f').nextId).toBeUndefined();
  });
});

describe('followScrollTop', () => {
  /** A row `height` pixels tall, `top` pixels down the list. */
  const row = (top: number, height = 50) => ({ top, bottom: top + height });

  it('stays at the top of the list for as long as the next item shows from there', () => {
    const rows = { session: row(100), previous: row(150), current: row(200, 100), next: row(300) };
    expect(followScrollTop(rows, 350)).toBe(0);
    expect(followScrollTop(rows, 349)).toBe(100);
  });

  it('starts at the header of the session, when everything to the next item fits below it', () => {
    const rows = { session: row(200), previous: row(250), current: row(300, 100), next: row(400) };
    expect(followScrollTop(rows, 250)).toBe(200);
  });

  it('starts at the previous item when the session has run too long to show from its header', () => {
    const rows = { session: row(200), previous: row(500), current: row(550, 100), next: row(650) };
    expect(followScrollTop(rows, 300)).toBe(500);
  });

  it('starts at the previous item when that comes before the header, as at the start of a session', () => {
    const rows = { session: row(250), previous: row(200), current: row(300, 100), next: row(400) };
    expect(followScrollTop(rows, 250)).toBe(200);
  });

  it('gives up the previous item before the next one when the 3 can’t all fit', () => {
    const rows = { session: row(200), previous: row(250, 200), current: row(450, 100), next: row(550) };
    expect(followScrollTop(rows, 200)).toBe(450);
  });

  it('shows the current item from its top when even the next one can’t fit with it', () => {
    const rows = { previous: row(0), current: row(50, 300), next: row(350, 300) };
    expect(followScrollTop(rows, 200)).toBe(50);
  });

  it('needs only the current item in view when nothing comes after it', () => {
    expect(followScrollTop({ previous: row(100), current: row(150) }, 100)).toBe(100);
  });

  it('follows an agenda without sessions', () => {
    expect(followScrollTop({ current: row(0), next: row(50) }, 500)).toBe(0);
    expect(followScrollTop({ previous: row(400), current: row(450), next: row(500) }, 500)).toBe(400);
  });
});

describe('comingSession', () => {
  it('is the first session after the current item, with how many items it has', () => {
    expect(comingSession(AGENDA, 'welcome')).toEqual({ session: AGENDA[1], itemCount: 3 });
    expect(comingSession(AGENDA, 'b')).toEqual({ session: AGENDA[5], itemCount: 3 });
  });

  it('is nothing in the last session, or without a current item', () => {
    expect(comingSession(AGENDA, 'e')).toBeUndefined();
    expect(comingSession(AGENDA, undefined)).toBeUndefined();
  });
});
