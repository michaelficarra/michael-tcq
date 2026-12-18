import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { LEAVE_GRACE_MS } from '../../hooks/useLeaveGrace.js';
import { Tooltip, TOOLTIP_DELAY_MS } from './Tooltip.js';

/** A button about which there is more to say, beside another, with a part that has a `title` of its own. */
function Harness({ content = 'Alice, Bob' }: { content?: ReactNode }) {
  return (
    <>
      <Tooltip content={content}>
        {(anchorProps) => (
          <button {...anchorProps}>
            Yes <time title="As typed">10:00</time>
          </button>
        )}
      </Tooltip>
      <button>No</button>
    </>
  );
}

const button = () => screen.getByRole('button', { name: /^Yes/ });
// Found only while it shows, as a closed popover is hidden from everyone.
const tooltip = () => screen.queryByRole('tooltip');
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

/** Rest a mouse on `element` for long enough to open its tooltip. */
function rest(element: HTMLElement) {
  fireEvent.pointerMove(element, { pointerType: 'mouse' });
  wait(TOOLTIP_DELAY_MS);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Tooltip', () => {
  it('shows once the pointer has rested on what it is about, until the pointer leaves', () => {
    render(<Harness />);
    fireEvent.pointerMove(button(), { pointerType: 'mouse' });
    wait(TOOLTIP_DELAY_MS - 1);
    // Still moving, so the wait starts again.
    fireEvent.pointerMove(button(), { pointerType: 'mouse' });
    wait(TOOLTIP_DELAY_MS - 1);
    expect(tooltip()).not.toBeInTheDocument();
    wait(1);
    expect(tooltip()).toHaveTextContent('Alice, Bob');

    // It waits a moment, for a pointer on its way to it.
    fireEvent.pointerLeave(button());
    wait(LEAVE_GRACE_MS - 1);
    expect(tooltip()).toBeInTheDocument();
    wait(1);
    expect(tooltip()).not.toBeInTheDocument();
  });

  it('stays while the pointer rests on it, and goes once the pointer has left it too', () => {
    render(<Harness />);
    rest(button());
    fireEvent.pointerLeave(button());
    fireEvent.pointerEnter(tooltip()!);
    wait(LEAVE_GRACE_MS);
    expect(tooltip()).toBeInTheDocument();

    fireEvent.pointerLeave(tooltip()!);
    wait(LEAVE_GRACE_MS);
    expect(tooltip()).not.toBeInTheDocument();
  });

  it('stays as the pointer goes back from it to what it is about', () => {
    render(<Harness />);
    rest(button());
    fireEvent.pointerLeave(button());
    fireEvent.pointerEnter(tooltip()!);
    fireEvent.pointerLeave(tooltip()!);
    fireEvent.pointerMove(button(), { pointerType: 'mouse' });
    wait(LEAVE_GRACE_MS);
    expect(tooltip()).toBeInTheDocument();
  });

  it('stays on a press of its own, such as on its scrollbar, and goes on a click', () => {
    render(<Harness />);
    rest(button());
    fireEvent.pointerLeave(button());
    fireEvent.pointerEnter(tooltip()!);
    fireEvent.pointerDown(tooltip()!, { pointerType: 'mouse' });
    wait(LEAVE_GRACE_MS);
    expect(tooltip()).toBeInTheDocument();

    fireEvent.click(tooltip()!);
    expect(tooltip()).not.toBeInTheDocument();
    // It comes back as it always does.
    rest(button());
    expect(tooltip()).toBeInTheDocument();
  });

  it('leaves the focus where it is when pressed', () => {
    render(<Harness />);
    rest(button());
    // `fireEvent` says whether the press may still do what it would by default.
    expect(fireEvent.mouseDown(tooltip()!)).toBe(false);
  });

  it('stays while the focus is in it, as a press on its scrollbar puts it there, and then gives it back', () => {
    render(<Harness content={<span tabIndex={-1}>Alice, Bob</span>} />);
    fireEvent.keyDown(document.body, { key: 'Tab' });
    act(() => button().focus());
    wait(TOOLTIP_DELAY_MS);
    const inside = screen.getByText('Alice, Bob');
    act(() => inside.focus());
    expect(tooltip()).toBeInTheDocument();

    fireEvent.keyDown(inside, { key: 'Escape' });
    expect(tooltip()).not.toBeInTheDocument();
    expect(button()).toHaveFocus();
  });

  it('goes once the focus leaves it for anything else', () => {
    render(<Harness content={<span tabIndex={-1}>Alice, Bob</span>} />);
    fireEvent.keyDown(document.body, { key: 'Tab' });
    act(() => button().focus());
    wait(TOOLTIP_DELAY_MS);
    act(() => screen.getByText('Alice, Bob').focus());
    act(() => screen.getByRole('button', { name: 'No' }).focus());
    expect(tooltip()).not.toBeInTheDocument();
  });

  it('doesn’t show for a pointer that has gone before then', () => {
    render(<Harness />);
    fireEvent.pointerMove(button(), { pointerType: 'mouse' });
    fireEvent.pointerLeave(button());
    wait(TOOLTIP_DELAY_MS);
    expect(tooltip()).not.toBeInTheDocument();
  });

  it('doesn’t show for a finger, which is there to press', () => {
    render(<Harness />);
    fireEvent.pointerMove(button(), { pointerType: 'touch' });
    wait(TOOLTIP_DELAY_MS);
    expect(tooltip()).not.toBeInTheDocument();
  });

  it('shows for keyboard focus, until the focus leaves', () => {
    render(<Harness />);
    // So that the focus counts as the keyboard's.
    fireEvent.keyDown(document.body, { key: 'Tab' });
    act(() => button().focus());
    wait(TOOLTIP_DELAY_MS);
    expect(tooltip()).toBeInTheDocument();

    act(() => screen.getByRole('button', { name: 'No' }).focus());
    expect(tooltip()).not.toBeInTheDocument();
  });

  it('describes what it is about even while it is closed, and not once it has nothing to say', () => {
    const { rerender } = render(<Harness />);
    expect(button()).toHaveAccessibleDescription('Alice, Bob');
    rerender(<Harness content={null} />);
    expect(button()).toHaveAccessibleDescription('');
    rest(button());
    expect(tooltip()).not.toBeInTheDocument();
  });

  it('goes on a press, and stays away until the pointer comes back', () => {
    render(<Harness />);
    rest(button());
    fireEvent.pointerDown(button(), { pointerType: 'mouse' });
    expect(tooltip()).not.toBeInTheDocument();
    rest(button());
    expect(tooltip()).not.toBeInTheDocument();

    fireEvent.pointerLeave(button());
    rest(button());
    expect(tooltip()).toBeInTheDocument();
  });

  it('goes on Esc, which then does nothing else', () => {
    const onKeyDown = vi.fn();
    render(
      <div onKeyDown={onKeyDown}>
        <Harness />
      </div>,
    );
    rest(button());
    fireEvent.keyDown(button(), { key: 'Escape' });
    expect(tooltip()).not.toBeInTheDocument();
    expect(onKeyDown).not.toHaveBeenCalled();

    // With nothing to close, Esc is for whatever else wants it.
    fireEvent.keyDown(button(), { key: 'Escape' });
    expect(onKeyDown).toHaveBeenCalledOnce();
  });

  it('gives way to the title of a part of what it is about', () => {
    render(<Harness />);
    rest(screen.getByText('10:00'));
    expect(tooltip()).not.toBeInTheDocument();

    rest(button());
    expect(tooltip()).toBeInTheDocument();
    fireEvent.pointerMove(screen.getByText('10:00'), { pointerType: 'mouse' });
    expect(tooltip()).not.toBeInTheDocument();
  });
});
