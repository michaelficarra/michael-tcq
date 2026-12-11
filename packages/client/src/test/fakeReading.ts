/**
 * Test helper that stands in for a reader scrolling through a document whose
 * contents list marks the section being read (see `useCurrentSection`). jsdom
 * has neither layout nor `IntersectionObserver`, so this replaces the
 * observers and reports what the test says is on the screen.
 *
 * Call `vi.unstubAllGlobals()` after the test to remove it.
 */

import { act } from '@testing-library/react';
import { vi } from 'vitest';

interface FakeObserver {
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit | undefined;
  targets: Element[];
}

export function fakeReading() {
  const observers: FakeObserver[] = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      record: FakeObserver;
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.record = { callback, options, targets: [] };
        observers.push(this.record);
      }
      observe(target: Element) {
        this.record.targets.push(target);
      }
      disconnect() {}
    },
  );

  // The hook watches the sections within a band along the top of the screen,
  // and the end of the document on the whole of it.
  const band = () => observers.findLast((observer) => observer.options?.rootMargin !== undefined)!;
  const end = () => observers.findLast((observer) => observer.options?.rootMargin === undefined)!;

  function report(observer: FakeObserver, changes: [Element, boolean][]) {
    act(() => {
      observer.callback(
        changes.map(([target, isIntersecting]) => ({ target, isIntersecting }) as IntersectionObserverEntry),
        {} as IntersectionObserver,
      );
    });
  }

  return {
    /** The margins of the band in which a section counts as being read. */
    bandMargin: () => band().options?.rootMargin,
    /** The sections watched, in order. */
    sections: () => band().targets,
    /** Scroll so that these sections come into, or leave, the top of the screen. */
    top: (...changes: [Element, boolean][]) => report(band(), changes),
    /** Scroll so that the end of the document comes into, or leaves, view. */
    end: (inView: boolean) => report(end(), [[end().targets[0], inView]]),
  };
}
