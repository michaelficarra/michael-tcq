import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { useLayoutEffect } from 'react';
import { renderHook } from '@testing-library/react';
import {
  useKeyboardShortcuts,
  getShortcutsEnabled,
  setShortcutsEnabled,
  type Shortcut,
} from './useKeyboardShortcuts.js';

/** Simulate a keydown event on the window. */
function pressKey(key: string, opts?: Partial<KeyboardEventInit>) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...opts }));
}

describe('useKeyboardShortcuts', () => {
  it('calls the action when a matching key is pressed', () => {
    const action = vi.fn();
    const shortcuts: Shortcut[] = [{ key: 'n', description: 'Test', action }];

    renderHook(() => useKeyboardShortcuts(shortcuts, true));

    pressKey('n');
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('does not call actions for non-matching keys', () => {
    const action = vi.fn();
    const shortcuts: Shortcut[] = [{ key: 'n', description: 'Test', action }];

    renderHook(() => useKeyboardShortcuts(shortcuts, true));

    pressKey('x');
    expect(action).not.toHaveBeenCalled();
  });

  it('calls the action once for a key held down', () => {
    const action = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ key: 's', description: 'Next Speaker', action }], true));

    pressKey('s');
    pressKey('s', { repeat: true });
    pressKey('s', { repeat: true });
    expect(action).toHaveBeenCalledTimes(1);
  });

  describe('with the button that does the same on the page', () => {
    /** Adds the button for `key`, which is marked as unavailable or not. Returns a spy on its clicks. */
    function addButton(key: string, unavailable: boolean) {
      const button = document.createElement('button');
      button.setAttribute('aria-keyshortcuts', key);
      button.setAttribute('aria-disabled', String(unavailable));
      const onClick = vi.fn();
      button.addEventListener('click', onClick);
      document.body.append(button);
      return onClick;
    }
    afterEach(() => document.body.replaceChildren());

    it('presses the button instead of acting while it can’t be used, so that it says why', () => {
      const action = vi.fn();
      const onClick = addButton('r', true);
      renderHook(() => useKeyboardShortcuts([{ key: 'r', description: 'Reply', action }], true));
      pressKey('r');
      expect(onClick).toHaveBeenCalledOnce();
      expect(action).not.toHaveBeenCalled();
    });

    it('acts while it can be used, whatever another key’s button says', () => {
      const action = vi.fn();
      const onClick = addButton('r', false);
      const onOtherClick = addButton('n', true);
      renderHook(() => useKeyboardShortcuts([{ key: 'r', description: 'Reply', action }], true));
      pressKey('r');
      expect(action).toHaveBeenCalledOnce();
      expect(onClick).not.toHaveBeenCalled();
      expect(onOtherClick).not.toHaveBeenCalled();
    });
  });

  it('ignores shortcuts when Ctrl is held', () => {
    const action = vi.fn();
    const shortcuts: Shortcut[] = [{ key: 'n', description: 'Test', action }];

    renderHook(() => useKeyboardShortcuts(shortcuts, true));

    pressKey('n', { ctrlKey: true });
    expect(action).not.toHaveBeenCalled();
  });

  it('ignores shortcuts when Alt is held', () => {
    const action = vi.fn();
    const shortcuts: Shortcut[] = [{ key: 'n', description: 'Test', action }];

    renderHook(() => useKeyboardShortcuts(shortcuts, true));

    pressKey('n', { altKey: true });
    expect(action).not.toHaveBeenCalled();
  });

  it('ignores shortcuts when Meta is held', () => {
    const action = vi.fn();
    const shortcuts: Shortcut[] = [{ key: 'n', description: 'Test', action }];

    renderHook(() => useKeyboardShortcuts(shortcuts, true));

    pressKey('n', { metaKey: true });
    expect(action).not.toHaveBeenCalled();
  });

  it('ignores shortcuts when typing in an input', () => {
    const action = vi.fn();
    const shortcuts: Shortcut[] = [{ key: 'n', description: 'Test', action }];

    renderHook(() => useKeyboardShortcuts(shortcuts, true));

    // Create an input and dispatch the event from it
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
    document.body.removeChild(input);

    expect(action).not.toHaveBeenCalled();
  });

  it('ignores shortcuts when typing in a textarea', () => {
    const action = vi.fn();
    const shortcuts: Shortcut[] = [{ key: 'n', description: 'Test', action }];

    renderHook(() => useKeyboardShortcuts(shortcuts, true));

    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
    document.body.removeChild(textarea);

    expect(action).not.toHaveBeenCalled();
  });

  it('does not fire when disabled', () => {
    const action = vi.fn();
    const shortcuts: Shortcut[] = [{ key: 'n', description: 'Test', action }];

    renderHook(() => useKeyboardShortcuts(shortcuts, false));

    pressKey('n');
    expect(action).not.toHaveBeenCalled();
  });

  // A key can arrive after React has committed new shortcuts to the screen but
  // before its passive effects run. It must still reach the new shortcuts: the
  // home page renumbers its tab keys when the Admin tab disappears, so a stale
  // `2` would select a tab that is no longer there.
  it('dispatches to the latest committed shortcuts before passive effects run', () => {
    const stale = vi.fn();
    const fresh = vi.fn();

    const { rerender } = renderHook(
      ({ shortcuts }: { shortcuts: Shortcut[] }) => {
        useKeyboardShortcuts(shortcuts, true);
        // Layout effects run after the DOM commit and before passive effects,
        // so a key pressed from one lands in exactly that window.
        useLayoutEffect(() => pressKey('2'), [shortcuts]);
      },
      { initialProps: { shortcuts: [{ key: '2', description: 'Stale', action: stale }] } },
    );
    stale.mockClear();

    rerender({ shortcuts: [{ key: '2', description: 'Fresh', action: fresh }] });
    expect(fresh).toHaveBeenCalledTimes(1);
    expect(stale).not.toHaveBeenCalled();
  });
});

describe('getShortcutsEnabled / setShortcutsEnabled', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults to true when nothing is stored', () => {
    expect(getShortcutsEnabled()).toBe(true);
  });

  it('returns true after being set to true', () => {
    setShortcutsEnabled(true);
    expect(getShortcutsEnabled()).toBe(true);
  });

  it('returns false after being set to false', () => {
    setShortcutsEnabled(false);
    expect(getShortcutsEnabled()).toBe(false);
  });

  it('persists across calls', () => {
    setShortcutsEnabled(false);
    // Simulate a fresh read
    expect(getShortcutsEnabled()).toBe(false);
    setShortcutsEnabled(true);
    expect(getShortcutsEnabled()).toBe(true);
  });
});
