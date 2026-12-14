import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { useRef } from 'react';
import { useStowOnScroll } from './useStowOnScroll.js';

/** The height the bar measures, which a tab must scroll past before the bar stows. */
const BAR_HEIGHT = 56;

/** A tab's scroller, something else that scrolls, and a bar that reports whether it is stowed. */
function Harness({ view }: { view: string }) {
  const barRef = useRef<HTMLDivElement>(null);
  const stowed = useStowOnScroll(view, barRef);
  return (
    <>
      <div data-testid="scroller" data-tab-scroller="" />
      <textarea data-testid="textarea" />
      <div ref={barRef} data-testid="bar" data-stowed={stowed || undefined} />
    </>
  );
}

/** Give an element the dimensions of a scroller, which jsdom doesn't lay out. */
function layOut(el: HTMLElement, { scrollHeight, clientHeight }: { scrollHeight: number; clientHeight: number }) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight });
}

function scrollTo(el: HTMLElement, y: number) {
  Object.defineProperty(el, 'scrollTop', { configurable: true, writable: true, value: y });
  fireEvent.scroll(el);
}

/**
 * Render the harness, its scroller at the top. With `opened`, the scroller
 * starts there without a scroll event, as a view's does as it opens.
 */
function renderHarness(view = 'queue', { scrollHeight = 2000, clientHeight = 600, opened = false } = {}) {
  const result = render(<Harness view={view} />);
  const bar = screen.getByTestId('bar');
  Object.defineProperty(bar, 'offsetHeight', { configurable: true, value: BAR_HEIGHT });
  const scroller = screen.getByTestId('scroller');
  layOut(scroller, { scrollHeight, clientHeight });
  if (opened) Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 0 });
  else scrollTo(scroller, 0);
  return { ...result, bar, scroller };
}

const stowed = (bar: HTMLElement) => bar.hasAttribute('data-stowed');

describe('useStowOnScroll', () => {
  it('stows the bar once a tab scrolls down past the bar’s height, and brings it back on any scroll up', () => {
    const { bar, scroller } = renderHarness();

    scrollTo(scroller, BAR_HEIGHT - 10);
    expect(stowed(bar)).toBe(false);
    scrollTo(scroller, BAR_HEIGHT + 40);
    expect(stowed(bar)).toBe(true);
    scrollTo(scroller, BAR_HEIGHT + 60);
    expect(stowed(bar)).toBe(true);

    scrollTo(scroller, BAR_HEIGHT + 50);
    expect(stowed(bar)).toBe(false);
  });

  it('takes overscroll past either end for the end itself', () => {
    const { bar, scroller } = renderHarness();

    scrollTo(scroller, 1400);
    expect(stowed(bar)).toBe(true);
    // A rubber-band bounce off the bottom isn't a scroll back up.
    scrollTo(scroller, 1440);
    scrollTo(scroller, 1400);
    expect(stowed(bar)).toBe(true);
  });

  it('ignores a scroll that the layout caused rather than the reader', () => {
    const { bar, scroller } = renderHarness('queue', { scrollHeight: 700, clientHeight: 600 });
    scrollTo(scroller, 100);
    expect(stowed(bar)).toBe(true);

    // As the bar stows, the scroller grows, pulling the scroll position at
    // the bottom of the content up with it.
    layOut(scroller, { scrollHeight: 700, clientHeight: 656 });
    scrollTo(scroller, 44);
    expect(stowed(bar)).toBe(true);

    // Content added above what is on screen pushes it down.
    scrollTo(scroller, 30);
    expect(stowed(bar)).toBe(false);
    layOut(scroller, { scrollHeight: 800, clientHeight: 656 });
    scrollTo(scroller, 130);
    expect(stowed(bar)).toBe(false);
  });

  it('ignores the layout pulling the tab up by too little for its height, in whole pixels, to show it', () => {
    const { bar, scroller } = renderHarness('queue', { scrollHeight: 2285, clientHeight: 638 });
    scrollTo(scroller, 400);
    expect(stowed(bar)).toBe(true);

    // What Firefox has reported at the end of the content as the bar slid away:
    // the scroller grew from 687.72 pixels to 688.32, and was pulled twice as far.
    layOut(scroller, { scrollHeight: 2285, clientHeight: 688 });
    scrollTo(scroller, 1597.08);
    scrollTo(scroller, 1595.88);
    expect(stowed(bar)).toBe(true);
  });

  it('counts the reader’s scroll up however slow it is', () => {
    const { bar, scroller } = renderHarness();
    scrollTo(scroller, 400);
    expect(stowed(bar)).toBe(true);
    scrollTo(scroller, 399);
    expect(stowed(bar)).toBe(true);
    scrollTo(scroller, 398);
    expect(stowed(bar)).toBe(false);
  });

  it('ignores the scrolling of anything but a tab’s scroller', () => {
    const { bar } = renderHarness();
    const textarea = screen.getByTestId('textarea');
    layOut(textarea, { scrollHeight: 2000, clientHeight: 100 });
    scrollTo(textarea, 0);
    scrollTo(textarea, 500);
    expect(stowed(bar)).toBe(false);
  });

  it('counts a view’s first scroll, from where the reader started it', () => {
    const { bar, scroller } = renderHarness('queue', { opened: true });
    // A single scroll event, as one press of Page Down makes.
    fireEvent.keyDown(scroller, { key: 'PageDown' });
    scrollTo(scroller, 400);
    expect(stowed(bar)).toBe(true);
  });

  it('counts the reader’s first scroll up after the bar stows, though stowing it resized the scroller', () => {
    const { bar, scroller } = renderHarness();
    scrollTo(scroller, 400);
    expect(stowed(bar)).toBe(true);
    layOut(scroller, { scrollHeight: 2000, clientHeight: 656 });

    // A single scroll event, as one press of Page Up makes.
    fireEvent.keyDown(scroller, { key: 'PageUp' });
    scrollTo(scroller, 100);
    expect(stowed(bar)).toBe(false);
  });

  it('counts the reader’s first scroll after the content grows', () => {
    const { bar, scroller } = renderHarness();
    // Entries were added since the reader last did anything.
    layOut(scroller, { scrollHeight: 2400, clientHeight: 600 });
    fireEvent.keyDown(scroller, { key: 'PageDown' });
    scrollTo(scroller, 400);
    expect(stowed(bar)).toBe(true);
  });

  it('ignores a scroll that the layout caused even as the reader goes on scrolling', () => {
    const { bar, scroller } = renderHarness('queue', { scrollHeight: 700, clientHeight: 600 });
    scrollTo(scroller, 100);
    expect(stowed(bar)).toBe(true);

    // The scroller grows, moving the scroll position. The reader's next
    // wheel event arrives before the scroll event that reports the move.
    layOut(scroller, { scrollHeight: 700, clientHeight: 656 });
    Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: 44 });
    fireEvent.wheel(scroller, { deltaY: 100 });
    fireEvent.scroll(scroller);
    expect(stowed(bar)).toBe(true);
  });

  it('ignores a scroll that a view makes as it opens', () => {
    const { bar, scroller } = renderHarness('agenda', { opened: true });
    // The Agenda tab centres its current item as it opens.
    scrollTo(scroller, 300);
    expect(stowed(bar)).toBe(false);

    fireEvent.wheel(scroller, { deltaY: 100 });
    scrollTo(scroller, 400);
    expect(stowed(bar)).toBe(true);
  });

  it('brings the bar back on a switch of view, and stows it again only as the new view scrolls', () => {
    const { bar, scroller, rerender } = renderHarness('agenda');
    scrollTo(scroller, 400);
    expect(stowed(bar)).toBe(true);

    rerender(<Harness view="queue" />);
    expect(stowed(bar)).toBe(false);
    rerender(<Harness view="agenda" />);
    expect(stowed(bar)).toBe(false);

    fireEvent.touchStart(scroller);
    scrollTo(scroller, 450);
    expect(stowed(bar)).toBe(true);
  });
});
