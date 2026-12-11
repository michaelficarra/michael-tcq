import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { ToastProvider } from '../contexts/ToastContext.js';
import { answeringSocket, type Answer } from '../test/mockSocket.js';
import { useSubmission, type SubmissionOptions } from './useSubmission.js';

/** A form's hook, with everything it has sent and the server's answer to each. */
function renderSubmission(options: SubmissionOptions = {}) {
  const emit = vi.fn();
  const answers: Answer[] = [];
  const socket: TypedSocket = answeringSocket(emit, (answer) => answers.push(answer));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SocketContext value={socket}>
      <ToastProvider>{children}</ToastProvider>
    </SocketContext>
  );
  const hook = renderHook((props: SubmissionOptions) => useSubmission(props), { wrapper, initialProps: options });
  const onAccepted = vi.fn();
  const submit = () =>
    act(() => hook.result.current.submit('session:add', { name: 'Lunch', capacity: 60 }, onAccepted));
  const refuse = (index: number) => act(() => answers[index](null, { ok: false, error: 'No room' }));
  const accept = (index: number) => act(() => answers[index](null, { ok: true }));
  return { ...hook, emit, answers, onAccepted, submit, refuse, accept };
}

describe('useSubmission', () => {
  it('reports acceptance once the server answers, not before', () => {
    const { emit, onAccepted, submit, accept, result } = renderSubmission();
    submit();
    expect(emit).toHaveBeenCalledWith('session:add', { name: 'Lunch', capacity: 60 });
    expect(onAccepted).not.toHaveBeenCalled();
    expect(result.current.sending).toBe(true);

    accept(0);
    expect(onAccepted).toHaveBeenCalledTimes(1);
    expect(result.current.sending).toBe(false);
  });

  it('sends nothing more until the last submission is answered', () => {
    const { emit, submit, refuse } = renderSubmission();
    submit();
    submit();
    expect(emit).toHaveBeenCalledTimes(1);
    refuse(0);
    submit();
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('shows why a submission is refused as a toast', () => {
    const { onAccepted, submit, refuse, result } = renderSubmission();
    submit();
    refuse(0);
    expect(screen.getByRole('alert')).toHaveTextContent('No room');
    expect(result.current.error).toBeNull();
    expect(onAccepted).not.toHaveBeenCalled();
  });

  // The form may since have been opened again, for something else.
  it('ignores an acceptance that arrives once the form has closed', () => {
    const { onAccepted, submit, accept, rerender } = renderSubmission({ open: true });
    submit();
    rerender({ open: false });
    rerender({ open: true });
    accept(0);
    expect(onAccepted).not.toHaveBeenCalled();
  });

  it('can submit again after being closed and reopened while waiting', () => {
    const { emit, submit, accept, onAccepted, rerender } = renderSubmission({ open: true });
    submit();
    rerender({ open: false });
    rerender({ open: true });
    submit();
    expect(emit).toHaveBeenCalledTimes(2);
    // The answer to the abandoned submission isn't the answer to this one.
    accept(0);
    expect(onAccepted).not.toHaveBeenCalled();
    accept(1);
    expect(onAccepted).toHaveBeenCalledTimes(1);
  });

  it('still shows a refusal that arrives once the form has gone', () => {
    const answers: Answer[] = [];
    function Form() {
      const { submit } = useSubmission();
      return <button onClick={() => submit('session:add', { name: 'Lunch', capacity: 60 }, () => {})}>Create</button>;
    }
    const page = (form: ReactNode) => (
      <SocketContext value={answeringSocket(vi.fn(), (answer) => answers.push(answer))}>
        <ToastProvider>{form}</ToastProvider>
      </SocketContext>
    );
    const { rerender } = render(page(<Form />));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    rerender(page(null));
    act(() => answers[0](null, { ok: false, error: 'No room' }));
    expect(screen.getByRole('alert')).toHaveTextContent('No room');
  });

  describe('in a dialog', () => {
    it('returns why a submission is refused for the dialog to show', () => {
      const { submit, refuse, result } = renderSubmission({ open: true, inDialog: true });
      submit();
      refuse(0);
      expect(result.current.error).toBe('No room');
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      submit();
      expect(result.current.error).toBeNull();
    });

    it('forgets the error once the dialog closes', () => {
      const { submit, refuse, result, rerender } = renderSubmission({ open: true, inDialog: true });
      submit();
      refuse(0);
      rerender({ open: false, inDialog: true });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      rerender({ open: true, inDialog: true });
      expect(result.current.error).toBeNull();
    });

    it('falls back to a toast if the dialog closed first', () => {
      const { submit, refuse, rerender } = renderSubmission({ open: true, inDialog: true });
      submit();
      rerender({ open: false, inDialog: true });
      refuse(0);
      expect(screen.getByRole('alert')).toHaveTextContent('No room');
    });

    // As when another chair's change closes the dialog and refuses its
    // submission, and both reach the page in one go.
    it('falls back to a toast if the dialog closes as the refusal arrives', () => {
      const { submit, answers, rerender } = renderSubmission({ open: true, inDialog: true });
      submit();
      act(() => {
        answers[0](null, { ok: false, error: 'No room' });
        rerender({ open: false, inDialog: true });
      });
      expect(screen.getByRole('alert')).toHaveTextContent('No room');
    });
  });
});
