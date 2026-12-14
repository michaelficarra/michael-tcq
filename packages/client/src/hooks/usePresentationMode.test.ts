import { act, fireEvent, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { usePresentationMode } from './usePresentationMode.js';

describe('usePresentationMode', () => {
  it('presents only once there is a meeting to present, however early it was asked to', () => {
    const { result, rerender } = renderHook(({ ready }) => usePresentationMode(ready), {
      initialProps: { ready: false },
    });
    act(() => result.current.toggle());
    expect(result.current.presenting).toBe(false);
    rerender({ ready: true });
    expect(result.current.presenting).toBe(true);
  });

  it('stops on Esc, unless that is for an input method that is composing text', () => {
    const { result } = renderHook(() => usePresentationMode(true));
    act(() => result.current.toggle());
    act(() => void fireEvent.keyDown(document.body, { key: 'Escape', isComposing: true }));
    expect(result.current.presenting).toBe(true);
    act(() => void fireEvent.keyDown(document.body, { key: 'Escape' }));
    expect(result.current.presenting).toBe(false);
  });
});
