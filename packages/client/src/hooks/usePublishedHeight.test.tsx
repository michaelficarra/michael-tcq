import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { useRef } from 'react';
import { usePublishedHeight } from './usePublishedHeight.js';

function Bar() {
  const ref = useRef<HTMLDivElement>(null);
  usePublishedHeight(ref, '--test-bar-height');
  return <div ref={ref}>Bar</div>;
}

/** The callbacks of every ResizeObserver made, to run as a resize would. */
let resizeCallbacks: (() => void)[] = [];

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
  document.documentElement.style.removeProperty('--test-bar-height');
});

describe('usePublishedHeight', () => {
  it('publishes the element’s height on the root element as it resizes', () => {
    const { container } = render(<Bar />);
    const bar = container.firstElementChild as HTMLElement;
    Object.defineProperty(bar, 'offsetHeight', { configurable: true, value: 56 });

    for (const callback of resizeCallbacks) callback();
    expect(document.documentElement.style.getPropertyValue('--test-bar-height')).toBe('56px');
  });

  it('takes the property away again once unmounted', () => {
    const { unmount } = render(<Bar />);
    for (const callback of resizeCallbacks) callback();
    expect(document.documentElement.style.getPropertyValue('--test-bar-height')).toBe('0px');

    unmount();
    expect(document.documentElement.style.getPropertyValue('--test-bar-height')).toBe('');
  });

  it('does nothing without ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    expect(() => render(<Bar />)).not.toThrow();
    expect(document.documentElement.style.getPropertyValue('--test-bar-height')).toBe('');
  });
});
