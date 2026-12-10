import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SWIPE_THRESHOLD_PX, useSheetSwipe, type SheetSwipeOptions } from './useSheetSwipe.js';
import { matchPhone } from '../test/matchPhone.js';

/** A sheet whose handle can be swiped, moving the sheet when `follow` is set. */
function Sheet(props: SheetSwipeOptions) {
  const swipe = useSheetSwipe(props);
  return (
    <section aria-label="Sheet">
      <div {...swipe}>Handle</div>
    </section>
  );
}

/** Swipe the handle from `fromY` to `toY`, ending with `end`. */
function swipe(fromY: number, toY: number, end: 'pointerUp' | 'pointerCancel' = 'pointerUp') {
  const handle = screen.getByText('Handle');
  fireEvent.pointerDown(handle, { pointerId: 1, clientY: fromY });
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: (fromY + toY) / 2 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: toY });
  fireEvent[end](handle, { pointerId: 1, clientY: toY });
}

let restorePhone: (() => void) | undefined;

afterEach(() => {
  restorePhone?.();
  restorePhone = undefined;
});

describe('useSheetSwipe', () => {
  it('fires once a swipe in its direction passes the threshold', () => {
    restorePhone = matchPhone(true);
    const onSwipe = vi.fn();
    render(<Sheet direction="down" onSwipe={onSwipe} />);

    swipe(100, 100 + SWIPE_THRESHOLD_PX - 1);
    expect(onSwipe).not.toHaveBeenCalled();
    swipe(100, 100 + SWIPE_THRESHOLD_PX);
    expect(onSwipe).toHaveBeenCalledTimes(1);
  });

  it('ignores a swipe the other way', () => {
    restorePhone = matchPhone(true);
    const onSwipe = vi.fn();
    render(<Sheet direction="up" onSwipe={onSwipe} />);

    swipe(100, 300);
    expect(onSwipe).not.toHaveBeenCalled();
    swipe(300, 100);
    expect(onSwipe).toHaveBeenCalledTimes(1);
  });

  it('ignores a cancelled swipe', () => {
    restorePhone = matchPhone(true);
    const onSwipe = vi.fn();
    render(<Sheet direction="down" onSwipe={onSwipe} />);

    swipe(100, 300, 'pointerCancel');
    expect(onSwipe).not.toHaveBeenCalled();
  });

  it('does nothing outside the phone layout', () => {
    restorePhone = matchPhone(false);
    const onSwipe = vi.fn();
    render(<Sheet direction="down" onSwipe={onSwipe} follow={(el) => el.closest('section')} />);

    const handle = screen.getByText('Handle');
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 300 });
    expect(screen.getByRole('region', { name: 'Sheet' }).style.translate).toBe('');
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 300 });
    expect(onSwipe).not.toHaveBeenCalled();
  });

  it('moves the followed element with the pointer, at once and never past where it started', () => {
    restorePhone = matchPhone(true);
    render(<Sheet direction="down" onSwipe={() => {}} follow={(el) => el.closest('section')} />);
    const sheet = screen.getByRole('region', { name: 'Sheet' });
    const handle = screen.getByText('Handle');

    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 130 });
    expect(sheet.style.translate).toBe('0px 30px');
    expect(sheet.style.transition).toBe('none');
    fireEvent.pointerMove(handle, { pointerId: 1, clientY: 60 });
    // `0 0px`, serialised without its zero y.
    expect(sheet.style.translate).toBe('0px');
  });

  it.each([
    ['falls short', 30],
    ['counts', SWIPE_THRESHOLD_PX],
  ])('hands the followed element back to its own transition when a swipe %s', (_, distance) => {
    restorePhone = matchPhone(true);
    render(<Sheet direction="down" onSwipe={() => {}} follow={(el) => el.closest('section')} />);
    const sheet = screen.getByRole('region', { name: 'Sheet' });

    swipe(100, 100 + distance);
    expect(sheet.style.translate).toBe('');
    expect(sheet.style.transition).toBe('');
  });

  it('stops following the pointer, and puts the followed element back, if it unmounts mid-swipe', () => {
    restorePhone = matchPhone(true);
    const onSwipe = vi.fn();
    // The sheet stays mounted while the handle, and the hook, unmount.
    function Host({ withHandle }: { withHandle: boolean }) {
      return <section aria-label="Sheet">{withHandle && <Handle />}</section>;
    }
    function Handle() {
      const props = useSheetSwipe({ direction: 'down', onSwipe, follow: (el) => el.closest('section') });
      return <div {...props}>Handle</div>;
    }
    const { rerender } = render(<Host withHandle />);
    const sheet = screen.getByRole('region', { name: 'Sheet' });

    fireEvent.pointerDown(screen.getByText('Handle'), { pointerId: 1, clientY: 100 });
    fireEvent.pointerMove(window, { pointerId: 1, clientY: 200 });
    rerender(<Host withHandle={false} />);
    expect(sheet.style.translate).toBe('');
    fireEvent.pointerUp(window, { pointerId: 1, clientY: 200 });
    expect(onSwipe).not.toHaveBeenCalled();
  });

  it('follows only the pointer that started the swipe', () => {
    restorePhone = matchPhone(true);
    const onSwipe = vi.fn();
    render(<Sheet direction="down" onSwipe={onSwipe} />);

    const handle = screen.getByText('Handle');
    fireEvent.pointerDown(handle, { pointerId: 1, clientY: 100 });
    fireEvent.pointerUp(handle, { pointerId: 2, clientY: 300 });
    expect(onSwipe).not.toHaveBeenCalled();
    fireEvent.pointerUp(handle, { pointerId: 1, clientY: 300 });
    expect(onSwipe).toHaveBeenCalledTimes(1);
  });
});
