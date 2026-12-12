import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { matchPhone } from '../test/matchPhone.js';
import { matchMediaQuery } from '../test/matchMediaQuery.js';
import { TOUCH_ONLY_MEDIA_QUERY, useDragHandles } from './useDragHandles.js';

const restores: (() => void)[] = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

const shown = () => renderHook(() => useDragHandles()).result.current;

describe('useDragHandles', () => {
  it('shows the handles in a wide window, whether or not a pointer is reported', () => {
    // Without a pointer, the handles still work by keyboard.
    expect(shown()).toBe(true);
  });

  it('hides them in the phone layout, which has no room for them', () => {
    restores.push(matchPhone(true));
    expect(shown()).toBe(false);
  });

  it('hides them in a wide window on a touch-only device, where they can’t be dragged', () => {
    restores.push(matchMediaQuery(TOUCH_ONLY_MEDIA_QUERY, true));
    expect(shown()).toBe(false);
  });

  it('asks for touch without a precise pointer, so a laptop with both keeps them', () => {
    // jsdom evaluates no media queries, so this pins the question asked. The
    // e2e suite checks how a browser answers it.
    const asked = vi.spyOn(window, 'matchMedia');
    restores.push(() => asked.mockRestore());
    shown();
    expect(asked).toHaveBeenCalledWith('(any-pointer: coarse) and (not (any-pointer: fine))');
  });
});
