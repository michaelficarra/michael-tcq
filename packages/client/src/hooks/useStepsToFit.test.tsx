import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { useStepsToFit } from './useStepsToFit.js';

/** The width the row needs after 0, 1, 2, and 3 steps, by its content. */
const NEEDS: Record<string, number[]> = {
  long: [400, 300, 200, 100],
  short: [150, 120, 110, 100],
};

/** How wide the row is. jsdom has no layout, so the tests say. */
let width = 0;
/** Every number of steps the row has been drawn with. */
let drawn: number[] = [];
/** The callbacks of every ResizeObserver made, to run as a resize would. */
let resizeCallbacks: (() => void)[] = [];

function Row({ content = 'long', maxSteps = 3 }: { content?: string; maxSteps?: number }) {
  const [rowRef, steps] = useStepsToFit(maxSteps, content);
  drawn.push(steps);
  return (
    <div
      ref={rowRef}
      data-testid="row"
      // What the stubs below measure.
      data-needs={NEEDS[content][steps]}
    >
      {steps}
    </div>
  );
}

const steps = () => Number(screen.getByTestId('row').textContent);

function resizeTo(newWidth: number) {
  width = newWidth;
  act(() => {
    for (const callback of resizeCallbacks) callback();
  });
}

beforeEach(() => {
  width = 500;
  drawn = [];
  resizeCallbacks = [];
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return Math.max(width, Number(this.dataset.needs ?? 0));
  });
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('useStepsToFit', () => {
  it('takes no steps while the row fits', () => {
    width = 400;
    render(<Row />);
    expect(steps()).toBe(0);
  });

  it('takes the fewest steps with which the row fits', () => {
    width = 250;
    render(<Row />);
    expect(steps()).toBe(2);
  });

  it('takes every step, and no more, when none is enough', () => {
    width = 50;
    render(<Row />);
    expect(steps()).toBe(3);
  });

  it('takes steps as the row narrows, and gives them back as it widens', () => {
    render(<Row />);
    expect(steps()).toBe(0);
    resizeTo(350);
    expect(steps()).toBe(1);
    resizeTo(150);
    expect(steps()).toBe(3);
    resizeTo(300);
    expect(steps()).toBe(1);
    resizeTo(500);
    expect(steps()).toBe(0);
  });

  it('doesn’t start over when only the row’s height changes', () => {
    width = 250;
    render(<Row />);
    drawn = [];
    resizeTo(250);
    expect(drawn).toEqual([]);
  });

  it('measures afresh when the content changes', () => {
    width = 250;
    const { rerender } = render(<Row />);
    expect(steps()).toBe(2);
    rerender(<Row content="short" />);
    expect(steps()).toBe(0);
    rerender(<Row />);
    expect(steps()).toBe(2);
  });

  it('takes no steps with none to take', () => {
    width = 50;
    render(<Row maxSteps={0} />);
    expect(steps()).toBe(0);
  });

  it('fits the row as it mounts without ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    width = 250;
    render(<Row />);
    expect(steps()).toBe(2);
  });
});
