import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { useKeyboardInset } from './useKeyboardInset.js';

function Sheet() {
  useKeyboardInset();
  return null;
}

/** A visual viewport, the part of the page in view, over a page `innerHeight` tall. */
class FakeViewport extends EventTarget {
  height = 800;
  offsetTop = 0;
  scale = 1;
  change(changes: Partial<Pick<FakeViewport, 'height' | 'offsetTop' | 'scale'>>, event: 'resize' | 'scroll') {
    Object.assign(this, changes);
    this.dispatchEvent(new Event(event));
  }
}

const inset = () => document.documentElement.style.getPropertyValue('--tcq-keyboard-inset');

describe('useKeyboardInset', () => {
  let viewport: FakeViewport;
  beforeEach(() => {
    viewport = new FakeViewport();
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('innerHeight', 800);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is how much of the bottom of the page the keyboard covers, as it comes and goes', () => {
    render(<Sheet />);
    expect(inset()).toBe('0px');
    viewport.change({ height: 464 }, 'resize');
    expect(inset()).toBe('336px');
    viewport.change({ height: 800 }, 'resize');
    expect(inset()).toBe('0px');
  });

  it('allows for a keyboard that was up already', () => {
    viewport.height = 464;
    render(<Sheet />);
    expect(inset()).toBe('336px');
  });

  // Safari moves the view down the page, to keep the field clear of the keyboard.
  it('counts only what is below the view once the browser has moved it', () => {
    render(<Sheet />);
    viewport.change({ height: 464 }, 'resize');
    viewport.change({ offsetTop: 100 }, 'scroll');
    expect(inset()).toBe('236px');
  });

  it('isn’t mistaken by a page that has been zoomed into, or is drawn past its end', () => {
    render(<Sheet />);
    viewport.change({ height: 400, scale: 2 }, 'resize');
    expect(inset()).toBe('0px');
    viewport.change({ height: 800, scale: 1, offsetTop: 20 }, 'scroll');
    expect(inset()).toBe('0px');
  });

  it('is gone once unmounted', () => {
    const { unmount } = render(<Sheet />);
    unmount();
    expect(inset()).toBe('');
    viewport.change({ height: 464 }, 'resize');
    expect(inset()).toBe('');
  });

  it('does nothing without a visual viewport', () => {
    vi.stubGlobal('visualViewport', undefined);
    render(<Sheet />);
    expect(inset()).toBe('');
  });
});
