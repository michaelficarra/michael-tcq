import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ActionButton } from '../components/ui/ActionButton.js';
import { useInteractionLock } from './useInteractionLock.js';

const LOCKED = 'Poll requests just changed. Try again in a moment.';

function Harness({ reason, onPress }: { reason?: string; onPress?: () => void }) {
  const { lockProps, hint } = useInteractionLock(reason);
  return (
    <>
      <div {...lockProps}>
        <button onClick={onPress}>Delete</button>
        <ActionButton look="neutral" unavailable="The queue is empty.">
          Copy
        </ActionButton>
        <input aria-label="Topic" />
      </div>
      {hint}
    </>
  );
}

function Locked({ children }: { children: ReactNode }) {
  const { lockProps, hint } = useInteractionLock(LOCKED);
  return (
    <>
      <div {...lockProps}>{children}</div>
      {hint}
    </>
  );
}

const hint = () => screen.queryByRole('status');

describe('useInteractionLock', () => {
  it('lets every press through while unlocked', () => {
    const onPress = vi.fn();
    render(<Harness onPress={onPress} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onPress).toHaveBeenCalledOnce();
    expect(hint()).not.toBeInTheDocument();
  });

  it('swallows a click while locked, and says why', () => {
    const onPress = vi.fn();
    render(<Harness reason={LOCKED} onPress={onPress} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }), { detail: 1 });
    expect(onPress).not.toHaveBeenCalled();
    expect(hint()).toHaveTextContent(LOCKED);
  });

  it.each(['Enter', ' '])('does the same for the key %j, which it cancels before it becomes a click', (key) => {
    render(<Harness reason={LOCKED} />);
    expect(fireEvent.keyDown(screen.getByRole('button', { name: 'Delete' }), { key })).toBe(false);
    expect(hint()).toHaveTextContent(LOCKED);
  });

  it('leaves a control with a reason of its own to give that, as it will outlast the lock', () => {
    render(<Harness reason={LOCKED} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(hint()).toHaveTextContent('The queue is empty.');
  });

  it('leaves a form to be submitted from one of its fields, but not by its button', () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    const { container } = render(
      <Locked>
        <form onSubmit={onSubmit}>
          <input aria-label="Reason" />
          <button>Save</button>
        </form>
      </Locked>,
    );
    const save = screen.getByRole('button', { name: 'Save' });
    screen.getByLabelText('Reason').focus();
    // Browsers submit a form on Enter by clicking its button.
    fireEvent.click(save, { detail: 0 });
    expect(onSubmit).toHaveBeenCalledOnce();

    fireEvent.click(save, { detail: 1 });
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(container).toHaveTextContent('Save');
    expect(hint()).toHaveTextContent(LOCKED);
  });

  it('leaves text fields alone', () => {
    render(<Harness reason={LOCKED} />);
    expect(fireEvent.keyDown(screen.getByLabelText('Topic'), { key: 'Enter' })).toBe(true);
    fireEvent.click(screen.getByLabelText('Topic'));
    expect(hint()).not.toBeInTheDocument();
  });
});
