import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { ActionButton } from './ActionButton.js';
import type { Unavailable } from '../../lib/unavailable.js';
import { expectAvailable, expectUnavailable } from '../../test/availability.js';

const REASON = 'The queue is empty.';

interface HarnessProps {
  unavailable?: Unavailable;
  onClick?: () => void;
  onSubmit?: () => void;
  /** Hears what reaches the elements around the button. */
  onAncestorClick?: () => void;
}

/** A form whose submit button can't always be used, with a field before it. */
function Harness({ unavailable, onClick, onSubmit, onAncestorClick }: HarnessProps) {
  return (
    <div onClick={onAncestorClick}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit?.();
        }}
      >
        <input aria-label="Field" />
        <ActionButton look="primary" type="submit" unavailable={unavailable} onClick={onClick} title="Copies the queue">
          Copy
        </ActionButton>
      </form>
    </div>
  );
}

const button = () => screen.getByRole('button', { name: 'Copy' });
const hint = () => screen.queryByRole('status');

describe('ActionButton', () => {
  it('acts on a press while it can be used', () => {
    const onClick = vi.fn();
    const onSubmit = vi.fn();
    render(<Harness onClick={onClick} onSubmit={onSubmit} />);
    expectAvailable(button());
    expect(button()).toHaveAttribute('title', 'Copies the queue');

    fireEvent.click(button());
    expect(onClick).toHaveBeenCalledOnce();
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(hint()).not.toBeInTheDocument();
  });

  it('says why, and does nothing else, on a press while it can’t', () => {
    const onClick = vi.fn();
    const onSubmit = vi.fn();
    render(<Harness unavailable={REASON} onClick={onClick} onSubmit={onSubmit} />);
    expectUnavailable(button(), REASON);
    expect(hint()).not.toBeInTheDocument();

    fireEvent.click(button());
    expect(hint()).toHaveTextContent(REASON);
    expect(onClick).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('keeps the bubble open through a double click, and when pressed again', () => {
    render(<Harness unavailable={REASON} />);
    for (const detail of [1, 2, 1]) {
      fireEvent.pointerDown(button());
      fireEvent.click(button(), { detail });
      expect(hint()).toHaveTextContent(REASON);
    }
  });

  it('says nothing on the second click of a double click whose first click used it', () => {
    const { rerender } = render(<Harness />);
    fireEvent.click(button(), { detail: 1 });
    rerender(<Harness unavailable={REASON} />);
    fireEvent.click(button(), { detail: 2 });
    expect(hint()).not.toBeInTheDocument();
  });

  it('ignores a press without a word while it is only held after the last', () => {
    const onClick = vi.fn();
    render(<Harness unavailable onClick={onClick} />);
    expectUnavailable(button(), 'Copies the queue');
    fireEvent.click(button());
    expect(onClick).not.toHaveBeenCalled();
    expect(hint()).not.toBeInTheDocument();
  });

  describe('its bubble goes', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Render the button with its bubble open. */
    function renderOpen(props: HarnessProps = {}) {
      const view = render(<Harness unavailable={REASON} {...props} />);
      button().focus();
      fireEvent.click(button());
      expect(hint()).toBeInTheDocument();
      return view;
    }

    it('on a press anywhere else', () => {
      renderOpen();
      fireEvent.pointerDown(document.body);
      expect(hint()).not.toBeInTheDocument();
    });

    it('on a press on itself, which reaches nothing around the button', () => {
      const onAncestorClick = vi.fn();
      renderOpen({ onAncestorClick });
      onAncestorClick.mockClear();
      // It stays until the click, which would otherwise land on whatever is behind it.
      fireEvent.pointerDown(hint()!);
      fireEvent.click(hint()!);
      expect(hint()).not.toBeInTheDocument();
      expect(onAncestorClick).not.toHaveBeenCalled();
    });

    it('when the focus moves on', () => {
      renderOpen();
      act(() => screen.getByLabelText('Field').focus());
      expect(hint()).not.toBeInTheDocument();
    });

    it('on Esc, which then closes nothing else', () => {
      renderOpen();
      // As the browser does before it closes a dialog or a menu. False means that it was cancelled.
      expect(fireEvent.keyDown(button(), { key: 'Escape' })).toBe(false);
      expect(hint()).not.toBeInTheDocument();
      expect(fireEvent.keyDown(button(), { key: 'Escape' })).toBe(true);
    });

    it('on any other key, but not one pressed on the button', () => {
      renderOpen();
      fireEvent.keyDown(button(), { key: 'Enter' });
      expect(hint()).toBeInTheDocument();
      // As a shortcut is, wherever the focus is.
      fireEvent.keyDown(document.body, { key: 's' });
      expect(hint()).not.toBeInTheDocument();
    });

    it('once the button can be used, but not before there was time to read it', () => {
      const { rerender } = renderOpen();
      act(() => vi.advanceTimersByTime(500));
      rerender(<Harness />);
      act(() => vi.advanceTimersByTime(900));
      expect(hint()).toHaveTextContent(REASON);
      act(() => vi.advanceTimersByTime(100));
      expect(hint()).not.toBeInTheDocument();

      // It doesn't come back with the next reason.
      rerender(<Harness unavailable="The queue is full" />);
      expect(hint()).not.toBeInTheDocument();
    });

    it('at once if the button is held again, as once it has been used', () => {
      const { rerender } = renderOpen({ unavailable: 'The queue just changed' });
      rerender(<Harness />);
      expect(hint()).toBeInTheDocument();
      // Held after being pressed, whether or not there is a reason to give.
      rerender(<Harness unavailable />);
      expect(hint()).not.toBeInTheDocument();

      rerender(<Harness unavailable="The queue just changed" />);
      fireEvent.click(button());
      rerender(<Harness />);
      rerender(<Harness unavailable="The queue just changed" />);
      expect(hint()).not.toBeInTheDocument();
    });

    it('but not on a timer while the button still can’t be used', () => {
      renderOpen();
      act(() => vi.advanceTimersByTime(60_000));
      expect(hint()).toBeInTheDocument();
    });
  });

  it('follows the reason as it changes', () => {
    const { rerender } = render(<Harness unavailable={REASON} />);
    fireEvent.click(button());
    rerender(<Harness unavailable="The queue is full" />);
    expect(hint()).toHaveTextContent('The queue is full');
  });
});
