import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { MAX_DEFERRAL_MS, useDeferredDraw } from './useDeferredDraw.js';

/** Whether React never gets to what it has put off, as on a phone too slow to draw it between 2 updates. */
let starved = false;

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>();
  return {
    ...react,
    useDeferredValue: <T,>(value: T, initialValue: T) => {
      const deferred = react.useDeferredValue(value, initialValue);
      return starved ? initialValue : deferred;
    },
  };
});

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  starved = false;
});

/** Render the hook, and collect what it returns at each render. */
function renderDeferred(ready: boolean) {
  const answers: boolean[] = [];
  const hook = renderHook(
    (props: { ready: boolean }) => {
      const answer = useDeferredDraw(props.ready);
      answers.push(answer);
      return answer;
    },
    { initialProps: { ready } },
  );
  return { ...hook, answers };
}

describe('useDeferredDraw', () => {
  it('has the first render go without, and one soon after draw it', () => {
    const { answers, result } = renderDeferred(true);
    expect(answers[0]).toBe(false);
    expect(result.current).toBe(true);
  });

  it('waits for there to be something to draw', () => {
    const { answers, result, rerender } = renderDeferred(false);
    act(() => vi.advanceTimersByTime(2 * MAX_DEFERRAL_MS));
    expect(result.current).toBe(false);

    answers.length = 0;
    rerender({ ready: true });
    expect(answers[0]).toBe(false);
    expect(result.current).toBe(true);
  });

  it('puts off drawing for only so long, however busy the page is', () => {
    starved = true;
    const { result } = renderDeferred(true);
    act(() => vi.advanceTimersByTime(MAX_DEFERRAL_MS - 1));
    expect(result.current).toBe(false);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(true);
  });
});
