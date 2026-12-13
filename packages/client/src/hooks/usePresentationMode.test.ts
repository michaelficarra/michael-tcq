import { act, renderHook } from '@testing-library/react';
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
});
