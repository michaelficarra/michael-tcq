import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { useOutOfView } from './useOutOfView.js';

/** A scroller holding a card, reporting whether the card has scrolled out of view. */
function Scroller({ enabled = true }: { enabled?: boolean }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const out = useOutOfView(enabled ? root : null, '[data-card]', 56);
  return (
    <div ref={setRoot}>
      <div data-card>Card</div>
      <p>{out ? 'out of view' : 'in view'}</p>
    </div>
  );
}

interface FakeObserver {
  callback: IntersectionObserverCallback;
  options: IntersectionObserverInit | undefined;
  targets: Element[];
  disconnected: boolean;
}

let observers: FakeObserver[] = [];

beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      record: FakeObserver;
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.record = { callback, options, targets: [], disconnected: false };
        observers.push(this.record);
      }
      observe(target: Element) {
        this.record.targets.push(target);
      }
      disconnect() {
        this.record.disconnected = true;
      }
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Tell the observer where the card now is, relative to its root's top at 100. */
function report(isIntersecting: boolean, cardBottom: number) {
  const observer = observers.at(-1)!;
  act(() => {
    observer.callback(
      [
        {
          isIntersecting,
          boundingClientRect: { bottom: cardBottom } as DOMRectReadOnly,
          rootBounds: { top: 100 } as DOMRectReadOnly,
        } as IntersectionObserverEntry,
      ],
      {} as IntersectionObserver,
    );
  });
}

describe('useOutOfView', () => {
  it('watches the target within its root, less the inset along the top', () => {
    render(<Scroller />);
    const observer = observers.at(-1)!;
    expect(observer.targets).toEqual([screen.getByText('Card')]);
    expect(observer.options?.root).toBe(screen.getByText('Card').parentElement);
    expect(observer.options?.rootMargin).toBe('-56px 0px 0px 0px');
  });

  it('is true once the target has scrolled up out of view, and false again once it returns', () => {
    render(<Scroller />);
    expect(screen.getByText('in view')).toBeInTheDocument();

    report(false, 80);
    expect(screen.getByText('out of view')).toBeInTheDocument();
    report(true, 300);
    expect(screen.getByText('in view')).toBeInTheDocument();
  });

  it('is false while the target is out of view below, not above', () => {
    render(<Scroller />);
    report(false, 900);
    expect(screen.getByText('in view')).toBeInTheDocument();
  });

  it('watches nothing without a root, and stops watching when it goes', () => {
    const { rerender } = render(<Scroller />);
    report(false, 80);
    const observer = observers.at(-1)!;

    rerender(<Scroller enabled={false} />);
    expect(observer.disconnected).toBe(true);
    expect(screen.getByText('in view')).toBeInTheDocument();
  });

  it('does nothing without IntersectionObserver', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<Scroller />);
    expect(screen.getByText('in view')).toBeInTheDocument();
  });
});
