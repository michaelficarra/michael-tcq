import { afterEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { MeetingState, User } from '@tcq/shared';
import {
  DEFAULT_POLL_OPTIONS,
  MAX_POLL_OPTIONS,
  MAX_POLL_OPTION_LABEL_LENGTH,
  MAX_POLL_TOPIC_LENGTH,
} from '@tcq/shared';
import { PollSetup } from './PollSetup.js';
import { answeringSocket } from '../test/mockSocket.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';

import { makeMeeting as buildMeeting } from '../test/makeMeeting.js';
import { expectAvailable, expectExplained, expectUnavailable } from '../test/availability.js';

const chairUser: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: '',
  avatarUrl: 'https://github.com/alice.png?size=80',
};

const baseMeeting: MeetingState = buildMeeting(undefined, {
  id: 'test',
  users: { 'github:alice': chairUser },
  chairIds: ['github:alice'],
});

function renderSetup(
  socket: TypedSocket | null = null,
  onCancel = () => {},
  onSubmitted = () => {},
  mode: 'start' | 'request' | 'approve' = 'start',
  extra: Partial<React.ComponentProps<typeof PollSetup>> = {},
) {
  return render(
    <TestMeetingProvider meeting={baseMeeting} user={chairUser}>
      <SocketContext value={socket}>
        <PollSetup mode={mode} onCancel={onCancel} onSubmitted={onSubmitted} {...extra} />
      </SocketContext>
    </TestMeetingProvider>,
  );
}

const pendingRequest = {
  id: 'req-1',
  requesterId: 'github:bob' as const,
  topic: 'Ship it?',
  multiSelect: false,
  options: [
    { id: 'o1', emoji: '👍', label: 'Yes' },
    { id: 'o2', emoji: '👎', label: 'No' },
    { id: 'o3', emoji: '🤷', label: 'Abstain' },
  ],
  requestedAt: '2026-01-01T00:00:00.000Z',
};

const bobUser: User = {
  provider: 'github',
  accountId: 'bob',
  handle: 'bob',
  name: 'Bob',
  organisation: '',
  avatarUrl: 'https://github.com/bob.png?size=80',
};

describe('PollSetup', () => {
  it('renders the default options', () => {
    renderSetup();

    // Should show all default options
    const emojiInputs = screen.getAllByLabelText('Choose emoji');
    expect(emojiInputs.length).toBe(DEFAULT_POLL_OPTIONS.length);

    // First option should be the heart emoji (displayed as button text)
    expect(emojiInputs[0].textContent).toBe('❤️');
  });

  it('renders label inputs for each option', () => {
    renderSetup();

    const labelInputs = screen.getAllByLabelText('Option label');
    expect(labelInputs.length).toBe(DEFAULT_POLL_OPTIONS.length);
    expect((labelInputs[0] as HTMLInputElement).value).toBe('Strongly support');
  });

  it('allows adding a new option', () => {
    renderSetup();

    const initialCount = screen.getAllByLabelText('Choose emoji').length;
    fireEvent.click(screen.getByText('+ Add option'));
    expect(screen.getAllByLabelText('Choose emoji').length).toBe(initialCount + 1);
  });

  describe('emoji for a newly added option', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** The text shown on each option's emoji button, in order. */
    function shownEmoji(): string[] {
      return screen.getAllByLabelText('Choose emoji').map((button) => button.textContent ?? '');
    }

    it('gives the new option an emoji that is submitted with it', () => {
      const emit = vi.fn();
      renderSetup(answeringSocket(emit));

      fireEvent.click(screen.getByText('+ Add option'));
      fireEvent.change(screen.getAllByLabelText('Option label').at(-1)!, { target: { value: 'Custom' } });
      fireEvent.click(screen.getByRole('button', { name: 'Create poll' }));

      // An option with no emoji would be dropped from the payload, and its
      // button would show a placeholder rather than the submitted emoji.
      const submitted = emit.mock.calls[0][1].options;
      expect(submitted).toHaveLength(DEFAULT_POLL_OPTIONS.length + 1);
      expect(submitted.at(-1)).toEqual({ emoji: shownEmoji().at(-1), label: 'Custom' });
    });

    it('picks the emoji at random', () => {
      renderSetup();
      const random = vi.spyOn(Math, 'random');
      const removeLast = () => fireEvent.click(screen.getAllByLabelText('Remove option').at(-1)!);

      // Each pick starts from the same set of options, so only the random
      // number differs between them.
      random.mockReturnValue(0);
      fireEvent.click(screen.getByText('+ Add option'));
      const low = shownEmoji().at(-1);
      removeLast();
      random.mockReturnValue(0.999999);
      fireEvent.click(screen.getByText('+ Add option'));
      const high = shownEmoji().at(-1);

      expect(low).not.toBe(high);
    });

    it('does not repeat an emoji another option already uses', () => {
      renderSetup();

      // With the random number pinned, every pick lands on the same spot in
      // the pool, so the options can only differ if used emoji are skipped.
      vi.spyOn(Math, 'random').mockReturnValue(0);
      for (let i = 0; i < 3; i++) {
        fireEvent.click(screen.getByText('+ Add option'));
      }

      const emoji = shownEmoji();
      expect(emoji).toHaveLength(DEFAULT_POLL_OPTIONS.length + 3);
      expect(new Set(emoji).size).toBe(emoji.length);
    });
  });

  it('allows removing an option', () => {
    renderSetup();

    const initialCount = screen.getAllByLabelText('Choose emoji').length;
    const removeButtons = screen.getAllByLabelText('Remove option');
    fireEvent.click(removeButtons[0]);
    expect(screen.getAllByLabelText('Choose emoji').length).toBe(initialCount - 1);
  });

  it('disables remove buttons when there are only 2 options', () => {
    renderSetup();

    // Remove options one at a time until only 2 remain
    while (screen.getAllByLabelText('Choose emoji').length > 2) {
      // Find the first enabled remove button and click it
      const btn = screen.getAllByLabelText('Remove option').find((b) => b.getAttribute('aria-disabled') !== 'true');
      if (!btn) break;
      fireEvent.click(btn);
    }

    // Now all remove buttons should be disabled
    const remaining = screen.getAllByLabelText('Remove option');
    expect(remaining).toHaveLength(2);
    remaining.forEach((btn) => {
      expectUnavailable(btn, 'A poll needs at least 2 options.');
    });
  });

  it('emits poll:start with the configured options', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);
    const onStarted = vi.fn();

    renderSetup(mockSocket, () => {}, onStarted);

    // Click start with the default options
    fireEvent.click(screen.getByRole('button', { name: 'Create poll' }));

    expect(emit).toHaveBeenCalledWith('poll:start', {
      multiSelect: true,
      options: DEFAULT_POLL_OPTIONS.map((o) => ({
        emoji: o.emoji,
        label: o.label,
      })),
    });
    expect(onStarted).toHaveBeenCalled();
  });

  it('calls onCancel when Cancel is clicked, and has no ✕ (Close) besides', () => {
    const onCancel = vi.fn();
    renderSetup(null, onCancel);

    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('puts the primary action last, after Cancel and any secondary action', () => {
    renderSetup(
      null,
      () => {},
      () => {},
      'approve',
      {
        initial: pendingRequest,
        secondaryAction: { label: 'Dismiss request', onClick: () => {} },
      },
    );
    const buttons = screen.getAllByRole('button').map((b) => b.textContent);
    expect(buttons.slice(-3)).toEqual(['Dismiss request', 'Cancel', 'Approve and create poll']);
  });

  it('can’t start a poll with fewer than 2 labelled options, and says so', () => {
    const emit = vi.fn();
    renderSetup(answeringSocket(emit));

    // Remove until only 2 remain, then clear one label to leave 1 valid option.
    while (screen.getAllByLabelText('Choose emoji').length > 2) {
      const btn = screen.getAllByLabelText('Remove option').find((b) => b.getAttribute('aria-disabled') !== 'true');
      if (!btn) break;
      fireEvent.click(btn);
    }
    expectAvailable(screen.getByRole('button', { name: 'Create poll' }));

    fireEvent.change(screen.getAllByLabelText('Option label')[0], { target: { value: '' } });

    const start = screen.getByRole('button', { name: 'Create poll' });
    expectUnavailable(start, 'Give at least 2 options a label.');
    fireEvent.click(start);
    expectExplained('Give at least 2 options a label.');
    expect(emit).not.toHaveBeenCalled();
  });

  it('includes the poll topic in the emitted payload when provided', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);

    renderSetup(mockSocket);

    // Enter a topic
    fireEvent.change(screen.getByLabelText('Poll topic'), { target: { value: 'Should we advance?' } });

    fireEvent.click(screen.getByRole('button', { name: 'Create poll' }));

    expect(emit).toHaveBeenCalledWith(
      'poll:start',
      expect.objectContaining({
        topic: 'Should we advance?',
      }),
    );
  });

  it('sends multiSelect: false when checkbox is unchecked', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);

    renderSetup(mockSocket);

    // Uncheck the multi-select checkbox
    fireEvent.click(screen.getByLabelText(/allow selecting multiple/i));

    fireEvent.click(screen.getByRole('button', { name: 'Create poll' }));

    expect(emit).toHaveBeenCalledWith(
      'poll:start',
      expect.objectContaining({
        multiSelect: false,
      }),
    );
  });

  it('omits topic from payload when left empty', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);

    renderSetup(mockSocket);
    fireEvent.click(screen.getByRole('button', { name: 'Create poll' }));

    const payload = emit.mock.calls.find((c: unknown[]) => c[0] === 'poll:start')?.[1];
    expect(payload.topic).toBeUndefined();
  });

  describe('request mode', () => {
    it('relabels the heading and submit button', () => {
      renderSetup(
        null,
        () => {},
        () => {},
        'request',
      );

      expect(screen.getByRole('heading', { name: 'Request poll' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Request poll' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Create poll' })).not.toBeInTheDocument();
    });

    it('emits poll:request (not poll:start) with the same payload shape', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const onSubmitted = vi.fn();

      renderSetup(mockSocket, () => {}, onSubmitted, 'request');

      fireEvent.change(screen.getByLabelText('Poll topic'), { target: { value: 'Ship it?' } });
      fireEvent.click(screen.getByLabelText(/allow selecting multiple/i));
      fireEvent.click(screen.getByRole('button', { name: 'Request poll' }));

      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith('poll:request', {
        topic: 'Ship it?',
        multiSelect: false,
        options: DEFAULT_POLL_OPTIONS.map((o) => ({ emoji: o.emoji, label: o.label })),
      });
      expect(onSubmitted).toHaveBeenCalled();
    });
  });

  describe('approve mode (chair reviewing a request)', () => {
    it('pre-fills the form from the request and names the requester', () => {
      renderSetup(
        null,
        () => {},
        () => {},
        'approve',
        { initial: pendingRequest, requester: bobUser },
      );

      expect(screen.getByRole('heading', { name: 'Review poll request' })).toBeInTheDocument();
      expect(screen.getByText('Bob')).toBeInTheDocument();
      expect(screen.getByLabelText('Poll topic')).toHaveValue('Ship it?');
      expect(screen.getByLabelText(/allow selecting multiple/i)).not.toBeChecked();
      const labels = screen.getAllByLabelText('Option label') as HTMLInputElement[];
      expect(labels.map((l) => l.value)).toEqual(['Yes', 'No', 'Abstain']);
      expect(screen.getAllByLabelText('Choose emoji').map((b) => b.textContent)).toEqual(['👍', '👎', '🤷']);
      expectAvailable(screen.getByRole('button', { name: 'Approve and create poll' }));
    });

    it('emits poll:approveRequest with the request id and the (edited) configuration', () => {
      const emit = vi.fn();
      const onSubmitted = vi.fn();
      renderSetup(answeringSocket(emit), () => {}, onSubmitted, 'approve', {
        initial: pendingRequest,
        requester: bobUser,
      });

      // Chair tweaks the topic and drops the last option before approving.
      fireEvent.change(screen.getByLabelText('Poll topic'), { target: { value: 'Ship it today?' } });
      fireEvent.click(screen.getAllByLabelText('Remove option')[2]);
      fireEvent.click(screen.getByRole('button', { name: 'Approve and create poll' }));

      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith('poll:approveRequest', {
        id: 'req-1',
        topic: 'Ship it today?',
        multiSelect: false,
        options: [
          { emoji: '👍', label: 'Yes' },
          { emoji: '👎', label: 'No' },
        ],
      });
      expect(onSubmitted).toHaveBeenCalled();
    });

    it('disables approval with an explanation while another poll is running', () => {
      renderSetup(
        null,
        () => {},
        () => {},
        'approve',
        {
          initial: pendingRequest,
          submitDisabledReason: 'Close the running poll before approving another.',
        },
      );
      const submit = screen.getByRole('button', { name: 'Approve and create poll' });
      expectUnavailable(submit, 'Close the running poll before approving another.');
      expect(screen.getByText('Close the running poll before approving another.')).toBeInTheDocument();
    });

    it('renders the secondary action (Dismiss request)', () => {
      const onClick = vi.fn();
      renderSetup(
        null,
        () => {},
        () => {},
        'approve',
        {
          initial: pendingRequest,
          secondaryAction: { label: 'Dismiss request', onClick },
        },
      );
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss request' }));
      expect(onClick).toHaveBeenCalled();
    });
  });

  describe('notice (e.g. revised request)', () => {
    it('renders the notice text and action, and leaves the form contents alone', () => {
      const onAction = vi.fn();
      renderSetup(
        null,
        () => {},
        () => {},
        'approve',
        {
          initial: pendingRequest,
          notice: {
            text: 'The requester has revised this request.',
            actionLabel: 'Load revision',
            onAction,
          },
          approveRequestId: 'req-2',
        },
      );
      expect(screen.getByRole('status')).toHaveTextContent(/revised this request/);
      // Snapshot still shown, not the revision.
      expect(screen.getByLabelText('Poll topic')).toHaveValue('Ship it?');
      fireEvent.click(screen.getByRole('button', { name: 'Load revision' }));
      expect(onAction).toHaveBeenCalled();
    });

    it('approves the on-screen form against the live request id', () => {
      const emit = vi.fn();
      renderSetup(
        answeringSocket(emit),
        () => {},
        () => {},
        'approve',
        {
          initial: pendingRequest,
          approveRequestId: 'req-2',
          notice: { text: 'The requester has revised this request.', actionLabel: 'Load revision', onAction: () => {} },
        },
      );
      const approve = screen.getByRole('button', { name: 'Approve and create poll' });
      expectAvailable(approve);
      fireEvent.click(approve);
      expect(emit).toHaveBeenCalledWith(
        'poll:approveRequest',
        expect.objectContaining({ id: 'req-2', topic: 'Ship it?' }),
      );
    });
  });

  describe('submit guarding', () => {
    it('swallows the submit when beforeSubmit returns false', () => {
      const emit = vi.fn();
      const onSubmitted = vi.fn();
      renderSetup(answeringSocket(emit), () => {}, onSubmitted, 'approve', {
        initial: pendingRequest,
        beforeSubmit: () => false,
      });
      fireEvent.click(screen.getByRole('button', { name: 'Approve and create poll' }));
      expect(emit).not.toHaveBeenCalled();
      expect(onSubmitted).not.toHaveBeenCalled();
    });

    it('ignores a rapid second submit (double-click)', () => {
      const emit = vi.fn();
      renderSetup(answeringSocket(emit));
      fireEvent.click(screen.getByRole('button', { name: 'Create poll' }));
      fireEvent.click(screen.getByRole('button', { name: 'Create poll' }));
      expect(emit).toHaveBeenCalledTimes(1);
    });

    it('disables the secondary action when asked', () => {
      const onClick = vi.fn();
      renderSetup(
        null,
        () => {},
        () => {},
        'approve',
        {
          initial: pendingRequest,
          secondaryAction: { label: 'Dismiss request', onClick, unavailable: 'Not now' },
        },
      );
      const btn = screen.getByRole('button', { name: 'Dismiss request' });
      expectUnavailable(btn);
      fireEvent.click(btn);
      expect(onClick).not.toHaveBeenCalled();
    });
  });

  describe('request mode with an existing request (requester editing)', () => {
    it('pre-fills, relabels to Update request, and re-emits poll:request', () => {
      const emit = vi.fn();
      renderSetup(
        answeringSocket(emit),
        () => {},
        () => {},
        'request',
        { initial: pendingRequest },
      );

      expect(screen.getByRole('heading', { name: 'Edit poll request' })).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Poll topic'), { target: { value: 'Revised' } });
      fireEvent.click(screen.getByRole('button', { name: 'Update request' }));

      expect(emit).toHaveBeenCalledWith(
        'poll:request',
        expect.objectContaining({ topic: 'Revised', multiSelect: false }),
      );
    });
  });
});

describe('PollSetup limits', () => {
  it('caps the topic and option labels', () => {
    renderSetup();
    expect(screen.getByLabelText('Poll topic')).toHaveAttribute('maxLength', String(MAX_POLL_TOPIC_LENGTH));
    for (const label of screen.getAllByLabelText('Option label')) {
      expect(label).toHaveAttribute('maxLength', String(MAX_POLL_OPTION_LABEL_LENGTH));
    }
  });

  it(`stops adding options at ${MAX_POLL_OPTIONS}`, () => {
    renderSetup();
    const add = screen.getByText('+ Add option');
    for (let i = DEFAULT_POLL_OPTIONS.length; i < MAX_POLL_OPTIONS; i++) fireEvent.click(add);

    expect(screen.getAllByLabelText('Option label')).toHaveLength(MAX_POLL_OPTIONS);
    expectUnavailable(add, `A poll can have at most ${MAX_POLL_OPTIONS} options.`);
  });
});
