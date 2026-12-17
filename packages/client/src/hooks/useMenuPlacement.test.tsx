import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useMenuPlacement } from './useMenuPlacement.js';

// jsdom has no layout, so the trigger reports whatever rect a test gives it,
// and the menu a fixed size.
let triggerRect: DOMRect;
let trigger: HTMLButtonElement;
let menu: HTMLDivElement;
let scroller: HTMLDivElement;

beforeEach(() => {
  triggerRect = new DOMRect(100, 40, 80, 30);
  trigger = document.createElement('button');
  trigger.getBoundingClientRect = () => triggerRect;
  menu = document.createElement('div');
  menu.getBoundingClientRect = () => new DOMRect(0, 0, 120, 60);
  scroller = document.createElement('div');
  document.body.append(trigger, menu, scroller);
});

afterEach(() => {
  vi.unstubAllGlobals();
  trigger.remove();
  menu.remove();
  scroller.remove();
});

/** The menu's placed position, as numbers. */
function placed() {
  return { top: parseFloat(menu.style.top), left: parseFloat(menu.style.left) };
}

/** Moves the trigger, as scrolling or resizing the page would. */
function moveTrigger(top: number) {
  triggerRect = new DOMRect(100, top, 80, 30);
}

function renderPlacement(open: boolean, options?: Parameters<typeof useMenuPlacement>[4]) {
  return renderHook(({ open }) => useMenuPlacement(open, { current: menu }, { current: trigger }, 'start', options), {
    initialProps: { open },
  });
}

describe('useMenuPlacement', () => {
  it('places an open menu just below its trigger, lined up with its start', () => {
    renderPlacement(true);
    // 6px below the trigger's bottom edge (40 + 30).
    expect(placed()).toEqual({ top: 76, left: 100 });
  });

  it('leaves the menu where it was placed when the page scrolls or resizes', () => {
    renderPlacement(true);
    moveTrigger(200);
    scroller.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('resize'));
    expect(placed()).toEqual({ top: 76, left: 100 });
  });

  it('says which side it is on, and where along it the trigger’s centre is, for a menu that points at it', () => {
    renderPlacement(true);
    expect(menu).toHaveAttribute('data-side', 'below');
    // The trigger is 80px wide, and lined up with the menu's start.
    expect(menu.style.getPropertyValue('--tcq-anchor-x')).toBe('40px');
  });

  it('goes above its trigger when that is preferred', () => {
    moveTrigger(300);
    renderPlacement(true, { prefer: 'above' });
    // 6px above the trigger's top edge, less the menu's 60px height.
    expect(placed().top).toBe(234);
    expect(menu).toHaveAttribute('data-side', 'above');
  });

  describe('with follow', () => {
    it('places the menu again when any element scrolls', () => {
      renderPlacement(true, { follow: true });
      moveTrigger(200);
      // Scroll events don't bubble, so this reaches the hook only if it listens in the capture phase.
      scroller.dispatchEvent(new Event('scroll'));
      expect(placed()).toEqual({ top: 236, left: 100 });
    });

    it('places the menu again when the window resizes', () => {
      renderPlacement(true, { follow: true });
      moveTrigger(10);
      window.dispatchEvent(new Event('resize'));
      expect(placed()).toEqual({ top: 46, left: 100 });
    });

    it('places the menu again when its contents change its size', () => {
      let resized = () => {};
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            resized = callback;
          }
          observe() {}
          disconnect() {}
        },
      );
      // Beside the bottom of the window, so the menu is above its trigger.
      moveTrigger(window.innerHeight - 40);
      renderPlacement(true, { follow: true });
      const { top } = placed();
      menu.getBoundingClientRect = () => new DOMRect(0, 0, 120, 80);
      resized();
      expect(placed().top).toBe(top - 20);
    });

    it('stops following once the menu closes', () => {
      const { rerender } = renderPlacement(true, { follow: true });
      rerender({ open: false });
      moveTrigger(200);
      scroller.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('resize'));
      expect(placed()).toEqual({ top: 76, left: 100 });
    });
  });
});
