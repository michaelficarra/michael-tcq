import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrollPane } from './ScrollPane.js';

/** The callbacks of every ResizeObserver made, to run as a resize would. */
let resizeCallbacks: Array<() => void>;

beforeEach(() => {
  resizeCallbacks = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resizeCallbacks.push(callback);
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/**
 * Render a pane and lay it out, since jsdom has no layout: 200px wide and
 * 100px tall, over content `scrollHeight` tall, with a native scrollbar that
 * takes `scrollbarWidth` from the content (0 for one that overlays it).
 */
function renderPane({ scrollHeight, scrollbarWidth = 0 }: { scrollHeight: number; scrollbarWidth?: number }) {
  const { container } = render(
    <ScrollPane>
      <p>Content</p>
    </ScrollPane>,
  );
  const scroller = screen.getByText('Content').closest<HTMLElement>('.overflow-y-auto')!;
  const layout = { scrollHeight, clientHeight: 100, offsetWidth: 200, clientWidth: 200 - scrollbarWidth };
  for (const [property, value] of Object.entries(layout)) {
    Object.defineProperty(scroller, property, { configurable: true, value });
  }
  act(() => resizeCallbacks.forEach((callback) => callback()));
  /** The drawn scrollbar's thumb, or null while none is drawn. */
  const thumb = () => container.querySelector<HTMLElement>('[aria-hidden="true"] > div');
  return { pane: scroller.parentElement!, scroller, thumb };
}

describe('ScrollPane', () => {
  it('draws a scrollbar where the native one overlays the content, and so hides itself', () => {
    const { thumb } = renderPane({ scrollHeight: 400 });
    expect(thumb()).toHaveStyle({ top: '0%', height: '25%' });
  });

  it('leaves a native scrollbar that takes up space, and so always shows, to show by itself', () => {
    const { thumb } = renderPane({ scrollHeight: 400, scrollbarWidth: 15 });
    expect(thumb()).toBeNull();
  });

  it('draws no scrollbar while everything fits', () => {
    const { thumb } = renderPane({ scrollHeight: 100 });
    expect(thumb()).toBeNull();
  });

  it.each([0, 15])('marks the pane while its content overflows, with a scrollbar %ipx wide', (scrollbarWidth) => {
    expect(renderPane({ scrollHeight: 400, scrollbarWidth }).pane).toHaveAttribute('data-overflows');
    cleanup();
    expect(renderPane({ scrollHeight: 100 }).pane).not.toHaveAttribute('data-overflows');
  });

  it('moves the thumb as the content scrolls, keeping it on the track when scrolling overshoots', () => {
    const { scroller, thumb } = renderPane({ scrollHeight: 400 });
    scroller.scrollTop = 200;
    fireEvent.scroll(scroller);
    expect(thumb()).toHaveStyle({ top: '50%', height: '25%' });

    // Safari's elastic scrolling goes past the end, then eases back.
    scroller.scrollTop = 340;
    fireEvent.scroll(scroller);
    expect(thumb()).toHaveStyle({ top: '75%', height: '25%' });
  });

  it('keeps the clicks on the scrollbar it draws to itself, as they are only for scrolling', () => {
    const onClick = vi.fn();
    const { thumb } = renderPane({ scrollHeight: 400 });
    document.body.addEventListener('click', onClick);
    try {
      fireEvent.click(thumb()!);
      fireEvent.click(thumb()!.parentElement!);
      expect(onClick).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText('Content'));
      expect(onClick).toHaveBeenCalledOnce();
    } finally {
      document.body.removeEventListener('click', onClick);
    }
  });

  it('scrolls the content as the thumb is dragged, until it is let go', () => {
    const { scroller, thumb } = renderPane({ scrollHeight: 400 });
    const handle = thumb()!;
    // jsdom has no pointer capture. The browser fires `lostpointercapture`
    // when the pointer is let go.
    handle.setPointerCapture = vi.fn();
    Object.defineProperty(handle.parentElement!, 'clientHeight', { value: 80 });

    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 10 });
    // A quarter of the 80px track is a quarter of the content.
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 30 });
    expect(scroller.scrollTop).toBe(100);

    fireEvent.lostPointerCapture(handle, { pointerId: 1 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 50 });
    expect(scroller.scrollTop).toBe(100);
  });
});
