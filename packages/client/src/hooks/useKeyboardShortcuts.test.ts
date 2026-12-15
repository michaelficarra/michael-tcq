import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { useLayoutEffect } from 'react';
import { fireEvent, renderHook } from '@testing-library/react';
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
    renderHook(() => useKeyboardShortcuts([{ key: 's', description: 'Next speaker', action }], true));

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

  describe('after typing in a text field', () => {
    const action = vi.fn();

    beforeEach(() => {
      vi.useFakeTimers();
      action.mockClear();
      renderHook(() => useKeyboardShortcuts([{ key: 'p', description: 'Point of Order', action }], true));
    });
    afterEach(() => {
      vi.useRealTimers();
      document.body.replaceChildren();
    });

    /** Adds a field to the page, and gives it the focus. */
    function addField(tag: 'input' | 'textarea' = 'textarea') {
      const field = document.createElement(tag);
      document.body.append(field);
      field.focus();
      return field;
    }

    /** Presses `key` in `field`, which gets what it types, if anything. */
    function typeIn(
      field: HTMLElement,
      key: string,
      { types = true, ...init }: KeyboardEventInit & { types?: boolean } = {},
    ) {
      fireEvent.keyDown(field, { key, ...init });
      if (types) fireEvent.input(field);
    }

    /** Presses `key` with nothing in particular having the focus. */
    const pressOnPage = (key: string) => fireEvent.keyDown(document.body, { key });

    it('ignores the rest of a sentence whose field is taken away, however long it is', () => {
      const field = addField();
      typeIn(field, 'u');
      field.remove();
      for (const key of 'p, then plenty of other letters, p') {
        vi.advanceTimersByTime(300);
        pressOnPage(key);
      }
      expect(action).not.toHaveBeenCalled();
    });

    it('acts again once nothing has been pressed for 2 seconds', () => {
      const field = addField();
      typeIn(field, 'u');
      field.remove();
      vi.advanceTimersByTime(1900);
      pressOnPage('p');
      vi.advanceTimersByTime(1900);
      pressOnPage('p');
      expect(action).not.toHaveBeenCalled();

      vi.advanceTimersByTime(2000);
      pressOnPage('p');
      expect(action).toHaveBeenCalledOnce();
    });

    // A closing dialog gives the focus back, but stays on the page while it fades.
    it('ignores the rest of a sentence when the focus is moved from a field that stays', () => {
      const field = addField();
      typeIn(field, 'u');
      field.blur();
      pressOnPage('p');
      expect(action).not.toHaveBeenCalled();
    });

    it.each([
      ['Enter', { key: 'Enter' }],
      ['Ctrl+Enter', { key: 'Enter', ctrlKey: true }],
      ['Escape', { key: 'Escape' }],
      ['Tab', { key: 'Tab' }],
    ])('acts at once after the user leaves the field with %s', (_, { key, ...init }) => {
      const field = addField();
      typeIn(field, 'u');
      typeIn(field, key, { ...init, types: false });
      field.remove();
      pressOnPage('p');
      expect(action).toHaveBeenCalledOnce();
    });

    it('acts at once after the user presses something outside the field', () => {
      const field = addField();
      const save = document.createElement('button');
      document.body.append(save);
      typeIn(field, 'u');
      fireEvent.pointerDown(save);
      field.remove();
      pressOnPage('p');
      expect(action).toHaveBeenCalledOnce();
    });

    it('takes a press inside the field as part of writing in it', () => {
      const field = addField();
      typeIn(field, 'u');
      fireEvent.pointerDown(field);
      field.remove();
      pressOnPage('p');
      expect(action).not.toHaveBeenCalled();
    });

    it('takes an Enter that starts a new line as typing', () => {
      const field = addField();
      typeIn(field, 'Enter');
      field.remove();
      pressOnPage('p');
      expect(action).not.toHaveBeenCalled();
    });

    it.each([
      ['while composing', { isComposing: true }],
      ['just after composing, as Safari reports it', { keyCode: 229 }],
    ])('takes an Enter %s as typing', (_, init) => {
      const field = addField();
      typeIn(field, 'か');
      typeIn(field, 'Enter', { ...init, types: false });
      field.remove();
      pressOnPage('p');
      expect(action).not.toHaveBeenCalled();
    });

    it.each(['Escape', 'Tab'])('acts again as soon as %s is pressed on the page', (key) => {
      const field = addField();
      typeIn(field, 'u');
      field.remove();
      pressOnPage('p');
      pressOnPage(key);
      pressOnPage('p');
      expect(action).toHaveBeenCalledOnce();
    });

    it('goes on ignoring the sentence after an Enter on the page, which may be meant as a new line', () => {
      const field = addField();
      typeIn(field, 'u');
      field.remove();
      pressOnPage('Enter');
      pressOnPage('p');
      expect(action).not.toHaveBeenCalled();
    });

    /** Presses `key` on a button, and says whether that was left to press it. */
    function pressOnButton(key: string) {
      const button = document.createElement('button');
      document.body.append(button);
      button.focus();
      return fireEvent.keyDown(button, { key });
    }

    it.each([' ', 'Enter'])('keeps the rest of a sentence from pressing a button with %j', (key) => {
      const field = addField();
      typeIn(field, 'u');
      field.remove();
      vi.advanceTimersByTime(1900);
      expect(pressOnButton(key)).toBe(false);
      vi.advanceTimersByTime(1900);
      expect(pressOnButton(key)).toBe(false);
      vi.advanceTimersByTime(2000);
      expect(pressOnButton(key)).toBe(true);
    });

    it.each([' ', 'Enter'])('lets %j press a button that the user has tabbed to', (key) => {
      const field = addField();
      typeIn(field, 'u');
      typeIn(field, 'Tab', { types: false });
      expect(pressOnButton(key)).toBe(true);
    });

    it('leaves what is typed into a field alone', () => {
      const field = addField();
      typeIn(field, 'u');
      expect(fireEvent.keyDown(field, { key: ' ' })).toBe(true);
    });

    it('doesn’t take ticking a checkbox as typing', () => {
      const checkbox = addField('input') as HTMLInputElement;
      checkbox.type = 'checkbox';
      checkbox.click();
      checkbox.remove();
      pressOnPage('p');
      expect(action).toHaveBeenCalledOnce();
    });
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
