import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { PresentingHint } from './PresentingHint.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { TOUCH_ONLY_MEDIA_QUERY } from '../hooks/useDragHandles.js';
import { setShortcutsEnabled } from '../hooks/useKeyboardShortcuts.js';
import { matchMediaQuery } from '../test/matchMediaQuery.js';

describe('PresentingHint', () => {
  let restoreTouch: (() => void) | undefined;

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    restoreTouch?.();
    restoreTouch = undefined;
    localStorage.clear();
  });

  function renderHint(onStop = vi.fn()) {
    render(
      <PreferencesProvider>
        <PresentingHint onStop={onStop} />
      </PreferencesProvider>,
    );
    return onStop;
  }

  const hint = () => screen.queryByText(/stop presenting/i);
  /** Let time pass in steps, as the fade's timer starts only once the one before it has been acted on. */
  function pass(ms: number) {
    for (let passed = 0; passed < ms; passed += 500) act(() => void vi.advanceTimersByTime(500));
  }
  /** Touch the page, as `pointerType` does, at the start of a tap or of a scroll. */
  function touch(pointerType: string, target: Element | Window = window) {
    // jsdom's events take no `pointerType`.
    const event = new Event('pointerdown', { bubbles: true });
    Object.defineProperty(event, 'pointerType', { value: pointerType });
    fireEvent(target, event);
  }

  it('names the keys that stop presenting, then goes', () => {
    renderHint();
    expect(hint()).toHaveTextContent('Press F or Esc to stop presenting');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    pass(3000);
    expect(hint()).toBeInTheDocument();
    pass(5000);
    expect(hint()).not.toBeInTheDocument();
  });

  it('names only Esc while shortcuts are off, as F does nothing then', () => {
    setShortcutsEnabled(false);
    renderHint();
    expect(hint()).toHaveTextContent('Press Esc to stop presenting');
  });

  it('is a button on a device with touch alone, which may have no keys', () => {
    restoreTouch = matchMediaQuery(TOUCH_ONLY_MEDIA_QUERY, true);
    const onStop = renderHint();
    fireEvent.click(screen.getByRole('button', { name: 'Stop presenting' }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it('comes back as a button when the screen is touched, on any device', () => {
    const onStop = renderHint();
    pass(8000);
    touch('mouse');
    expect(hint()).not.toBeInTheDocument();

    touch('touch');
    fireEvent.click(screen.getByRole('button', { name: 'Stop presenting' }));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it('stays the same button while it is being pressed, however often the screen is touched', () => {
    restoreTouch = matchMediaQuery(TOUCH_ONLY_MEDIA_QUERY, true);
    renderHint();
    const button = screen.getByRole('button', { name: 'Stop presenting' });
    pass(4000);
    touch('touch', button);
    pass(4000);
    // The touch began its time again, and left the element that the click lands on in place.
    expect(screen.getByRole('button', { name: 'Stop presenting' })).toBe(button);
  });
});
