/**
 * Test helper that stands in for a reader scrolling through a document whose
 * contents list marks the section being read (see `useCurrentSection`). jsdom
 * has neither layout nor `ResizeObserver`, so this puts elements on a pretend
 * screen, 1000px tall, and reports scrolling and resizing.
 *
 * The document under test must be in a `TabScroller`, as the tabs are in the
 * page's. Call `vi.unstubAllGlobals()` after the test to remove the observer.
 */

import { act, fireEvent } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { vi } from 'vitest';

/** The height of the pretend screen, in pixels, down which elements are placed from 0. */
const SCREEN_HEIGHT = 1000;

/** Stands in for the element of the page that the tabs scroll in. */
export function TabScroller({ children }: { children: ReactNode }) {
  return createElement('main', { 'data-tab-scroller': '' }, children);
}

/** An element, and its top and bottom edges on the screen. */
type Placed = [element: Element, top: number, bottom: number];

export function fakeReading() {
  /** What each observer still watching is watching, by its callback. */
  const watched = new Map<() => void, Set<Element>>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      callback: () => void;
      constructor(callback: () => void) {
        this.callback = callback;
      }
      observe(element: Element) {
        watched.set(this.callback, (watched.get(this.callback) ?? new Set()).add(element));
      }
      disconnect() {
        watched.delete(this.callback);
      }
    },
  );

  const scroller = () => document.querySelector<HTMLElement>('[data-tab-scroller]')!;

  function put(element: Element, top: number, bottom: number) {
    element.getBoundingClientRect = () => ({ top, bottom }) as DOMRect;
  }

  /**
   * Lay the document out with these elements, which follow on from each other,
   * on the screen. Every other part of a section is above it or below it, as
   * it comes before them or after them.
   */
  function place(placed: Placed[], atEnd: boolean) {
    put(scroller(), 0, SCREEN_HEIGHT);
    const layout = { clientHeight: SCREEN_HEIGHT, scrollHeight: 5000, scrollTop: atEnd ? 4000 : 2000 };
    for (const [property, value] of Object.entries(layout)) {
      Object.defineProperty(scroller(), property, { configurable: true, value });
    }
    let before = true;
    for (const element of scroller().querySelectorAll('[data-contents-section]')) {
      const box = placed.find(([candidate]) => candidate === element);
      if (box) before = false;
      if (box) put(...box);
      else if (before) put(element, -2000, -1900);
      else put(element, 3000, 3100);
    }
  }

  return {
    /** Scroll so that these elements are on the screen, at the end of the document if `atEnd`. */
    scrollTo: (placed: Placed[], { atEnd = false } = {}) => {
      place(placed, atEnd);
      fireEvent.scroll(scroller());
    },
    /** Change the size of `element`, without scrolling, so that these elements are on the screen. */
    resize: (element: Element, placed: Placed[]) => {
      place(placed, false);
      act(() => watched.forEach((elements, callback) => elements.has(element) && callback()));
    },
    /** How many observers are watching for changes of size. */
    watching: () => watched.size,
  };
}
