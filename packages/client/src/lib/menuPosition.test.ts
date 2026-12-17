import { describe, it, expect } from 'vitest';
import { menuPosition } from './menuPosition.js';

/** A 100×30 button whose top-left corner is at (`left`, `top`). */
function button(left: number, top: number) {
  return { left, right: left + 100, top, bottom: top + 30 };
}

const viewport = { width: 800, height: 600 };
const menu = { width: 200, height: 150 };

describe('menuPosition', () => {
  it('opens a start-aligned menu just below its button, flush with its left edge', () => {
    expect(menuPosition(button(100, 50), menu, viewport, 'start')).toEqual({ left: 100, top: 86 });
  });

  it('opens an end-aligned menu flush with its button’s right edge', () => {
    expect(menuPosition(button(500, 50), menu, viewport, 'end')).toEqual({ left: 400, top: 86 });
  });

  it('moves a menu that would cross the right edge back inside the window', () => {
    // The button's left edge is at 700, so a 200px menu would end at 900.
    expect(menuPosition(button(700, 50), menu, viewport, 'start').left).toBe(800 - 8 - 200);
  });

  it('moves a menu that would cross the left edge back inside the window', () => {
    expect(menuPosition(button(20, 50), menu, viewport, 'end').left).toBe(8);
  });

  it('opens above its button when there is no room below but there is above', () => {
    // Below would run from 536 to 686, past the 600px window.
    expect(menuPosition(button(100, 500), menu, viewport, 'start').top).toBe(500 - 6 - 150);
  });

  it('stays below its button when there is room on neither side', () => {
    const tall = { width: 200, height: 500 };
    expect(menuPosition(button(100, 200), tall, viewport, 'start').top).toBe(236);
  });

  it('covers its button, if it may, as far as it must to stay inside the window', () => {
    const tall = { width: 200, height: 500 };
    expect(menuPosition(button(100, 200), tall, viewport, 'start', 'below', true).top).toBe(600 - 8 - 500);
    expect(menuPosition(button(100, 200), tall, viewport, 'start', 'above', true).top).toBe(8);
    // Its start stays visible even if its end can't.
    expect(menuPosition(button(100, 200), { width: 200, height: 700 }, viewport, 'start', 'below', true).top).toBe(8);
    // It covers nothing where there is room beside the button.
    expect(menuPosition(button(100, 50), menu, viewport, 'start', 'below', true).top).toBe(86);
  });

  it('pins a menu wider than the window to its left margin', () => {
    expect(menuPosition(button(100, 50), { width: 900, height: 150 }, viewport, 'start').left).toBe(8);
  });

  it('centres a centred menu on its button, unless that would cross the window’s edges', () => {
    // The button's centre is at 350, and half the menu is 100.
    expect(menuPosition(button(300, 50), menu, viewport, 'centre').left).toBe(250);
    expect(menuPosition(button(20, 50), menu, viewport, 'centre').left).toBe(8);
    expect(menuPosition(button(690, 50), menu, viewport, 'centre').left).toBe(800 - 8 - 200);
  });

  describe('preferring to be above', () => {
    it('opens above its button even when there is room below', () => {
      expect(menuPosition(button(100, 300), menu, viewport, 'start', 'above').top).toBe(300 - 6 - 150);
    });

    it('opens below when there is room only there', () => {
      expect(menuPosition(button(100, 50), menu, viewport, 'start', 'above').top).toBe(86);
    });

    it('stays above when there is room on neither side', () => {
      const tall = { width: 200, height: 500 };
      expect(menuPosition(button(100, 200), tall, viewport, 'start', 'above').top).toBe(200 - 6 - 500);
    });
  });
});
