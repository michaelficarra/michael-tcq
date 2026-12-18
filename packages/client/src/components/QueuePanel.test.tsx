import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';

import type {
  AgendaItem,
  CurrentContext,
  CurrentSpeaker,
  CurrentTopic,
  MeetingQueueState,
  MeetingState,
  QueueEntry,
  QueueEntryType,
  User,
  UserKey,
  PollRequest,
} from '@tcq/shared';
import {
  MS_PER_MINUTE,
  MAX_SUPPORTERS,
  MAX_CONCLUSION_LENGTH,
  MAX_QUEUE_ENTRIES,
  MAX_QUEUE_TOPIC_LENGTH,
  MAX_SENT_MESSAGE_BYTES,
} from '@tcq/shared';
import { MeetingBody } from './MeetingBody.js';
import { TOUCH_ONLY_MEDIA_QUERY } from '../hooks/useDragHandles.js';
import { useNextSpeaker } from '../hooks/useNextSpeaker.js';
import { formatClockTime, formatLocalDateTime } from '../lib/timeFormat.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { makeMeeting as buildMeeting, pausedAfter, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { matchMediaQuery } from '../test/matchMediaQuery.js';
import { matchPhone } from '../test/matchPhone.js';
import { answeringSocket, type Answer } from '../test/mockSocket.js';
import { expectAvailable, expectUnavailable } from '../test/availability.js';

const chairUser: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};

const otherUser: User = {
  provider: 'github',
  accountId: 'bob',
  handle: 'bob',
  name: 'Bob',
  organisation: 'Corp',
  avatarUrl: 'https://github.com/bob.png?size=80',
};

const TEST_TIME = '2026-01-01T00:00:00.000Z';

/** Build a queue subobject from entries + ordering. */
const queueOf = (entries: Record<string, QueueEntry>, orderedIds: string[], closed = false): MeetingQueueState => ({
  entries,
  orderedIds,
  closed,
});

/** Snapshot a queue-sourced CurrentSpeaker from a QueueEntry. */
const speakerOf = (entry: QueueEntry): CurrentSpeaker => ({
  id: entry.id,
  type: entry.type,
  topic: entry.topic,
  userId: entry.userId,
  source: 'queue',
  startTime: TEST_TIME,
});

/** Snapshot a CurrentTopic from the QueueEntry that introduced it. */
const topicOf = (entry: QueueEntry): CurrentTopic => ({
  speakerId: entry.id,
  userId: entry.userId,
  topic: entry.topic,
  startTime: TEST_TIME,
});

const currentOf = (overrides: Partial<CurrentContext> = {}): CurrentContext => ({ topicSpeakers: [], ...overrides });

/** A meeting that hasn't started, unless it has something queued, as only one under way can. */
function makeMeeting(overrides: Partial<MeetingState> = {}): MeetingState {
  const hasQueue = overrides.queue !== undefined && overrides.queue.orderedIds.length > 0;
  return buildMeeting({ ...(hasQueue ? { current: RUNNING_CURRENT } : {}), ...overrides });
}

/** An agenda with an item to start on, which a meeting needs before it can start. */
const STARTABLE_AGENDA: MeetingState['agenda'] = [{ kind: 'item', id: 'item-1', name: 'Opening', presenterIds: [] }];

/**
 * The Queue tab as the meeting page lays it out: the panel, the footer below
 * it with the entry buttons and the chair dock, and the dialogs the two share
 * (see MeetingBody).
 */
function QueueTab({
  onAddEntry = () => {},
  presenting = false,
}: {
  onAddEntry?: (type: QueueEntryType) => void;
  presenting?: boolean;
}) {
  return (
    <MeetingBody
      activeTab="queue"
      onTabChange={() => {}}
      presenting={presenting}
      nextSpeaker={useNextSpeaker()}
      onAddEntry={onAddEntry}
      onRaisePointOfOrder={() => {}}
      onSavedTopic={() => {}}
    />
  );
}

/** The Queue tab with meeting context and optional socket, for `render` or `rerender`. */
function queueTree(
  meeting: MeetingState,
  user: User | null = null,
  socket: TypedSocket | null = null,
  addedHere?: readonly string[],
) {
  return (
    <TestMeetingProvider meeting={meeting} user={user} addedHere={addedHere}>
      <PreferencesProvider>
        <SocketContext value={socket}>
          <QueueTab />
        </SocketContext>
      </PreferencesProvider>
    </TestMeetingProvider>
  );
}

/** Render the Queue tab with meeting context and optional socket. */
function renderQueue(meeting: MeetingState, user: User | null = null, socket: TypedSocket | null = null) {
  return render(queueTree(meeting, user, socket));
}

/** Open the ⋯ menu of the queue entry with the given plain topic, returning the menu. */
function openEntryMenu(topic: string): HTMLElement {
  fireEvent.click(screen.getByRole('button', { name: `Actions for: ${topic}` }));
  return screen.getByRole('menu', { name: `Actions for: ${topic}` });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('QueuePanel', () => {
  // -- Agenda item section --

  it('says the meeting hasn’t started when no current agenda item and the meeting has never been started', () => {
    renderQueue(makeMeeting({ agenda: STARTABLE_AGENDA }));
    expect(screen.getByRole('heading', { name: 'This meeting hasn’t started' })).toBeInTheDocument();
  });

  it('says the meeting has concluded in the past-final state (no current item, but startedAt is set)', () => {
    // `startedAt` distinguishes past-final from pre-start so the UI
    // doesn't say the meeting hasn't started when the chair has already
    // advanced past the final item.
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: '1', name: 'Done', presenterIds: ['github:alice'], conclusion: 'wrap-up' }],
      current: currentOf({ startedAt: '2026-04-01T10:00:00.000Z' }),
    });
    renderQueue(meeting, chairUser);

    expect(screen.getByRole('heading', { name: 'This meeting has concluded' })).toBeInTheDocument();
    expect(screen.queryByText('This meeting hasn’t started')).not.toBeInTheDocument();
    // The Start meeting button is a pre-start affordance and must not
    // be available once the meeting has already happened.
    expect(screen.queryByRole('button', { name: 'Start meeting' })).not.toBeInTheDocument();
  });

  it('shows the current agenda item when set', () => {
    const meeting = makeMeeting({
      users: {
        'github:alice': {
          provider: 'github',
          accountId: 'alice',
          handle: 'alice',
          name: 'Alice',
          organisation: 'ACME',
          avatarUrl: 'https://github.com/alice.png?size=80',
        },
      },
      agenda: [
        {
          kind: 'item',
          id: 'item-1',
          name: 'Discussion of proposal',
          presenterIds: ['github:alice'],
          durationMs: 20 * MS_PER_MINUTE,
        },
      ],
      current: currentOf({ agendaItemId: 'item-1', agendaItemStartTime: TEST_TIME }),
    });
    renderQueue(meeting);

    expect(screen.getByText('Discussion of proposal')).toBeInTheDocument();
    expect(screen.getByText(/Alice/)).toBeInTheDocument();
    expect(screen.getByText('of 20m')).toBeInTheDocument();
  });

  it('shows all presenters for a multi-presenter current agenda item', () => {
    const alice = {
      provider: 'github',
      accountId: 'alice',
      handle: 'alice',
      name: 'Alice',
      organisation: 'A Corp',
      avatarUrl: 'https://github.com/alice.png?size=80',
    };
    const bob = {
      provider: 'github',
      accountId: 'bob',
      handle: 'bob',
      name: 'Bob',
      organisation: 'B Corp',
      avatarUrl: 'https://github.com/bob.png?size=80',
    };
    const meeting = makeMeeting({
      users: { 'github:alice': alice, 'github:bob': bob },
      agenda: [
        {
          kind: 'item',
          id: 'item-1',
          name: 'Joint session',
          presenterIds: ['github:alice', 'github:bob'],
        },
      ],
      current: currentOf({ agendaItemId: 'item-1' }),
    });
    renderQueue(meeting);

    expect(screen.getByText(/Alice/)).toBeInTheDocument();
    expect(screen.getByText(/Bob/)).toBeInTheDocument();
  });

  // -- Start meeting button --

  it('shows "Start meeting" button for chairs when meeting has not started', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: '1', name: 'Item', presenterIds: ['github:alice'] }],
    });
    renderQueue(meeting, chairUser);

    expect(screen.getByRole('button', { name: 'Start meeting' })).toBeInTheDocument();
  });

  it('hides "Start meeting" button for non-chairs', () => {
    const meeting = makeMeeting({
      users: { 'github:bob': otherUser, 'github:alice': chairUser },
      chairIds: ['github:bob'],
      agenda: [{ kind: 'item', id: '1', name: 'Item', presenterIds: ['github:alice'] }],
    });
    renderQueue(meeting, chairUser);

    expect(screen.queryByRole('button', { name: 'Start meeting' })).not.toBeInTheDocument();
  });

  it('hides "Start meeting" button when agenda is empty', () => {
    const meeting = makeMeeting({ users: { 'github:alice': chairUser }, chairIds: ['github:alice'] });
    renderQueue(meeting, chairUser);

    expect(screen.queryByRole('button', { name: 'Start meeting' })).not.toBeInTheDocument();
  });

  describe('the dialog that Start meeting opens', () => {
    const items: Record<string, AgendaItem> = {
      '1': { kind: 'item', id: '1', name: 'Opening', presenterIds: ['github:alice', 'github:bob'] },
      '2': { kind: 'item', id: '2', name: 'Reports', presenterIds: [] },
    };
    /** A chair's view of a meeting whose agenda has a session, then the items in `order`. It hasn't started by default. */
    const meetingWith = (order: string[], current = currentOf()) =>
      makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherUser },
        chairIds: ['github:alice'],
        agenda: [{ kind: 'session', id: 's1', name: 'Morning', capacity: 60 }, ...order.map((id) => items[id])],
        current,
      });
    const openStartDialog = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Start meeting' }));
      return screen.getByRole('dialog', { name: 'Start meeting' });
    };
    /** What the dialog says will start. Found in a closing dialog too, which leaves the accessibility tree first. */
    const starting = (dialog: HTMLElement) => within(dialog).getByRole('group', { name: 'Starting', hidden: true });
    const confirm = (dialog: HTMLElement) =>
      fireEvent.click(within(dialog).getByRole('button', { name: 'Start meeting' }));

    it('names the first item and its presenters, and says what starting does, before anything is sent', () => {
      const emit = vi.fn();
      renderQueue(meetingWith(['1', '2']), chairUser, answeringSocket(emit));

      const dialog = openStartDialog();
      expect(starting(dialog)).toHaveTextContent(/^Opening/);
      expect(starting(dialog)).toHaveTextContent('Alice, Bob');
      expect(dialog).toHaveAccessibleDescription(/Opening.*This starts the meeting for everyone/);
      // So that pressing Enter or Space twice doesn't start the meeting.
      expect(within(dialog).getByRole('heading', { name: 'Start meeting' })).toHaveFocus();
      expect(emit).not.toHaveBeenCalled();
    });

    it('starts the meeting once confirmed, if no other chair has', () => {
      const emit = vi.fn();
      renderQueue(meetingWith(['1']), chairUser, answeringSocket(emit));

      const dialog = openStartDialog();
      confirm(dialog);
      expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:nextAgendaItem', { currentAgendaItemId: null });
      expect(dialog).not.toHaveAttribute('open');
    });

    it('leaves the meeting as it was when cancelled, to start later', () => {
      const emit = vi.fn();
      renderQueue(meetingWith(['1']), chairUser, answeringSocket(emit));

      const dialog = openStartDialog();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(dialog).not.toHaveAttribute('open');
      expect(emit).not.toHaveBeenCalled();

      confirm(openStartDialog());
      expect(emit).toHaveBeenCalledOnce();
    });

    it('stays open with the reason when the server refuses', () => {
      const refuse = (answer: Answer) => answer(null, { ok: false, error: 'Only chairs can do that' });
      renderQueue(meetingWith(['1']), chairUser, answeringSocket(vi.fn(), refuse));

      const dialog = openStartDialog();
      confirm(dialog);
      expect(dialog).toHaveAttribute('open');
      expect(within(dialog).getByRole('alert')).toHaveTextContent('Only chairs can do that');
    });

    it('follows a change to which item is first, and closes once there are none', () => {
      const { rerender } = renderQueue(meetingWith(['1', '2']), chairUser);
      const dialog = openStartDialog();

      rerender(queueTree(meetingWith(['2', '1']), chairUser));
      expect(starting(dialog)).toHaveTextContent(/^Reports/);

      rerender(queueTree(meetingWith([]), chairUser));
      expect(dialog).not.toHaveAttribute('open');
      // An item added later doesn't bring it back.
      rerender(queueTree(meetingWith(['1']), chairUser));
      expect(dialog).not.toHaveAttribute('open');
    });

    it('closes when another chair starts the meeting, still naming the item that started', () => {
      const { rerender } = renderQueue(meetingWith(['1', '2']), chairUser);
      const dialog = openStartDialog();

      rerender(queueTree(meetingWith(['1', '2'], currentOf({ agendaItemId: '1', startedAt: TEST_TIME })), chairUser));
      expect(dialog).not.toHaveAttribute('open');
      expect(starting(dialog)).toHaveTextContent(/^Opening/);
    });
  });

  // -- Next agenda item button --

  it('shows "Next agenda item" button when there are more items', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser);

    expect(screen.getByRole('button', { name: 'Next agenda item' })).toBeInTheDocument();
  });

  it('shows "Conclude meeting" button on the last agenda item', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: '1', name: 'Only', presenterIds: ['github:alice'] }],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser);

    // The button is still present (chairs can advance past the final
    // item to record its conclusion) but labelled "Conclude meeting"
    // since there is no next item to step to.
    expect(screen.queryByRole('button', { name: 'Next agenda item' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Conclude meeting' })).toBeInTheDocument();
  });

  // -- Pausing at the end of a session --

  /** A chair's view of a meeting with 2 sessions of 1 item each. */
  const twoSessions = (current: CurrentContext, afternoon = ['2']) =>
    makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'session', id: 'morning', name: 'Morning', capacity: 60 },
        { kind: 'item', id: '1', name: 'First', presenterIds: [] },
        { kind: 'session', id: 'afternoon', name: 'Afternoon', capacity: 60 },
        ...afternoon.map((id) => ({ kind: 'item' as const, id, name: 'Second', presenterIds: [] })),
      ],
      current,
    });

  it('titles the dialog and its buttons "Conclude session" on the last item of a session, saying that the meeting will pause', () => {
    const emit = vi.fn();
    const running = twoSessions(currentOf({ agendaItemId: '1' }));
    const { rerender } = renderQueue(running, chairUser, answeringSocket(emit));
    expect(screen.queryByRole('button', { name: 'Next agenda item' })).not.toBeInTheDocument();

    const dialog = openAdvanceDialog('Conclude session');
    expect(within(dialog).getByRole('heading', { name: 'Conclude session' })).toBeInTheDocument();
    const terms = () =>
      within(dialog)
        .getAllByRole('term', { hidden: true })
        .map((t) => t.textContent);
    expect(terms()).toEqual(['Ending', 'Next']);
    // The list offers it too, which doesn't count.
    const next = within(dialog).getByRole('group', { name: 'Next' });
    expect(within(next).getByText('End of session', { ignore: 'select *' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Conclude session' })).toHaveAccessibleDescription(
      'This pauses the meeting until you resume it.',
    );

    fireEvent.change(within(dialog).getByLabelText(/conclusion/i), { target: { value: 'agreed' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Conclude session' }));
    expect(emit).toHaveBeenCalledWith('meeting:nextAgendaItem', { currentAgendaItemId: '1', conclusion: 'agreed' });

    // It still says what it did while it animates closed.
    rerender(queueTree(twoSessions(pausedAfter('1')), chairUser, answeringSocket(emit)));
    expect(dialog).not.toHaveAttribute('open');
    expect(terms()).toEqual(['Ending', 'Next']);
    expect(dialog).toHaveTextContent('This pauses the meeting until you resume it.');
  });

  it('says so as soon as another chair’s change to the agenda makes it the last item, and no longer', () => {
    const last = twoSessions(currentOf({ agendaItemId: '1' }));
    const [morning, first, ...rest] = last.agenda;
    const another: AgendaItem = { kind: 'item', id: 'another', name: 'Another', presenterIds: [] };
    const { rerender } = renderQueue(last, chairUser);
    const dialog = openAdvanceDialog('Conclude session');

    rerender(queueTree({ ...last, agenda: [morning, first, another, ...rest] }, chairUser));
    expect(within(dialog).getByRole('button', { name: 'Advance' })).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('This pauses the meeting');

    rerender(queueTree(last, chairUser));
    expect(within(dialog).getByRole('button', { name: 'Conclude session' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent('This pauses the meeting until you resume it.');
  });

  it('resumes a paused meeting without a dialog', () => {
    const emit = vi.fn();
    renderQueue(twoSessions(pausedAfter('1')), chairUser, answeringSocket(emit));
    fireEvent.click(screen.getByRole('button', { name: 'Resume meeting' }));
    expect(emit).toHaveBeenCalledWith('meeting:nextAgendaItem', { currentAgendaItemId: null });
  });

  it('holds Resume meeting for a moment as the meeting pauses, in case of a press meant for Next speaker', () => {
    vi.useFakeTimers();
    try {
      const emit = vi.fn();
      const socket = answeringSocket(emit);
      const { rerender } = renderQueue(twoSessions(currentOf({ agendaItemId: '1' })), chairUser, socket);
      rerender(queueTree(twoSessions(pausedAfter('1')), chairUser, socket));

      const resume = screen.getByRole('button', { name: 'Resume meeting' });
      expectUnavailable(resume, 'The meeting has just paused. Try again in a moment.');
      fireEvent.click(resume);
      expect(emit).not.toHaveBeenCalled();

      act(() => vi.advanceTimersByTime(2000));
      expectAvailable(resume);
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers to conclude a paused meeting that has nothing left to resume with', () => {
    const emit = vi.fn();
    renderQueue(twoSessions(pausedAfter('1'), []), chairUser, answeringSocket(emit));
    expect(screen.queryByRole('button', { name: 'Resume meeting' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Conclude meeting' }));
    expect(emit).toHaveBeenCalledWith('meeting:nextAgendaItem', { currentAgendaItemId: null });
  });

  it('hides "Next agenda item" button for non-chairs', () => {
    const meeting = makeMeeting({
      users: { 'github:bob': otherUser, 'github:alice': chairUser },
      chairIds: ['github:bob'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser);

    expect(screen.queryByRole('button', { name: 'Next agenda item' })).not.toBeInTheDocument();
  });

  // -- Advance confirmation dialog (with conclusion textarea) --

  it('opens the advance dialog with an empty queue (always-show)', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser, mockSocket);

    fireEvent.click(screen.getByRole('button', { name: 'Next agenda item' }));

    // Dialog appears even though the queue is empty.
    expect(screen.getByRole('dialog', { name: /confirm agenda advancement/i })).toBeInTheDocument();
    expect(screen.getByLabelText(/conclusion/i)).toBeInTheDocument();
    expect(emit).not.toHaveBeenCalled();
  });

  it('hides the queue-clearing warning when the queue is empty', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser);

    fireEvent.click(screen.getByRole('button', { name: 'Next agenda item' }));
    expect(screen.queryByText(/This clears/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy queue' })).not.toBeInTheDocument();
  });

  it('shows the queue-clearing warning when the queue is non-empty', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'pending', userId: 'github:alice' } }, ['q1']),
    });
    renderQueue(meeting, chairUser);

    fireEvent.click(screen.getByRole('button', { name: 'Next agenda item' }));
    expect(screen.getByText('This clears 1 entry from the queue.')).toBeInTheDocument();
  });

  it('auto-focuses the conclusion textarea when the dialog opens', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser);

    fireEvent.click(screen.getByRole('button', { name: 'Next agenda item' }));
    expect(screen.getByLabelText(/conclusion/i)).toHaveFocus();
  });

  it('seeds the conclusion textarea from the current item’s saved conclusion (revisit case)', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'], conclusion: 'previously decided' },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser);

    fireEvent.click(screen.getByRole('button', { name: 'Next agenda item' }));
    const textarea = screen.getByLabelText(/conclusion/i) as HTMLTextAreaElement;
    expect(textarea.value).toBe('previously decided');
  });

  it('emits meeting:nextAgendaItem with the conclusion when Advance is clicked', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser, mockSocket);

    fireEvent.click(screen.getByRole('button', { name: 'Next agenda item' }));
    const textarea = screen.getByLabelText(/conclusion/i);
    fireEvent.change(textarea, { target: { value: 'agreed to revisit next week' } });
    fireEvent.click(screen.getByRole('button', { name: 'Advance' }));

    expect(emit).toHaveBeenCalledWith('meeting:nextAgendaItem', {
      currentAgendaItemId: '1',
      conclusion: 'agreed to revisit next week',
    });
  });

  it('advances on Ctrl+Enter in the conclusion textarea', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser, mockSocket);

    fireEvent.click(screen.getByRole('button', { name: 'Next agenda item' }));
    const textarea = screen.getByLabelText(/conclusion/i);
    fireEvent.change(textarea, { target: { value: 'decided via keyboard' } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });

    expect(emit).toHaveBeenCalledWith('meeting:nextAgendaItem', {
      currentAgendaItemId: '1',
      conclusion: 'decided via keyboard',
    });
  });

  it('advances on Cmd+Enter in the conclusion textarea', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser, mockSocket);

    fireEvent.click(screen.getByRole('button', { name: 'Next agenda item' }));
    const textarea = screen.getByLabelText(/conclusion/i);
    fireEvent.change(textarea, { target: { value: 'decided via meta key' } });
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });

    expect(emit).toHaveBeenCalledWith('meeting:nextAgendaItem', {
      currentAgendaItemId: '1',
      conclusion: 'decided via meta key',
    });
  });

  it('does not advance on bare Enter in the conclusion textarea', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser, mockSocket);

    fireEvent.click(screen.getByRole('button', { name: 'Next agenda item' }));
    const textarea = screen.getByLabelText(/conclusion/i);
    fireEvent.keyDown(textarea, { key: 'Enter' });

    expect(emit).not.toHaveBeenCalled();
  });

  it('does not emit when Cancel is clicked', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser, mockSocket);

    fireEvent.click(screen.getByRole('button', { name: 'Next agenda item' }));
    fireEvent.change(screen.getByLabelText(/conclusion/i), { target: { value: 'do not save me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(emit).not.toHaveBeenCalled();
  });

  /** Open the agenda step's dialog from the dock button named `label`, returning the dialog. */
  function openAdvanceDialog(label = 'Next agenda item'): HTMLElement {
    fireEvent.click(screen.getByRole('button', { name: label }));
    return screen.getByRole('dialog', { name: /confirm agenda advancement/i });
  }

  it('names the item ending and the item starting, each with its presenters', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        // Advancing skips session headers, so the item after it starts.
        { kind: 'session', id: 's1', name: 'Afternoon', capacity: 60 },
        { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice', 'github:bob'] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser);

    const dialog = openAdvanceDialog();
    expect(within(dialog).getByRole('heading', { name: 'Next agenda item' })).toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole('term')
        .map((t) => t.textContent),
    ).toEqual(['Ending', 'Starting']);
    const [ending, starting] = within(dialog).getAllByRole('definition');
    expect(within(ending).getByText('First')).toBeInTheDocument();
    expect(within(ending).getByText('Alice')).toBeInTheDocument();
    expect(within(starting).getByText('Second')).toBeInTheDocument();
    expect(within(starting).getByText('Alice, Bob')).toBeInTheDocument();
  });

  it('names an item without presenters by its name alone', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: '2', name: 'Second', presenterIds: [] },
      ],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser);

    const [, starting] = within(openAdvanceDialog()).getAllByRole('definition');
    expect(starting).toHaveTextContent(/^Second$/);
  });

  it('titles the dialog and its button "Conclude meeting" on the last item, naming only the item ending', () => {
    const emit = vi.fn();
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: '1', name: 'Only', presenterIds: ['github:alice'] }],
      current: currentOf({ agendaItemId: '1' }),
    });
    renderQueue(meeting, chairUser, answeringSocket(emit));

    const dialog = openAdvanceDialog('Conclude meeting');
    expect(within(dialog).getByRole('heading', { name: 'Conclude meeting' })).toBeInTheDocument();
    expect(
      within(dialog)
        .getAllByRole('term')
        .map((t) => t.textContent),
    ).toEqual(['Ending']);
    expect(within(dialog).queryByRole('button', { name: 'Advance' })).not.toBeInTheDocument();

    fireEvent.change(within(dialog).getByLabelText(/conclusion/i), { target: { value: 'all done' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Conclude meeting' }));
    expect(emit).toHaveBeenCalledWith('meeting:nextAgendaItem', { currentAgendaItemId: '1', conclusion: 'all done' });
  });

  describe('as the agenda changes under it', () => {
    const names: Record<string, string> = { '1': 'First', '2': 'Second', '3': 'Third' };
    /** A fresh meeting state with the items in `order` and `agendaItemId` current, as a delta would bring. */
    const meetingOn = (agendaItemId: string, order = ['1', '2', '3']) =>
      makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: order.map((id) => ({ kind: 'item' as const, id, name: names[id], presenterIds: [] })),
        current: currentOf({ agendaItemId }),
      });
    /**
     * What the dialog says under `term`, as the item ending or the one starting. Found in a closing dialog too, which
     * leaves the accessibility tree first.
     */
    const row = (dialog: HTMLElement, term: 'Ending' | 'Starting') =>
      within(within(dialog).getByRole('group', { name: term, hidden: true }));
    /** Expect the dialog to name `ending` and `starting`. The list offers each item too, which doesn't count. */
    const expectNamed = (dialog: HTMLElement, ending: string, starting: string) => {
      expect(row(dialog, 'Ending').getByText(ending, { ignore: 'select *' })).toBeInTheDocument();
      expect(row(dialog, 'Starting').getByText(starting, { ignore: 'select *' })).toBeInTheDocument();
    };

    it('follows a change to the item that would start', () => {
      const { rerender } = renderQueue(meetingOn('1'), chairUser);
      const dialog = openAdvanceDialog();
      expectNamed(dialog, 'First', 'Second');

      rerender(queueTree(meetingOn('1', ['1', '3', '2']), chairUser));
      expect(dialog).toHaveAttribute('open');
      expectNamed(dialog, 'First', 'Third');
      expect(row(dialog, 'Starting').queryByText('Second', { ignore: 'select *' })).not.toBeInTheDocument();
    });

    it('closes when another chair advances past the item it names', () => {
      const { rerender } = renderQueue(meetingOn('1'), chairUser);
      const dialog = openAdvanceDialog();

      rerender(queueTree(meetingOn('2'), chairUser));
      expect(dialog).not.toHaveAttribute('open');
      // Reopening names the item now current.
      expectNamed(openAdvanceDialog(), 'Second', 'Third');
    });

    it('still names the items it advanced between while it animates closed', () => {
      const { rerender } = renderQueue(meetingOn('1'), chairUser, answeringSocket(vi.fn()));
      const dialog = openAdvanceDialog();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Advance' }));

      // The server's advance can arrive before the exit animation ends.
      rerender(queueTree(meetingOn('2'), chairUser, answeringSocket(vi.fn())));
      expect(dialog).not.toHaveAttribute('open');
      expectNamed(dialog, 'First', 'Second');
    });
  });

  describe('closed with a conclusion typed in it', () => {
    const FIRST_START = '2026-01-01T10:00:00.000Z';
    const TYPED_AT = '2026-01-01T10:12:00.000Z';
    /** A meeting on `agendaItemId` since `startTime`, whose first item has the conclusion `saved`, if any. */
    const meetingOn = (agendaItemId: string, startTime: string, saved?: string) =>
      makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [
          { kind: 'item', id: '1', name: 'First', presenterIds: [], conclusion: saved },
          { kind: 'item', id: '2', name: 'Second', presenterIds: [] },
          { kind: 'item', id: '3', name: 'Third', presenterIds: [] },
        ],
        current: currentOf({ agendaItemId, agendaItemStartTime: startTime }),
      });
    const field = (dialog: HTMLElement) => within(dialog).getByRole<HTMLTextAreaElement>('textbox');
    const type = (dialog: HTMLElement, value: string) => fireEvent.change(field(dialog), { target: { value } });
    const cancel = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    const laterNote = 'You can add or change this later, in the Log.';
    const keptNote = `Draft kept from ${formatClockTime(TYPED_AT)}`;

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(TYPED_AT);
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each([
      ['Cancel', cancel],
      // As the browser closes it for Esc, the back gesture, or a click outside.
      ['the browser', (dialog: HTMLElement) => act(() => (dialog as HTMLDialogElement).close())],
    ])('keeps it when closed by %s, and says since when', (_route, close) => {
      renderQueue(meetingOn('1', FIRST_START), chairUser);
      const dialog = openAdvanceDialog();
      type(dialog, 'Stage 3, with');
      close(dialog);
      expect(dialog).not.toHaveAttribute('open');

      // Its contents unmount once it has animated closed.
      act(() => vi.advanceTimersByTime(5 * MS_PER_MINUTE));
      expect(within(dialog).queryByRole('textbox', { hidden: true })).not.toBeInTheDocument();

      openAdvanceDialog();
      expect(field(dialog)).toHaveValue('Stage 3, with');
      expect(field(dialog)).toHaveAccessibleDescription(`${keptNote} ${laterNote}`);
      expect(within(dialog).getByText(formatClockTime(TYPED_AT))).toHaveAttribute('datetime', TYPED_AT);
    });

    it('puts the caret at the end of it, to carry on from there', () => {
      renderQueue(meetingOn('1', FIRST_START), chairUser);
      const dialog = openAdvanceDialog();
      type(dialog, 'Stage 3, with');
      cancel(dialog);
      act(() => vi.advanceTimersByTime(1000));

      openAdvanceDialog();
      expect(field(dialog)).toHaveFocus();
      expect(field(dialog).selectionStart).toBe('Stage 3, with'.length);
      expect(field(dialog).selectionEnd).toBe('Stage 3, with'.length);
    });

    it('records it when the chair advances', () => {
      const emit = vi.fn();
      renderQueue(meetingOn('1', FIRST_START), chairUser, answeringSocket(emit));
      const dialog = openAdvanceDialog();
      type(dialog, 'Stage 3');
      cancel(dialog);
      expect(emit).not.toHaveBeenCalled();

      openAdvanceDialog();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Advance' }));
      expect(emit).toHaveBeenCalledWith('meeting:nextAgendaItem', { currentAgendaItemId: '1', conclusion: 'Stage 3' });
    });

    it('keeps an emptied field in place of the saved conclusion', () => {
      renderQueue(meetingOn('1', FIRST_START, 'Stage 2'), chairUser);
      const dialog = openAdvanceDialog();
      type(dialog, '');
      cancel(dialog);

      openAdvanceDialog();
      expect(field(dialog)).toHaveValue('');
      expect(field(dialog)).toHaveAccessibleDescription(`${keptNote} ${laterNote}`);
    });

    it.each([
      ['nothing was typed', undefined, []],
      ['the conclusion is as it was saved', 'Stage 2', []],
      ['what was typed was taken out again', 'Stage 2', ['Stage 2.7', 'Stage 2']],
    ])('mentions no draft when %s', (_case, saved, typed) => {
      renderQueue(meetingOn('1', FIRST_START, saved), chairUser);
      const dialog = openAdvanceDialog();
      for (const text of typed) type(dialog, text);
      expect(within(dialog).queryByText(/Draft kept/)).not.toBeInTheDocument();
      cancel(dialog);

      openAdvanceDialog();
      expect(field(dialog)).toHaveValue(saved ?? '');
      expect(within(dialog).queryByText(/Draft kept/)).not.toBeInTheDocument();
      expect(field(dialog)).toHaveAccessibleDescription(laterNote);
    });

    // Another chair advances, recording a conclusion of their own.
    it.each([
      ['for the next item', ['2'], ''],
      ['for the same item, once it is current again', ['2', '1'], 'Stage 2.7'],
    ])('drops it when the item ends, and starts afresh %s', (_case, nextItems, expected) => {
      const { rerender } = renderQueue(meetingOn('1', FIRST_START), chairUser);
      const dialog = openAdvanceDialog();
      type(dialog, 'Stage 3');
      cancel(dialog);

      for (const [i, id] of nextItems.entries()) {
        rerender(queueTree(meetingOn(id, `2026-01-01T1${i + 1}:00:00.000Z`, 'Stage 2.7'), chairUser));
      }
      openAdvanceDialog();
      expect(field(dialog)).toHaveValue(expected);
      expect(within(dialog).queryByText(/Draft kept/)).not.toBeInTheDocument();
    });

    it('still shows what was recorded while it animates closed', () => {
      const socket = answeringSocket(vi.fn());
      const { rerender } = renderQueue(meetingOn('1', FIRST_START), chairUser, socket);
      const dialog = openAdvanceDialog();
      type(dialog, 'Stage 3');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Advance' }));

      rerender(queueTree(meetingOn('2', '2026-01-01T10:20:00.000Z', 'Stage 3'), chairUser, socket));
      expect(dialog).not.toHaveAttribute('open');
      expect(within(dialog).getByRole('textbox', { hidden: true })).toHaveValue('Stage 3');
    });
  });

  describe('with entries queued', () => {
    const queuedMeeting = () =>
      makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherUser },
        chairIds: ['github:alice'],
        agenda: [
          { kind: 'item', id: '1', name: 'First', presenterIds: ['github:alice'] },
          { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:alice'] },
        ],
        current: currentOf({ agendaItemId: '1' }),
        queue: queueOf(
          {
            q1: { id: 'q1', type: 'topic', topic: 'First point', userId: 'github:bob' },
            q2: { id: 'q2', type: 'topic', topic: 'Second point', userId: 'github:bob' },
          },
          ['q1', 'q2'],
        ),
      });

    it('warns how many entries advancing clears, and describes Advance by the warning', () => {
      renderQueue(queuedMeeting(), chairUser);

      const dialog = openAdvanceDialog();
      expect(within(dialog).getByText('This clears 2 entries from the queue.')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Advance' })).toHaveAccessibleDescription(
        'This clears 2 entries from the queue.',
      );
    });

    it('copies the queue from the warning without closing the dialog or advancing', async () => {
      const writeText = vi.fn(() => Promise.resolve());
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
      const emit = vi.fn();
      renderQueue(queuedMeeting(), chairUser, answeringSocket(emit));

      const dialog = openAdvanceDialog();
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Copy queue' }));
      });

      expect(writeText).toHaveBeenCalledWith('New Topic: First point (bob)\nNew Topic: Second point (bob)');
      expect(screen.getByText('Copied')).toBeInTheDocument();
      expect(dialog).toHaveAttribute('open');
      expect(emit).not.toHaveBeenCalled();
    });
  });

  // -- Current speaker section --

  it('shows "Nobody is speaking." when there is no current speaker', () => {
    renderQueue(makeMeeting({ agenda: STARTABLE_AGENDA, current: RUNNING_CURRENT }));
    expect(screen.getByText(/nobody is speaking/i)).toBeInTheDocument();
  });

  it('shows the current speaker when set', () => {
    const entry: QueueEntry = { id: 'entry-1', type: 'topic', topic: 'My proposal', userId: 'github:bob' };
    const meeting = makeMeeting({
      users: { 'github:bob': otherUser },
      current: { ...RUNNING_CURRENT, speaker: speakerOf(entry) },
    });
    renderQueue(meeting);

    expect(screen.getByText(/Bob/)).toBeInTheDocument();
    expect(screen.getByText('My proposal')).toBeInTheDocument();
  });

  // -- Current topic section --

  it('shows the current topic section when a topic is active', () => {
    const ct: QueueEntry = { id: 'ct-1', type: 'topic', topic: 'Active discussion point', userId: 'github:alice' };
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      current: { ...RUNNING_CURRENT, topic: topicOf(ct) },
    });
    renderQueue(meeting);

    expect(screen.getByText('Active discussion point')).toBeInTheDocument();
    expect(screen.getByText('Topic')).toBeInTheDocument();
  });

  // -- Count-up timers --

  it('shows a timer for the current agenda item', () => {
    // The shared clock reports whole seconds, so pin "now" to one.
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 4, 1, 9, 0, 0));
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      agenda: [{ kind: 'item', id: '1', name: 'Item', presenterIds: ['github:alice'] }],
      current: currentOf({
        agendaItemId: '1',
        agendaItemStartTime: new Date(Date.now() - 125_000).toISOString(),
      }),
    });
    renderQueue(meeting);
    expect(screen.getByText('2:05')).toBeInTheDocument();
  });

  it('shows a timer for the current speaker', () => {
    // The shared clock reports whole seconds, so pin "now" to one.
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 4, 1, 9, 0, 0));
    const entry: QueueEntry = { id: 's1', type: 'topic', topic: 'Test', userId: 'github:alice' };
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      current: currentOf({
        agendaItemId: 'item-1',
        speaker: { ...speakerOf(entry), startTime: new Date(Date.now() - 65_000).toISOString() },
      }),
    });
    renderQueue(meeting);
    expect(screen.getByText('1:05')).toBeInTheDocument();
  });

  // -- Speaker queue --

  it('shows "The queue is empty." when there are no queued speakers', () => {
    renderQueue(makeMeeting({ current: RUNNING_CURRENT }));
    expect(screen.getByText(/queue is empty/i)).toBeInTheDocument();
  });

  it.each([
    ['before the meeting starts', currentOf()],
    ['once the meeting has concluded', currentOf({ startedAt: TEST_TIME })],
  ])('leaves the queue out %s', (_when, current) => {
    renderQueue(makeMeeting({ agenda: STARTABLE_AGENDA, current }));
    expect(screen.queryByRole('region', { name: 'Speaker queue' })).not.toBeInTheDocument();
    expect(screen.queryByText(/queue is empty/i)).not.toBeInTheDocument();
  });

  it('displays queued speakers with position numbers, naming each type once in a header above its group', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      current: RUNNING_CURRENT,
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'question', topic: 'What is it?', userId: 'github:bob' },
          r1: { id: 'r1', type: 'reply', topic: 'Agreed', userId: 'github:alice' },
          t1: { id: 't1', type: 'topic', topic: 'First idea', userId: 'github:bob' },
          t2: { id: 't2', type: 'topic', topic: 'Second idea', userId: 'github:alice' },
        },
        ['q1', 'r1', 't1', 't2'],
      ),
    });
    const { container } = renderQueue(meeting);

    // Headers are decoration for sighted users, hidden from assistive
    // technology, which hears each entry's type with its topic instead.
    const headers = [...container.querySelectorAll('[data-queue-group]')];
    expect(headers.map((h) => h.textContent)).toEqual(['Clarifying Questions · 1', 'Replies · 1', 'New Topics · 2']);
    for (const header of headers) expect(header).toHaveAttribute('aria-hidden', 'true');

    const rows = within(screen.getByRole('list', { name: 'Queued speakers' })).getAllByRole('listitem');
    expect(rows).toHaveLength(4);
    expect(rows[2]).toHaveTextContent(/^3New Topic: First idea/);
    expect(rows[3]).toHaveTextContent(/^4New Topic: Second idea/);
    // The type is read out, but not shown, on each row.
    expect(within(rows[2]).getByText('New Topic:')).toHaveClass('sr-only');
  });

  it('starts a second header when a type recurs out of priority order', () => {
    // The server doesn't stop a chair's type change from breaking the order,
    // so the headers show the queue as it is rather than as it should be.
    const meeting = makeMeeting({
      queue: queueOf(
        {
          t1: { id: 't1', type: 'topic', topic: 'Topic', userId: 'github:bob' },
          q1: { id: 'q1', type: 'question', topic: 'Question', userId: 'github:bob' },
          t2: { id: 't2', type: 'topic', topic: 'Another topic', userId: 'github:bob' },
        },
        ['t1', 'q1', 't2'],
      ),
    });
    const { container } = renderQueue(meeting);
    expect([...container.querySelectorAll('[data-queue-group]')].map((h) => h.textContent)).toEqual([
      'New Topics · 1',
      'Clarifying Questions · 1',
      'New Topics · 1',
    ]);
  });

  it('shows how many entries the queue holds beside its heading', () => {
    const entry = (id: string): QueueEntry => ({ id, type: 'topic', topic: id, userId: 'github:bob' });
    const { rerender } = renderQueue(makeMeeting({ queue: queueOf({ a: entry('a') }, ['a']) }));
    const heading = screen.getByRole('heading', { name: /Speaker queue/ });
    expect(heading.parentElement).toHaveTextContent('1 entry');

    rerender(
      <TestMeetingProvider meeting={makeMeeting({ queue: queueOf({ a: entry('a'), b: entry('b') }, ['a', 'b']) })}>
        <PreferencesProvider>
          <QueueTab />
        </PreferencesProvider>
      </TestMeetingProvider>,
    );
    expect(screen.getByRole('heading', { name: /Speaker queue/ }).parentElement).toHaveTextContent('2 entries');
  });

  // -- Next speaker button --

  it('shows "Next speaker" button for chairs when there is a current speaker', () => {
    const entry: QueueEntry = { id: 's1', type: 'topic', topic: 'Topic', userId: 'github:bob' };
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      current: { ...RUNNING_CURRENT, speaker: speakerOf(entry) },
    });
    renderQueue(meeting, chairUser);
    expect(screen.getByRole('button', { name: 'Next speaker' })).toBeInTheDocument();
  });

  it('shows "Next speaker" for chairs when nobody is speaking but queue has entries', () => {
    const q1: QueueEntry = { id: 'q1', type: 'topic', topic: 'Waiting', userId: 'github:bob' };
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf({ q1 }, ['q1']),
    });
    renderQueue(meeting, chairUser);
    expect(screen.getByRole('button', { name: 'Next speaker' })).toBeInTheDocument();
  });

  it('hides "Next speaker" for non-chairs', () => {
    const entry: QueueEntry = { id: 's1', type: 'topic', topic: 'Topic', userId: 'github:bob' };
    const meeting = makeMeeting({
      users: { 'github:bob': otherUser },
      chairIds: ['github:bob'],
      current: { ...RUNNING_CURRENT, speaker: speakerOf(entry) },
    });
    renderQueue(meeting, chairUser);
    expect(screen.queryByRole('button', { name: 'Next speaker' })).not.toBeInTheDocument();
  });

  it('emits queue:next with the turn it ends when Next speaker is clicked', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);

    const speakerEntry: QueueEntry = { id: 's1', type: 'topic', topic: 'Topic', userId: 'github:bob' };
    const topicEntry: QueueEntry = { id: 'topic-123', type: 'topic', topic: 'Topic', userId: 'github:bob' };
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      current: currentOf({
        agendaItemId: 'item-1',
        speaker: speakerOf(speakerEntry),
        topic: topicOf(topicEntry),
      }),
    });
    renderQueue(meeting, chairUser, mockSocket);

    fireEvent.click(screen.getByRole('button', { name: 'Next speaker' }));
    expect(emit).toHaveBeenCalledWith('queue:next', { currentSpeakerEntryId: 's1' });
  });

  it('shows the Next speaker shortcut key on the button while shortcuts are enabled', () => {
    const q1: QueueEntry = { id: 'q1', type: 'topic', topic: 'Waiting', userId: 'github:bob' };
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf({ q1 }, ['q1']),
    });
    const { unmount } = renderQueue(meeting, chairUser);
    const button = screen.getByRole('button', { name: 'Next speaker' });
    expect(button).toHaveAttribute('aria-keyshortcuts', 's');
    expect(button.querySelector('kbd')).toHaveTextContent('S');
    unmount();

    localStorage.setItem('tcq-keyboard-shortcuts-enabled', 'false');
    try {
      renderQueue(meeting, chairUser);
      expect(screen.getByRole('button', { name: 'Next speaker' }).querySelector('kbd')).toBeNull();
    } finally {
      localStorage.removeItem('tcq-keyboard-shortcuts-enabled');
    }
  });

  // -- Entry actions menu --

  it('offers Edit and Delete, but no type change, in the menu of a participant’s own entry', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'My entry', userId: 'github:alice' } }, ['q1']),
    });
    renderQueue(meeting, chairUser);
    const menu = openEntryMenu('My entry');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Edit', 'Delete…']);
    expect(within(menu).queryByRole('menuitemradio')).not.toBeInTheDocument();
  });

  it('offers chairs Edit, every type, and Delete on anyone’s entry', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      current: RUNNING_CURRENT,
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'Other entry', userId: 'github:bob' } }, ['q1']),
    });
    renderQueue(meeting, chairUser);
    const menu = openEntryMenu('Other entry');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Edit', 'Delete…']);
    // Listed in priority order, as the queue's groups are, with the entry's
    // own type checked, and greyed out, as there's no changing to it.
    const types = within(menu).getAllByRole('menuitemradio');
    expect(types.map((i) => i.textContent)).toEqual(['Clarifying Question', 'Reply', 'New Topic']);
    expect(types.map((i) => i.getAttribute('aria-checked'))).toEqual(['false', 'false', 'true']);
    expect(types.map((i) => i.getAttribute('aria-disabled'))).toEqual(['false', 'false', 'true']);
  });

  it('works an entry’s menu by key, from its first action, its own type included', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      current: RUNNING_CURRENT,
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'My entry', userId: 'github:alice' } }, ['q1']),
    });
    renderQueue(meeting, chairUser);
    openEntryMenu('My entry');
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(screen.getByRole('menuitem', { name: 'Delete…' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(screen.getByRole('menuitemradio', { name: 'New Topic' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Actions for: My entry' })).toHaveFocus();
  });

  it('offers a chair every type wherever the entry is, as the entry moves to fit its new type', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      current: RUNNING_CURRENT,
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'question', topic: 'Above', userId: 'github:bob' },
          r1: { id: 'r1', type: 'reply', topic: 'Middle', userId: 'github:bob' },
          t1: { id: 't1', type: 'topic', topic: 'Below', userId: 'github:bob' },
        },
        ['q1', 'r1', 't1'],
      ),
    });
    renderQueue(meeting, chairUser);
    const menu = openEntryMenu('Middle');
    expect(
      within(menu)
        .getAllByRole('menuitemradio')
        .map((i) => i.textContent),
    ).toEqual(['Clarifying Question', 'Reply', 'New Topic']);
  });

  it('emits queue:edit with the chosen type, and closes the menu', () => {
    const emit = vi.fn();
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      current: RUNNING_CURRENT,
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'Retype me', userId: 'github:bob' } }, ['q1']),
    });
    renderQueue(meeting, chairUser, answeringSocket(emit));
    const menu = openEntryMenu('Retype me');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Clarifying Question' }));
    expect(emit).toHaveBeenCalledWith('queue:edit', { id: 'q1', type: 'question' });
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it("doesn't let a chair pick the type an entry already has, and says why", () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      current: RUNNING_CURRENT,
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'Same type', userId: 'github:bob' } }, ['q1']),
    });
    renderQueue(meeting, chairUser);
    const current = within(openEntryMenu('Same type')).getByRole('menuitemradio', { name: 'New Topic' });
    expectUnavailable(current, 'The entry is already a New Topic.');
  });

  it('gives non-chairs no menu on other people’s entries', () => {
    const meeting = makeMeeting({
      users: { 'github:bob': otherUser },
      chairIds: ['github:bob'],
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'Not mine', userId: 'github:bob' } }, ['q1']),
    });
    renderQueue(meeting, chairUser);
    expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
  });

  it('offers a chair only Delete… on an entry still being composed', () => {
    // Any edit, a type change included, would finalise the entry with its
    // placeholder topic while its author is still typing.
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'New Topic', userId: 'github:bob', pending: true } }, [
        'q1',
      ]),
    });
    renderQueue(meeting, chairUser);
    const menu = openEntryMenu('New Topic (still being written)');
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((i) => i.textContent),
    ).toEqual(['Delete…']);
    expect(within(menu).queryByRole('menuitemradio')).not.toBeInTheDocument();
  });

  // Such as one that they added in a tab they have since closed.
  it('lets the author open the editor for an entry they began in another window', () => {
    const emit = vi.fn();
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:bob'],
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'New Topic', userId: 'github:alice', pending: true } }, [
        'q1',
      ]),
    });
    render(queueTree(meeting, chairUser, answeringSocket(emit), []));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    fireEvent.click(within(openEntryMenu('New Topic (still being written)')).getByRole('menuitem', { name: 'Edit' }));
    const field = screen.getByLabelText('Topic description');
    expect(field).toHaveValue('New Topic');

    fireEvent.change(field, { target: { value: 'Picked up again' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(emit).toHaveBeenCalledWith('queue:edit', { id: 'q1', topic: 'Picked up again' });
  });

  // -- Cancel/Escape on new entry --

  it('removes new entry when Cancel is clicked with unmodified text', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);

    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'New Topic', userId: 'github:alice', pending: true } }, [
        'q1',
      ]),
    });
    renderQueue(meeting, chairUser, mockSocket);

    // The entry should be in edit mode with the placeholder text
    expect(screen.getByLabelText('Topic description')).toHaveValue('New Topic');

    // Click Cancel without modifying text — should delete the entry
    fireEvent.click(screen.getByText('Cancel'));
    expect(emit).toHaveBeenCalledWith('queue:abandon', { id: 'q1' });
  });

  it('removes new entry when Cancel is clicked even after modifying text', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);

    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'New Topic', userId: 'github:alice', pending: true } }, [
        'q1',
      ]),
    });
    renderQueue(meeting, chairUser, mockSocket);

    // Modify the text
    const input = screen.getByLabelText('Topic description');
    fireEvent.change(input, { target: { value: 'Modified text' } });

    // Click Cancel — should still delete the entry since it's a new entry
    fireEvent.click(screen.getByText('Cancel'));
    expect(emit).toHaveBeenCalledWith('queue:abandon', { id: 'q1' });
  });

  it('removes new entry when Escape is pressed with unmodified text', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);

    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'New Topic', userId: 'github:alice', pending: true } }, [
        'q1',
      ]),
    });
    renderQueue(meeting, chairUser, mockSocket);

    // Press Escape without modifying text — should delete the entry
    const input = screen.getByLabelText('Topic description');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(emit).toHaveBeenCalledWith('queue:abandon', { id: 'q1' });
  });

  // -- An editor whose entry is called --

  describe('an editor open when its entry is called', () => {
    /** The viewer's new entry, whose topic they have yet to save. */
    const NEW_ENTRY: QueueEntry = {
      id: 'mine',
      type: 'question',
      topic: 'Clarifying Question',
      userId: 'github:alice',
      pending: true,
    };
    /** An entry of the viewer's that everyone has seen the topic of. */
    const SAVED_ENTRY: QueueEntry = { id: 'mine', type: 'reply', topic: 'As saved', userId: 'github:alice' };
    const HINT = /^You’ve been called\./;

    /** A meeting chaired by Bob, with `entry` in the queue, or on the floor once `called`. */
    const meetingWith = (entry: QueueEntry, { called = false } = {}) => {
      const { id, type, topic, userId, pending, disconnected } = entry;
      const turn = { userId, type, topic, startTime: TEST_TIME };
      return makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherUser },
        chairIds: ['github:bob'],
        queue: called ? queueOf({}, []) : queueOf({ [id]: entry }, [id]),
        current: called
          ? {
              ...RUNNING_CURRENT,
              speaker: { ...turn, id, source: 'queue', pending, disconnected },
              topicSpeakers: [turn],
            }
          : RUNNING_CURRENT,
      });
    };

    /** Render the Queue tab as `user`, and return a function that shows it another state of the meeting. */
    function open(meeting: MeetingState, { user = chairUser, socket = null as TypedSocket | null } = {}) {
      const { rerender } = renderQueue(meeting, user, socket);
      return (next: MeetingState) => rerender(queueTree(next, user, socket));
    }

    // "You’re speaking" to the author, and "Speaking" to a chair who was editing their entry.
    const speaking = () => within(screen.getByRole('region', { name: /speaking$/i }));
    const queueList = () => within(screen.getByRole('list', { name: 'Queued speakers' }));
    const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Topic description' });
    const button = (name: string) => screen.getByRole('button', { name });

    /** Open `entry`'s editor, if it doesn't open by itself, and type in it, leaving the caret after `caret` characters. */
    function typeInto(entry: QueueEntry, text: string, caret = text.length) {
      if (!entry.pending) fireEvent.click(within(openEntryMenu(entry.topic)).getByRole('menuitem', { name: 'Edit' }));
      fireEvent.change(field(), { target: { value: text } });
      field().setSelectionRange(caret, caret);
    }

    const KINDS: [string, QueueEntry][] = [
      ['a new entry', NEW_ENTRY],
      ['an edit to a saved entry', SAVED_ENTRY],
    ];

    const PLACES = [
      ['the queue', { called: false }],
      ['the now card', { called: true }],
    ] as const;

    it.each(PLACES)('saves on Enter, in %s', (_place, where) => {
      const emit = vi.fn();
      open(meetingWith(NEW_ENTRY, where), { socket: answeringSocket(emit) });
      typeInto(NEW_ENTRY, 'Could we settle that first');
      fireEvent.keyDown(field(), { key: 'Enter' });
      expect(emit.mock.calls).toEqual([['queue:edit', { id: 'mine', topic: 'Could we settle that first' }]]);
    });

    it.each(PLACES)('turns pasted line breaks into spaces, as a topic is 1 line of text, in %s', (_place, where) => {
      open(meetingWith(NEW_ENTRY, where));
      typeInto(NEW_ENTRY, 'Could we\nsettle that\r\nfirst');
      expect(field()).toHaveValue('Could we settle that first');
    });

    it.each(PLACES)('names the keys that save and cancel, which work from its buttons too, in %s', (_place, where) => {
      open(meetingWith(NEW_ENTRY, where));
      expect(screen.getByText('Enter to save · Esc to cancel')).toBeInTheDocument();
      button('Save').focus();
      fireEvent.keyDown(button('Save'), { key: 'Escape' });
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it.each(KINDS)('moves to the now card with its text, caret, and focus, for %s', (_kind, entry) => {
      const show = open(meetingWith(entry));
      typeInto(entry, 'Could we settle', 5);
      show(meetingWith(entry, { called: true }));

      const moved = speaking().getByRole<HTMLTextAreaElement>('textbox', { name: 'Topic description' });
      expect(moved).toHaveValue('Could we settle');
      expect(moved).toHaveFocus();
      expect([moved.selectionStart, moved.selectionEnd]).toEqual([5, 5]);
      expect(moved).toHaveAccessibleDescription(HINT);
      expect(screen.getAllByRole('textbox', { name: 'Topic description' })).toHaveLength(1);
    });

    it.each(KINDS)('moves back to the queue when the call is undone, for %s', (_kind, entry) => {
      const show = open(meetingWith(entry));
      typeInto(entry, 'Could we');
      show(meetingWith(entry, { called: true }));
      fireEvent.change(field(), { target: { value: 'Could we settle' } });
      field().setSelectionRange(2, 6);
      show(meetingWith(entry));

      const moved = queueList().getByRole<HTMLTextAreaElement>('textbox', { name: 'Topic description' });
      expect(moved).toHaveValue('Could we settle');
      expect(moved).toHaveFocus();
      expect([moved.selectionStart, moved.selectionEnd]).toEqual([2, 6]);
      expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    });

    it.each(KINDS)('comes back when undoing the next call gives the floor back, for %s', (_kind, entry) => {
      const show = open(meetingWith(entry));
      typeInto(entry, 'Could we settle');
      show(meetingWith(entry, { called: true }));
      show(makeMeeting({ ...meetingWith(entry, { called: true }), current: RUNNING_CURRENT }));
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      show(meetingWith(entry, { called: true }));
      expect(field()).toHaveValue('Could we settle');
    });

    it('leaves the focus where the viewer has since moved it', () => {
      const show = open(meetingWith(NEW_ENTRY));
      typeInto(NEW_ENTRY, 'Could we');
      button('New Topic').focus();
      show(meetingWith(NEW_ENTRY, { called: true }));
      expect(field()).toHaveValue('Could we');
      expect(button('New Topic')).toHaveFocus();
    });

    it.each([
      ['in the queue', false],
      ['in the now card', true],
    ])('closes for good, %s, once someone who was editing another’s entry stops being a chair', (_where, called) => {
      const show = open(meetingWith(SAVED_ENTRY), { user: otherUser });
      typeInto(SAVED_ENTRY, 'Reworded');
      const now = meetingWith(SAVED_ENTRY, { called });
      show(now);
      expect(field()).toHaveValue('Reworded');
      show({ ...now, chairIds: [] });
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      show(now);
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it('stays open when its own author stops being a chair', () => {
      const meeting = { ...meetingWith(SAVED_ENTRY), chairIds: ['github:alice' as const] };
      const show = open(meeting);
      typeInto(SAVED_ENTRY, 'Reworded');
      show({ ...meeting, chairIds: [] });
      expect(field()).toHaveValue('Reworded');
    });

    it('comes back without taking the focus from another entry that the viewer has begun since', () => {
      const other: QueueEntry = { ...NEW_ENTRY, id: 'other', topic: 'New Topic', type: 'topic' };
      const withOther = (called: boolean) => {
        const meeting = meetingWith(NEW_ENTRY, { called });
        return { ...meeting, queue: queueOf({ other }, ['other']), ...(called ? {} : { current: RUNNING_CURRENT }) };
      };
      const show = open(meetingWith(NEW_ENTRY));
      typeInto(NEW_ENTRY, 'Could we');
      show(meetingWith(NEW_ENTRY, { called: true }));
      show(withOther(false));
      fireEvent.change(field(), { target: { value: 'Another' } });
      show(withOther(true));
      expect(speaking().getByRole('textbox', { name: 'Topic description' })).toHaveValue('Could we');
      expect(queueList().getByRole('textbox', { name: 'Topic description' })).toHaveFocus();
    });

    it('opens ready to type over the default topic when the entry is called before its row is drawn', () => {
      const show = open(makeMeeting({ ...meetingWith(NEW_ENTRY), queue: queueOf({}, []) }));
      show(meetingWith(NEW_ENTRY, { called: true }));
      expect(field()).toHaveValue('Clarifying Question');
      expect(field()).toHaveFocus();
      expect([field().selectionStart, field().selectionEnd]).toEqual([0, 'Clarifying Question'.length]);
    });

    it.each([
      ['question', 'Finish your Clarifying Question here'],
      ['reply', 'Finish your Reply here'],
      ['topic', 'Finish your New Topic here'],
    ] as const)('tells the author of a %s what to do', (type, hint) => {
      open(meetingWith({ ...NEW_ENTRY, type }, { called: true }));
      expect(speaking().getByText(`You’ve been called. ${hint}, or just start speaking.`)).toBeInTheDocument();
    });

    it('moves for a chair who is editing someone else’s, without telling them they’ve been called', () => {
      const show = open(meetingWith(SAVED_ENTRY), { user: otherUser });
      typeInto(SAVED_ENTRY, 'Typo fixed');
      show(meetingWith(SAVED_ENTRY, { called: true }));
      expect(speaking().getByRole('textbox')).toHaveValue('Typo fixed');
      expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    });

    // Nothing that anyone types is shown to others before it is saved.
    it('is typing dots to everyone else for a new entry, as in the queue', () => {
      const entry = { ...NEW_ENTRY, topic: 'Not yet written' };
      open(meetingWith(entry, { called: true }), { user: otherUser });
      expect(speaking().getByRole('status', { name: 'Composing topic' })).toBeInTheDocument();
      expect(speaking().queryByText(entry.topic)).not.toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it('is the topic as it was saved to everyone else for an edit, as in the queue', () => {
      open(meetingWith(SAVED_ENTRY, { called: true }), { user: otherUser });
      expect(speaking().getByText('As saved')).toBeInTheDocument();
      expect(screen.queryByRole('status', { name: 'Composing topic' })).not.toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it('doesn’t open for a saved entry that nobody was editing', () => {
      open(meetingWith(SAVED_ENTRY, { called: true }));
      expect(speaking().getByText('As saved')).toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it.each(KINDS)('saves from the now card, then shows the topic there, for %s', (_kind, entry) => {
      const emit = vi.fn();
      const show = open(meetingWith(entry), { socket: answeringSocket(emit) });
      typeInto(entry, 'Could we settle');
      show(meetingWith(entry, { called: true }));
      fireEvent.change(field(), { target: { value: 'Could we settle that first' } });
      fireEvent.click(button('Save'));
      expect(emit.mock.calls).toEqual([['queue:edit', { id: 'mine', topic: 'Could we settle that first' }]]);

      const { pending: _pending, ...finished } = { ...entry, topic: 'Could we settle that first' };
      show(meetingWith(finished, { called: true }));
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(speaking().getByText('Could we settle that first')).toBeInTheDocument();
    });

    it.each<[string, () => void]>([
      ['Cancel', () => fireEvent.click(button('Cancel'))],
      ['Escape', () => fireEvent.keyDown(field(), { key: 'Escape' })],
      [
        'saving nothing',
        () => {
          fireEvent.change(field(), { target: { value: ' ' } });
          fireEvent.submit(field().closest('form')!);
        },
      ],
    ])('settles for the default topic of a new entry on %s, keeping the turn', (_how, giveUp) => {
      const emit = vi.fn();
      const show = open(meetingWith(NEW_ENTRY), { socket: answeringSocket(emit) });
      typeInto(NEW_ENTRY, 'Could we');
      show(meetingWith(NEW_ENTRY, { called: true }));
      giveUp();
      expect(emit.mock.calls).toEqual([['queue:abandon', { id: 'mine' }]]);
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it.each<[string, () => void]>([
      ['Cancel', () => fireEvent.click(button('Cancel'))],
      ['Escape', () => fireEvent.keyDown(field(), { key: 'Escape' })],
    ])('leaves a saved entry’s topic as it was on %s', (_how, giveUp) => {
      const emit = vi.fn();
      const show = open(meetingWith(SAVED_ENTRY), { socket: answeringSocket(emit) });
      typeInto(SAVED_ENTRY, 'Reworded');
      show(meetingWith(SAVED_ENTRY, { called: true }));
      giveUp();
      expect(emit).not.toHaveBeenCalled();
      expect(speaking().getByText('As saved')).toBeInTheDocument();

      // Given up on for good: undoing the call doesn't open it again.
      show(meetingWith(SAVED_ENTRY));
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it('doesn’t save nothing over a saved entry’s topic', () => {
      const emit = vi.fn();
      const show = open(meetingWith(SAVED_ENTRY), { socket: answeringSocket(emit) });
      typeInto(SAVED_ENTRY, '');
      show(meetingWith(SAVED_ENTRY, { called: true }));
      expect(field()).toBeRequired();
      fireEvent.submit(field().closest('form')!);
      expect(emit).not.toHaveBeenCalled();
      expect(field()).toBeInTheDocument();
    });

    it('stays open when it is finished in another window, if something has been typed', () => {
      const show = open(meetingWith(NEW_ENTRY));
      typeInto(NEW_ENTRY, 'Could we settle');
      show(meetingWith(NEW_ENTRY, { called: true }));
      const { pending: _pending, ...finished } = NEW_ENTRY;
      show(meetingWith(finished, { called: true }));
      expect(field()).toHaveValue('Could we settle');
    });

    it('closes, for good, when it is finished in another window, if nothing has been typed', () => {
      const show = open(meetingWith(NEW_ENTRY));
      show(meetingWith(NEW_ENTRY, { called: true }));
      expect(field()).toBeInTheDocument();
      const { pending: _pending, ...rest } = NEW_ENTRY;
      const finished = { ...rest, topic: 'Could we settle this?' };
      show(meetingWith(finished, { called: true }));
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(speaking().getByText(finished.topic)).toBeInTheDocument();

      // As when the call is undone.
      show(meetingWith(finished));
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    // As when the window was disconnected for both.
    it('doesn’t move to the now card if it had been finished in another window by then', () => {
      const show = open(meetingWith(NEW_ENTRY));
      const { pending: _pending, ...finished } = NEW_ENTRY;
      show(meetingWith(finished, { called: true }));
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    // The author's other windows see what everyone else does.
    it.each([
      ['in the queue', { called: false }],
      ['in the now card', { called: true }],
    ])('is only in the window that the entry was added in, %s', (_where, place) => {
      const tree = (entry: QueueEntry) => queueTree(meetingWith(entry, place), chairUser, null, ['another']);
      const { rerender } = render(tree(NEW_ENTRY));
      expect(screen.getByRole('status', { name: 'Composing topic' })).toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(screen.queryByText(HINT)).not.toBeInTheDocument();

      rerender(tree({ ...NEW_ENTRY, topic: 'Saved elsewhere', pending: undefined }));
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(screen.getByText('Saved elsewhere')).toBeInTheDocument();
    });

    it('can be opened in another window once the entry has been called', () => {
      const emit = vi.fn();
      const called = meetingWith(NEW_ENTRY, { called: true });
      const tree = (socket: TypedSocket) => queueTree(called, chairUser, socket, ['another']);
      const { rerender } = render(tree(answeringSocket(emit)));
      expect(screen.getByRole('status', { name: 'Composing topic' })).toBeInTheDocument();
      fireEvent.click(button('Edit your topic'));
      expect(field()).toHaveFocus();
      expect(field()).toHaveValue('Clarifying Question');
      expect(screen.getByText(HINT)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Edit your topic' })).not.toBeInTheDocument();

      fireEvent.change(field(), { target: { value: 'From another window' } });
      fireEvent.keyDown(field(), { key: 'Enter' });
      expect(emit.mock.calls).toEqual([['queue:edit', { id: 'mine', topic: 'From another window' }]]);

      // Nobody else can write it, and once it has been written, it stays.
      rerender(queueTree(called, otherUser, null, []));
      expect(screen.queryByRole('button', { name: 'Edit your topic' })).not.toBeInTheDocument();
      rerender(queueTree(meetingWith({ ...NEW_ENTRY, pending: undefined }, { called: true }), chairUser, null, []));
      expect(screen.queryByRole('button', { name: 'Edit your topic' })).not.toBeInTheDocument();
    });

    // As when they have signed out, and somebody else has signed in there.
    it.each([
      ['in the queue', { called: false }],
      ['in the now card', { called: true }],
    ])('is only for the author, even in that window, %s', (_where, place) => {
      render(queueTree(meetingWith(NEW_ENTRY, place), otherUser, null, [NEW_ENTRY.id]));
      expect(screen.getByRole('status', { name: 'Composing topic' })).toBeInTheDocument();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    });

    it.each([
      ['in the queue', { called: false }],
      ['in the now card', { called: true }],
    ])('others are told when its author is disconnected, %s', (_where, place) => {
      const tree = (entry: QueueEntry) => queueTree(meetingWith(entry, place), otherUser);
      const { rerender } = render(tree(NEW_ENTRY));
      expect(screen.queryByText('Disconnected')).not.toBeInTheDocument();

      rerender(tree({ ...NEW_ENTRY, disconnected: true }));
      const dots = screen.getByRole('status', { name: 'Composing topic' });
      expect(dots.nextElementSibling).toHaveTextContent('Disconnected');
      // Outside the live region, so that each blip isn't announced.
      expect(dots).not.toHaveTextContent('Disconnected');
    });

    it('moves for an edit to a saved entry even before anything is typed', () => {
      const show = open(meetingWith(SAVED_ENTRY));
      fireEvent.click(within(openEntryMenu(SAVED_ENTRY.topic)).getByRole('menuitem', { name: 'Edit' }));
      show(meetingWith(SAVED_ENTRY, { called: true }));
      expect(field()).toHaveValue('As saved');
      expect(field()).toHaveFocus();
    });

    // The server accepts a save just before it sends the change, so React may
    // well draw both at once.
    describe('when a save is accepted along with what follows it', () => {
      /** Save a topic for `entry`, then have the page hear, all at once, that it was accepted and that `next` is so. */
      function saveThenHear(entry: QueueEntry, next: (saved: QueueEntry) => MeetingState, place = { called: false }) {
        const emit = vi.fn();
        const answers: Answer[] = [];
        const socket = answeringSocket(emit, (answer) => answers.push(answer));
        const show = open(meetingWith(entry, place), { socket });
        typeInto(place.called ? { ...entry, pending: true } : entry, 'Could we settle');
        fireEvent.click(button('Save'));
        const { pending: _pending, ...saved } = { ...entry, topic: 'Could we settle' };
        act(() => {
          answers.forEach((answer) => answer(null, { ok: true }));
          show(next(saved));
        });
        return { emit, show, saved };
      }

      it.each(KINDS)('closes in the queue, for %s', (_kind, entry) => {
        const { show, saved } = saveThenHear(entry, (saved) => meetingWith(saved));
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
        expect(queueList().getByText('Could we settle')).toBeInTheDocument();
        show(meetingWith(saved, { called: true }));
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      });

      it('closes in the now card', () => {
        saveThenHear(NEW_ENTRY, (saved) => meetingWith(saved, { called: true }), { called: true });
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
        expect(speaking().getByText('Could we settle')).toBeInTheDocument();
      });

      it.each(KINDS)('doesn’t move to the now card, for %s', (_kind, entry) => {
        const { emit } = saveThenHear(entry, (saved) => meetingWith(saved, { called: true }));
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
        expect(speaking().getByText('Could we settle')).toBeInTheDocument();
        expect(emit).toHaveBeenCalledTimes(1);
      });
    });

    // The server may have had the save before or after it called the entry.
    describe('with a save the server has yet to answer', () => {
      function saveThenCall(entry: QueueEntry) {
        const emit = vi.fn();
        const answers: Answer[] = [];
        const show = open(meetingWith(entry), { socket: answeringSocket(emit, (answer) => answers.push(answer)) });
        typeInto(entry, 'Could we settle');
        fireEvent.click(button('Save'));
        show(meetingWith(entry, { called: true }));
        return { emit, answers };
      }

      it.each(KINDS)('closes once the server has accepted it, for %s', (_kind, entry) => {
        const { emit, answers } = saveThenCall(entry);
        expect(field()).toHaveValue('Could we settle');
        act(() => answers.forEach((answer) => answer(null, { ok: true })));
        expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
        for (const call of emit.mock.calls)
          expect(call).toEqual(['queue:edit', { id: 'mine', topic: 'Could we settle' }]);
      });

      it.each(KINDS)('keeps the text if the server refuses it, for %s', (_kind, entry) => {
        const { answers } = saveThenCall(entry);
        act(() => answers.forEach((answer) => answer(null, { ok: false, error: 'Refused for a reason' })));
        expect(field()).toHaveValue('Could we settle');
        expect(screen.getAllByRole('alert')[0]).toHaveTextContent('Refused for a reason');
      });
    });
  });

  // -- Drag-and-drop reorder handles --

  it('shows drag handles for chairs', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'topic', topic: 'First', userId: 'github:bob' },
          q2: { id: 'q2', type: 'topic', topic: 'Second', userId: 'github:bob' },
        },
        ['q1', 'q2'],
      ),
    });
    renderQueue(meeting, chairUser);

    // Each entry should have a drag handle with an accessible label
    expect(screen.getByLabelText(/drag to reorder: first/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/drag to reorder: second/i)).toBeInTheDocument();
  });

  it('hides drag handles for non-chairs', () => {
    // 2 entries, as a chair would get no handle on a lone entry either.
    const meeting = makeMeeting({
      users: { 'github:bob': otherUser },
      chairIds: ['github:bob'],
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'topic', topic: 'First', userId: 'github:bob' },
          q2: { id: 'q2', type: 'topic', topic: 'Second', userId: 'github:bob' },
        },
        ['q1', 'q2'],
      ),
    });
    renderQueue(meeting, chairUser);

    expect(screen.queryByLabelText(/drag to reorder/i)).not.toBeInTheDocument();
  });

  // -- Drag-handle cursor: chair --
  // The cursor reflects the directions the entry may actually move in.

  it('shows ns-resize on a chair drag handle for a middle entry', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'topic', topic: 'First', userId: 'github:bob' },
          q2: { id: 'q2', type: 'topic', topic: 'Middle', userId: 'github:bob' },
          q3: { id: 'q3', type: 'topic', topic: 'Last', userId: 'github:bob' },
        },
        ['q1', 'q2', 'q3'],
      ),
    });
    renderQueue(meeting, chairUser);

    const handle = screen.getByLabelText(/drag to reorder: middle/i);
    expect(handle.className).toMatch(/cursor-ns-resize/);
    expect(handle.className).not.toMatch(/cursor-n-resize\b/);
    expect(handle.className).not.toMatch(/cursor-s-resize\b/);
  });

  it('shows s-resize on a chair drag handle for the top entry', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'topic', topic: 'Top', userId: 'github:bob' },
          q2: { id: 'q2', type: 'topic', topic: 'Bottom', userId: 'github:bob' },
        },
        ['q1', 'q2'],
      ),
    });
    renderQueue(meeting, chairUser);

    const handle = screen.getByLabelText(/drag to reorder: top/i);
    expect(handle.className).toMatch(/cursor-s-resize/);
    expect(handle.className).not.toMatch(/cursor-ns-resize/);
  });

  it('shows n-resize on a chair drag handle for the bottom entry', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'topic', topic: 'Top', userId: 'github:bob' },
          q2: { id: 'q2', type: 'topic', topic: 'Bottom', userId: 'github:bob' },
        },
        ['q1', 'q2'],
      ),
    });
    renderQueue(meeting, chairUser);

    const handle = screen.getByLabelText(/drag to reorder: bottom/i);
    expect(handle.className).toMatch(/cursor-n-resize/);
    expect(handle.className).not.toMatch(/cursor-ns-resize/);
  });

  it('hides the chair drag handle on a single-entry queue (no valid moves)', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'Only', userId: 'github:bob' } }, ['q1']),
    });
    renderQueue(meeting, chairUser);

    expect(screen.queryByLabelText(/drag to reorder/i)).not.toBeInTheDocument();
  });

  // -- Drag-handle cursor: non-chair owner --

  it('shows ns-resize on a non-chair drag handle when own is above and something is below', () => {
    // [other, mine, mine, other] — viewer is bob (non-chair). The middle
    // own entry has bob's own entry directly above and an other-user entry
    // below, so it can move both up (within its own block) and down.
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'topic', topic: 'AliceTop', userId: 'github:alice' },
          q2: { id: 'q2', type: 'topic', topic: 'BobOne', userId: 'github:bob' },
          q3: { id: 'q3', type: 'topic', topic: 'BobTwo', userId: 'github:bob' },
          q4: { id: 'q4', type: 'topic', topic: 'AliceBottom', userId: 'github:alice' },
        },
        ['q1', 'q2', 'q3', 'q4'],
      ),
    });
    renderQueue(meeting, otherUser);

    const handle = screen.getByLabelText(/drag to reorder: bobtwo/i);
    expect(handle.className).toMatch(/cursor-ns-resize/);
  });

  it('shows s-resize on a non-chair drag handle when no own is above but something is below', () => {
    // [other, mine, other] — bob's only own entry has alice's entry above
    // (no upward movement allowed) and alice's entry below (can defer).
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'topic', topic: 'AliceTop', userId: 'github:alice' },
          q2: { id: 'q2', type: 'topic', topic: 'BobMid', userId: 'github:bob' },
          q3: { id: 'q3', type: 'topic', topic: 'AliceBottom', userId: 'github:alice' },
        },
        ['q1', 'q2', 'q3'],
      ),
    });
    renderQueue(meeting, otherUser);

    const handle = screen.getByLabelText(/drag to reorder: bobmid/i);
    expect(handle.className).toMatch(/cursor-s-resize/);
    expect(handle.className).not.toMatch(/cursor-ns-resize/);
  });

  it('shows n-resize on a non-chair drag handle when own is above and nothing is below', () => {
    // [mine, mine] at the bottom — bob may move up within his block but
    // there's nothing below to defer to.
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'topic', topic: 'BobOne', userId: 'github:bob' },
          q2: { id: 'q2', type: 'topic', topic: 'BobTwo', userId: 'github:bob' },
        },
        ['q1', 'q2'],
      ),
    });
    renderQueue(meeting, otherUser);

    const handle = screen.getByLabelText(/drag to reorder: bobtwo/i);
    expect(handle.className).toMatch(/cursor-n-resize/);
    expect(handle.className).not.toMatch(/cursor-ns-resize/);
  });

  it('hides the non-chair drag handle when no own is above and nothing is below', () => {
    // [other, mine] — bob's only own entry is at the bottom under alice's.
    // No move is possible, so the handle is hidden entirely.
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'topic', topic: 'AliceTop', userId: 'github:alice' },
          q2: { id: 'q2', type: 'topic', topic: 'BobLast', userId: 'github:bob' },
        },
        ['q1', 'q2'],
      ),
    });
    renderQueue(meeting, otherUser);

    expect(screen.queryByLabelText(/drag to reorder: boblast/i)).not.toBeInTheDocument();
  });

  it('hides the non-chair drag handle when the queue contains only their entry', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'BobOnly', userId: 'github:bob' } }, ['q1']),
    });
    renderQueue(meeting, otherUser);

    expect(screen.queryByLabelText(/drag to reorder/i)).not.toBeInTheDocument();
  });

  // -- Accessibility --

  it('has accessible section headings', () => {
    renderQueue(makeMeeting({ agenda: STARTABLE_AGENDA, current: RUNNING_CURRENT }));
    expect(screen.getByText('Agenda item')).toBeInTheDocument();
    expect(screen.getByText('Speaking')).toBeInTheDocument();
    expect(screen.getByText('Speaker queue')).toBeInTheDocument();
  });

  // -- Why the queue can't be joined --
  //
  // The reason replaces the entry type buttons in the footer, where people
  // look for them, rather than trailing the queue.

  /** The line in the entry buttons' row saying why the queue can't be joined, if any. */
  const blockedNotice = () => screen.getByRole('region', { name: 'Queue entry types' }).querySelector('p');

  // These run against a started meeting: with no agenda item current the
  // no-agenda-item notice takes precedence, so a pre-start fixture would
  // exercise the wrong rule (see the "no current agenda item" tests below).

  const runningCurrent = currentOf({ startedAt: TEST_TIME, agendaItemId: 'item-1' });

  it('says the queue is closed to non-chairs in the entry buttons’ row, not below the queue', () => {
    renderQueue(makeMeeting({ queue: queueOf({}, [], true), current: runningCurrent }), otherUser);
    expect(blockedNotice()).toHaveTextContent('The queue is closed. You can still raise a Point of Order.');
    expect(within(screen.getByRole('region', { name: 'Speaker queue' })).queryByText(/Point of Order/)).toBeNull();
  });

  it('does not show closed message when user is a chair', () => {
    renderQueue(
      makeMeeting({ queue: queueOf({}, [], true), chairIds: ['github:alice'], current: runningCurrent }),
      chairUser,
    );
    expect(screen.queryByText(/queue is closed/i)).not.toBeInTheDocument();
  });

  // -- No current agenda item: nothing to queue --
  //
  // Before the meeting starts and after it concludes there's nothing to
  // discuss, so nobody can join the queue, chairs included, and the chair
  // dock's Queue menu goes. See issue #54.

  it('tells a non-chair what can be added until the meeting starts, superseding the queue-closed notice', () => {
    // Queue closed too, so this also pins the precedence between the two.
    renderQueue(makeMeeting({ queue: queueOf({}, [], true) }), otherUser);
    expect(blockedNotice()).toHaveTextContent(/^Until the meeting starts, you can only raise a Point of Order\.$/);
    expect(screen.queryByText(/queue is closed/i)).not.toBeInTheDocument();
  });

  it('tells a chair the same', () => {
    // Unlike the queue-closed notice, this rule binds chairs, so they see it.
    renderQueue(makeMeeting({ chairIds: ['github:alice'] }), chairUser);
    expect(blockedNotice()).toHaveTextContent(/^Until the meeting starts, you can only raise a Point of Order\.$/);
  });

  it('says what can still be added once the meeting has been advanced past its last item', () => {
    renderQueue(makeMeeting({ current: currentOf({ startedAt: TEST_TIME }) }), otherUser);
    expect(blockedNotice()).toHaveTextContent(/^You can still raise a Point of Order\. Only the chairs will see it\.$/);
  });

  it('shows no notice while an agenda item is current and the queue is open', () => {
    renderQueue(makeMeeting({ current: runningCurrent }), otherUser);
    expect(blockedNotice()).toBeNull();
  });

  it('offers chairs no Queue menu while no agenda item is current', () => {
    renderQueue(makeMeeting({ chairIds: ['github:alice'] }), chairUser);
    expect(screen.queryByRole('button', { name: /^Queue\b/ })).not.toBeInTheDocument();
  });

  it('offers Restore queue to chairs once an agenda item is current', () => {
    renderQueue(makeMeeting({ chairIds: ['github:alice'], current: runningCurrent }), chairUser);
    fireEvent.click(screen.getByRole('button', { name: 'Queue: open' }));
    expectAvailable(screen.getByRole('menuitem', { name: 'Restore queue…' }));
  });

  // -- Premium-tier border --

  it('applies the premium-border class around the row when the entry owner is premium', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': { ...otherUser, isPremium: true } },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: 'item-1', name: 'Item 1', presenterIds: ['github:alice'] }],
      current: currentOf({ agendaItemId: 'item-1' }),
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'Premium pitch', userId: 'github:bob' } }, ['q1']),
    });
    renderQueue(meeting, chairUser);

    // On a wrapper inside the <li>, so its margin stays within the row's
    // measured box (see the layout note in QueuePanel).
    const li = screen.getByText('Premium pitch').closest('li');
    expect(li).not.toBeNull();
    expect(li!.querySelector(':scope > .premium-border')).not.toBeNull();
  });

  it('does not apply the premium-border class when the entry owner is not premium', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: 'item-1', name: 'Item 1', presenterIds: ['github:alice'] }],
      current: currentOf({ agendaItemId: 'item-1' }),
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'Plain pitch', userId: 'github:bob' } }, ['q1']),
    });
    renderQueue(meeting, chairUser);

    const li = screen.getByText('Plain pitch').closest('li');
    expect(li).not.toBeNull();
    expect(li!.querySelector('.premium-border')).toBeNull();
  });

  it('keeps an entry’s menu open, with its focus, as the author is given premium, and as they lose it', () => {
    const meetingWith = (isPremium: boolean) =>
      makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': { ...otherUser, ...(isPremium && { isPremium }) } },
        chairIds: ['github:alice'],
        agenda: [{ kind: 'item', id: 'item-1', name: 'Item 1', presenterIds: ['github:alice'] }],
        current: currentOf({ agendaItemId: 'item-1' }),
        queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'A pitch', userId: 'github:bob' } }, ['q1']),
      });
    const { rerender } = renderQueue(meetingWith(false), chairUser);
    const menu = openEntryMenu('A pitch');
    const edit = within(menu).getByRole('menuitem', { name: 'Edit' });
    expect(edit).toHaveFocus();

    for (const isPremium of [true, false]) {
      rerender(queueTree(meetingWith(isPremium), chairUser));
      expect(document.querySelectorAll('.premium-border')).toHaveLength(isPremium ? 1 : 0);
      expect(menu).toBeVisible();
      expect(edit).toHaveFocus();
    }
  });

  // -- The running poll --

  describe('the running poll', () => {
    const pollStartedAt = (startTime: string): MeetingState =>
      makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherUser },
        chairIds: ['github:alice'],
        agenda: [{ kind: 'item', id: '1', name: 'Item', presenterIds: ['github:alice'] }],
        current: currentOf({ agendaItemId: '1', startedAt: TEST_TIME }),
        poll: {
          options: [
            { id: 'yes', emoji: '👍', label: 'Yes' },
            { id: 'no', emoji: '👎', label: 'No' },
          ],
          reactions: [],
          startTime,
          startChairId: 'github:alice',
          multiSelect: true,
        },
      });

    /** The panel for `meeting`, as Bob sees it. */
    const panel = (meeting: MeetingState) => (
      <TestMeetingProvider meeting={meeting} user={otherUser}>
        <PreferencesProvider>
          <SocketContext value={null}>
            <QueueTab />
          </SocketContext>
        </PreferencesProvider>
      </TestMeetingProvider>
    );

    /** The open poll, which MeetingBody's tests hide and bring back. */
    const pollCard = () => screen.queryByRole('region', { name: 'Active poll' });

    it('stays hidden as the poll changes, and opens again for the next poll', () => {
      const { rerender } = render(panel(pollStartedAt(TEST_TIME)));
      fireEvent.click(within(pollCard()!).getByRole('button', { name: 'Hide' }));

      const voted = pollStartedAt(TEST_TIME);
      voted.poll!.reactions = [{ optionId: 'yes', userId: 'github:alice' }];
      rerender(panel(voted));
      expect(pollCard()).not.toBeInTheDocument();

      rerender(panel(pollStartedAt('2026-01-01T00:05:00.000Z')));
      expect(pollCard()).toBeInTheDocument();
    });

    it('shows no bar while no poll runs', () => {
      const meeting = pollStartedAt(TEST_TIME);
      delete meeting.poll;
      render(panel(meeting));
      expect(screen.queryByRole('button', { name: 'Vote' })).toBeNull();
      expect(screen.queryByRole('region', { name: 'Poll' })).toBeNull();
    });
  });

  // -- Poll requests --

  describe('poll requests', () => {
    const runningWithItem = (overrides: Partial<MeetingState> = {}): MeetingState =>
      makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherUser },
        chairIds: ['github:alice'],
        agenda: [{ kind: 'item', id: '1', name: 'Item', presenterIds: ['github:alice'] }],
        current: currentOf({ agendaItemId: '1', startedAt: TEST_TIME }),
        ...overrides,
      });

    const requestFrom = (id: string, requesterId: UserKey, topic?: string): PollRequest => ({
      id,
      requesterId,
      ...(topic ? { topic } : {}),
      multiSelect: true,
      options: [
        { id: `${id}-a`, emoji: '👍', label: 'Yes' },
        { id: `${id}-b`, emoji: '👎', label: 'No' },
      ],
      requestedAt: TEST_TIME,
    });

    it('shows "Request poll" (not "Create poll") to non-chairs while an item is current and no poll runs', () => {
      renderQueue(runningWithItem(), otherUser);
      expect(screen.getByRole('button', { name: 'Request poll' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Create poll' })).not.toBeInTheDocument();
    });

    it('shows "Create poll" (not "Request poll") to chairs', () => {
      renderQueue(runningWithItem(), chairUser);
      expect(screen.getByRole('button', { name: 'Create poll' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Request poll' })).not.toBeInTheDocument();
    });

    it('leaves "Request poll" out while no item is current', () => {
      renderQueue(runningWithItem({ current: currentOf() }), otherUser);
      expect(screen.queryByRole('button', { name: 'Request poll' })).not.toBeInTheDocument();
    });

    it('keeps the request form open, saying why it can’t be sent, if the queue closes meanwhile', async () => {
      const emit = vi.fn();
      const socket = answeringSocket(emit);
      const { rerender } = renderQueue(runningWithItem(), otherUser, socket);
      fireEvent.click(screen.getByRole('button', { name: 'Request poll' }));
      const topic = await screen.findByLabelText('Poll topic');
      fireEvent.change(topic, { target: { value: 'Ship it?' } });

      const closed = { entries: {}, orderedIds: [], closed: true };
      rerender(queueTree(runningWithItem({ queue: closed }), otherUser, socket));
      const form = screen.getByRole('dialog', { name: 'Request poll' });
      expect(within(form).getByText('The queue is closed.')).toBeInTheDocument();
      const send = within(form).getByRole('button', { name: 'Request poll' });
      expectUnavailable(send, 'The queue is closed.');
      fireEvent.click(send);
      expect(emit).not.toHaveBeenCalledWith('poll:request', expect.anything());
      expect(topic).toHaveValue('Ship it?');

      rerender(queueTree(runningWithItem(), otherUser, socket));
      fireEvent.click(within(form).getByRole('button', { name: 'Request poll' }));
      expect(emit).toHaveBeenCalledWith('poll:request', expect.objectContaining({ topic: 'Ship it?' }));
    });

    it('lists every pending request for chairs, each with its own Review and Dismiss', () => {
      const emit = vi.fn();
      const socket = answeringSocket(emit);
      const meeting = runningWithItem({
        pollRequests: [requestFrom('r1', 'github:bob', 'Ship it?'), requestFrom('r2', 'github:alice')],
      });
      renderQueue(meeting, chairUser, socket);

      const region = screen.getByRole('region', { name: 'Poll requests' });
      const [bobs, alices] = within(region).getAllByRole('listitem');
      expect(within(bobs).getByText('Ship it?')).toBeInTheDocument();
      expect(within(bobs).getByText('Bob')).toBeInTheDocument();
      expect(within(alices).getByText('No topic')).toBeInTheDocument();
      // The option emoji strip carries the labels for assistive tech.
      expect(within(region).getAllByLabelText(/2 options: Yes, No/)).toHaveLength(2);

      // Each request's buttons are named for what they do, and described by
      // whose request it is and its topic, which tell the rows apart.
      for (const [item, description] of [
        [bobs, 'Bob (Corp) Ship it?'],
        [alices, 'Alice (ACME) No topic'],
      ] as const) {
        expect(within(item).getByRole('button', { name: 'Review' })).toHaveAccessibleDescription(description);
        expect(within(item).getByRole('button', { name: 'Dismiss' })).toHaveAccessibleDescription(description);
      }
      expect(within(region).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
      expect(within(region).queryByRole('button', { name: 'Withdraw' })).not.toBeInTheDocument();
      // No inline Approve — approval happens in the review dialog after
      // the chair has seen the full proposal.
      expect(screen.queryByRole('button', { name: /Approve/ })).not.toBeInTheDocument();

      fireEvent.click(within(alices).getByRole('button', { name: 'Dismiss' }));
      expect(emit).toHaveBeenCalledWith('poll:dismissRequest', { id: 'r2' });
    });

    it('Review opens the review dialog for that request', () => {
      const meeting = runningWithItem({ pollRequests: [requestFrom('r1', 'github:bob', 'Ship it?')] });
      const { container } = renderQueue(meeting, chairUser);

      const dialog = container.querySelector('dialog[aria-label="Review poll request"]')!;
      expect(dialog).not.toBeNull();
      // Nothing rendered inside until opened (content is gated + lazy).
      expect(dialog.textContent).toBe('');

      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      // The native dialog is now open; its (lazy) contents start mounting.
      expect(dialog).toHaveAttribute('open');
    });

    // The form's first control is the topic, where a stray Enter would start the
    // poll, so the dialogs open on their titles, as the PRD's Dialogs section says.
    it('opens the review dialog with its title focused', async () => {
      const meeting = runningWithItem({ pollRequests: [requestFrom('r1', 'github:bob', 'Ship it?')] });
      renderQueue(meeting, chairUser);

      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      expect(await screen.findByRole('heading', { name: 'Review poll request' })).toHaveFocus();
    });

    it('opens Create poll with its title focused', async () => {
      renderQueue(runningWithItem(), chairUser);

      fireEvent.click(screen.getByRole('button', { name: 'Create poll' }));
      expect(await screen.findByRole('heading', { name: 'Create poll' })).toHaveFocus();
    });

    it('opens Request poll with its title focused', async () => {
      renderQueue(runningWithItem(), otherUser);

      fireEvent.click(screen.getByRole('button', { name: 'Request poll' }));
      expect(await screen.findByRole('heading', { name: 'Request poll' })).toHaveFocus();
    });

    it('shows a participant only their own request, with Edit and Withdraw', () => {
      const emit = vi.fn();
      const socket = answeringSocket(emit);
      const meeting = runningWithItem({
        pollRequests: [requestFrom('r1', 'github:bob', 'Mine'), requestFrom('r2', 'github:alice', 'Not mine')],
      });
      const { container } = renderQueue(meeting, otherUser, socket);

      const region = screen.getByRole('region', { name: 'Poll requests' });
      expect(within(region).getByText('Mine')).toBeInTheDocument();
      expect(screen.queryByText('Not mine')).not.toBeInTheDocument();
      expect(within(region).queryByRole('button', { name: 'Review' })).not.toBeInTheDocument();
      expect(within(region).queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();

      fireEvent.click(within(region).getByRole('button', { name: 'Withdraw' }));
      expect(emit).toHaveBeenCalledWith('poll:dismissRequest', { id: 'r1' });

      const dialog = container.querySelector('dialog[aria-label="Edit poll request"]');
      expect(dialog).not.toHaveAttribute('open');
      fireEvent.click(within(region).getByRole('button', { name: 'Edit' }));
      expect(dialog).toHaveAttribute('open');
    });

    it('greys out Dismiss for a beat after another user changes the request list', () => {
      vi.useFakeTimers();
      try {
        const emit = vi.fn();
        const socket = answeringSocket(emit);
        const { rerender } = render(
          <TestMeetingProvider
            meeting={runningWithItem({ pollRequests: [requestFrom('r1', 'github:bob', 'One')] })}
            user={chairUser}
          >
            <PreferencesProvider>
              <SocketContext value={socket}>
                <QueueTab />
              </SocketContext>
            </PreferencesProvider>
          </TestMeetingProvider>,
        );
        expectAvailable(screen.getByRole('button', { name: 'Dismiss' }));

        // Another participant's request arrives → cooldown.
        rerender(
          <TestMeetingProvider
            meeting={runningWithItem({
              pollRequests: [requestFrom('r1', 'github:bob', 'One'), requestFrom('r2', 'github:carol', 'Two')],
            })}
            user={chairUser}
          >
            <PreferencesProvider>
              <SocketContext value={socket}>
                <QueueTab />
              </SocketContext>
            </PreferencesProvider>
          </TestMeetingProvider>,
        );
        const dismisses = screen.getAllByRole('button', { name: 'Dismiss' });
        for (const b of dismisses) {
          expectUnavailable(b, expect.stringMatching(/just changed/i));
        }
        fireEvent.click(dismisses[0]);
        expect(emit).not.toHaveBeenCalled();

        act(() => {
          vi.advanceTimersByTime(2000);
        });
        expectAvailable(dismisses[0]);
        fireEvent.click(dismisses[0]);
        expect(emit).toHaveBeenCalledWith('poll:dismissRequest', { id: 'r1' });
        // …and a rapid second click is debounced.
        fireEvent.click(dismisses[1]);
        expect(emit).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the review dialog open on a revision and closes it when the request is gone', () => {
      const scene = (requests: PollRequest[]) => (
        <TestMeetingProvider meeting={runningWithItem({ pollRequests: requests })} user={chairUser}>
          <PreferencesProvider>
            <SocketContext value={null}>
              <QueueTab />
            </SocketContext>
          </PreferencesProvider>
        </TestMeetingProvider>
      );
      const { container, rerender } = render(scene([requestFrom('r1', 'github:bob', 'Original')]));
      const dialog = container.querySelector('dialog[aria-label="Review poll request"]')!;
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      expect(dialog).toHaveAttribute('open');

      // Bob revises: r1 is replaced by r2. The dialog stays open (the
      // chair is offered the revision rather than having it swapped in).
      rerender(scene([requestFrom('r2', 'github:bob', 'Revised')]));
      expect(dialog).toHaveAttribute('open');

      // Another chair dismisses r2 → nothing of Bob's remains → closes.
      // Browsers say so in an event a moment later, held back here.
      container.addEventListener('close', (e) => e.stopPropagation(), { capture: true });
      rerender(scene([]));
      expect(dialog).not.toHaveAttribute('open');

      // Bob had already pressed Update request. As nothing of his remained,
      // that is a new request, rather than a revision of r2.
      rerender(scene([requestFrom('r3', 'github:bob', 'Another')]));
      expect(dialog).not.toHaveAttribute('open');
    });

    /**
     * A chair's Queue tab with one entry of Bob's, re-renderable with a
     * different set of pending poll requests to drive the interaction lock.
     */
    const lockScene = (socket: TypedSocket, pollRequests?: ReturnType<typeof requestFrom>[]) => (
      <TestMeetingProvider
        meeting={runningWithItem({
          queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'Mine', userId: 'github:bob' } }, ['q1']),
          ...(pollRequests ? { pollRequests } : {}),
        })}
        user={chairUser}
      >
        <PreferencesProvider>
          <SocketContext value={socket}>
            <QueueTab />
          </SocketContext>
        </PreferencesProvider>
      </TestMeetingProvider>
    );

    it('locks every interactive element on the Queue tab while the Poll requests section shifts the layout', () => {
      vi.useFakeTimers();
      try {
        const emit = vi.fn();
        const socket = answeringSocket(emit);
        const { rerender, container } = render(lockScene(socket));
        const panel = screen.getByRole('tabpanel', { name: 'Queue' });
        expect(panel).not.toHaveAttribute('data-interaction-locked');
        const advanceDialog = container.querySelector('dialog[aria-label="Confirm agenda advancement"]');
        const pollDialog = container.querySelector('dialog[aria-label="Create poll"]');
        const reviewDialog = container.querySelector('dialog[aria-label="Review poll request"]');

        // A participant's request arrives: the section appears above the
        // queue, and the panel is locked.
        rerender(lockScene(socket, [requestFrom('r1', 'github:carol', 'Temp check')]));
        expect(screen.getByText('Temp check')).toBeInTheDocument();
        expect(panel).toHaveAttribute('data-interaction-locked');

        // One lock for everything on the tab, the footer's chair dock
        // included, even though the dock itself stays put while the layout
        // above it shifts. Each control sits inside a locked element, the
        // panel or the footer, which is also what the dimming CSS keys on.
        const dock = screen.getByRole('region', { name: 'Chair controls' });
        const dockControls = ['Next speaker', 'Conclude meeting', 'Create poll', 'Queue: open'].map((name) =>
          within(dock).getByRole('button', { name }),
        );
        for (const control of dockControls) {
          expect(control.closest('[data-interaction-locked]')).not.toBeNull();
          fireEvent.click(control);
        }
        fireEvent.click(screen.getByRole('button', { name: 'Actions for: Mine' }));
        // Review is held too, and with it the rest of its row, which it covers.
        fireEvent.click(screen.getByRole('button', { name: 'Review' }));
        expect(emit).not.toHaveBeenCalled();
        expect(advanceDialog).not.toHaveAttribute('open');
        expect(pollDialog).not.toHaveAttribute('open');
        expect(reviewDialog).not.toHaveAttribute('open');
        // Neither the entry's menu nor the dock's Queue menu opened.
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();

        act(() => {
          vi.advanceTimersByTime(2000);
        });
        expect(panel).not.toHaveAttribute('data-interaction-locked');
        fireEvent.click(within(openEntryMenu('Mine')).getByRole('menuitem', { name: 'Delete…' }));
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
        expect(emit).toHaveBeenCalledWith('queue:remove', { id: 'q1' });
        const [nextSpeaker, conclude, createPoll, queueMenu] = dockControls;
        fireEvent.click(nextSpeaker);
        expect(emit).toHaveBeenCalledWith('queue:next', { currentSpeakerEntryId: null });
        fireEvent.click(conclude);
        expect(advanceDialog).toHaveAttribute('open');
        fireEvent.click(createPoll);
        expect(pollDialog).toHaveAttribute('open');
        fireEvent.click(queueMenu);
        expect(screen.getByRole('menu', { name: 'Queue' })).toBeInTheDocument();
      } finally {
        vi.useRealTimers();
      }
    });

    it("holds the dock's Queue menu items while locked, even when the menu was already open", () => {
      vi.useFakeTimers();
      const writeText = vi.fn(() => Promise.resolve());
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
      try {
        const emit = vi.fn();
        const socket = answeringSocket(emit);
        const { rerender } = render(lockScene(socket));
        fireEvent.click(screen.getByRole('button', { name: 'Queue: open' }));
        const menu = screen.getByRole('menu', { name: 'Queue' });

        rerender(lockScene(socket, [requestFrom('r1', 'github:carol', 'Temp check')]));
        const panel = screen.getByRole('tabpanel', { name: 'Queue' });
        expect(panel).toHaveAttribute('data-interaction-locked');

        for (const name of ['Close queue', 'Copy queue', 'Restore queue…']) {
          const item = within(menu).getByRole('menuitem', { name });
          expect(item.closest('[data-interaction-locked]')).not.toBeNull();
          fireEvent.click(item);
        }
        expect(emit).not.toHaveBeenCalled();
        expect(writeText).not.toHaveBeenCalled();
        expect(screen.queryByLabelText(/Queue entries/)).not.toBeInTheDocument();

        act(() => {
          vi.advanceTimersByTime(2000);
        });
        fireEvent.click(within(menu).getByRole('menuitem', { name: 'Close queue' }));
        expect(emit).toHaveBeenCalledWith('queue:setClosed', { closed: true });
      } finally {
        vi.useRealTimers();
      }
    });

    it('renders no Poll requests section when a participant has no request of their own', () => {
      const meeting = runningWithItem({ pollRequests: [requestFrom('r2', 'github:alice', 'Not mine')] });
      renderQueue(meeting, otherUser);
      expect(screen.queryByRole('region', { name: 'Poll requests' })).not.toBeInTheDocument();
    });

    it('labels the setup dialog "Request poll" for non-chairs and "Create poll" for chairs', () => {
      // jsdom doesn't expose a closed <dialog> through role queries, so
      // read the label attribute directly.
      const { container, unmount } = renderQueue(runningWithItem(), otherUser);
      expect(container.querySelector('dialog[aria-label="Request poll"]')).not.toBeNull();
      expect(container.querySelector('dialog[aria-label="Create poll"]')).toBeNull();
      unmount();

      const chair = renderQueue(runningWithItem(), chairUser);
      expect(chair.container.querySelector('dialog[aria-label="Create poll"]')).not.toBeNull();
      expect(chair.container.querySelector('dialog[aria-label="Request poll"]')).toBeNull();
    });
  });
});

describe('QueuePanel limits', () => {
  const running = currentOf({ startedAt: TEST_TIME, agendaItemId: 'item-1' });

  /** A chair's view of a running meeting whose queue already holds `queued` entries. */
  function chairMeeting(queued = 0) {
    const entries: Record<string, QueueEntry> = {};
    const ids: string[] = [];
    for (let i = 0; i < queued; i++) {
      entries[`q${i}`] = { id: `q${i}`, type: 'topic', topic: `Topic ${i}`, userId: 'github:bob' };
      ids.push(`q${i}`);
    }
    return makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: 'item-1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: 'item-2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      queue: queueOf(entries, ids),
      current: running,
    });
  }

  /**
   * Open Restore queue from the dock's Queue menu, paste `text`, and submit it.
   *
   * The buttons are found by text rather than by role. A role query computes
   * the accessible name of every button on the page, and in jsdom that takes
   * long enough against a queue near its cap to time the test out on CI.
   */
  function restore(text: string) {
    fireEvent.click(screen.getByText('Queue: open'));
    fireEvent.click(screen.getByText('Restore queue…'));
    fireEvent.change(screen.getByRole('textbox', { name: /Queue entries/ }), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Restore queue' }));
  }

  it('restores the whole paste in one queue:restore, closing once the server accepts it', () => {
    const emit = vi.fn();
    const answers: Answer[] = [];
    renderQueue(
      chairMeeting(),
      chairUser,
      answeringSocket(emit, (answer) => answers.push(answer)),
    );

    restore('New Topic: First (Bob)\nNot a queue line\nReply: Second (google:123)\nClarifying Question: Mine');

    expect(emit).toHaveBeenCalledTimes(1);
    const [event, payload] = emit.mock.calls[0];
    expect(event).toBe('queue:restore');
    expect(payload).toEqual({
      entries: [
        { type: 'topic', topic: 'First', asUsername: 'Bob' },
        { type: 'reply', topic: 'Second', asUsername: 'google:123' },
        { type: 'question', topic: 'Mine' },
      ],
    });
    expect(screen.getByLabelText(/Queue entries/)).toBeInTheDocument();

    act(() => answers[0](null, { ok: true }));
    expect(screen.queryByLabelText(/Queue entries/)).not.toBeInTheDocument();
  });

  it('brings back a paste left open as the meeting concluded, with its text, once a new item is current', () => {
    const socket = answeringSocket(vi.fn());
    const { rerender } = renderQueue(chairMeeting(), chairUser, socket);
    fireEvent.click(screen.getByText('Queue: open'));
    fireEvent.click(screen.getByText('Restore queue…'));
    fireEvent.change(screen.getByRole('textbox', { name: /Queue entries/ }), {
      target: { value: 'New Topic: Kept' },
    });

    // With no current item and nobody queued, the Speaker queue section goes.
    rerender(queueTree({ ...chairMeeting(), current: currentOf({ startedAt: TEST_TIME }) }, chairUser, socket));
    expect(screen.queryByText('Speaker queue')).not.toBeInTheDocument();

    rerender(
      queueTree(
        { ...chairMeeting(), current: currentOf({ startedAt: TEST_TIME, agendaItemId: 'item-2' }) },
        chairUser,
        socket,
      ),
    );
    expect(screen.getByRole('textbox', { name: /Queue entries/ })).toHaveValue('New Topic: Kept');
  });

  it('keeps the paste and shows why when the server refuses it', () => {
    const refusal = { ok: false, error: 'This meeting has reached its size limit.' };
    renderQueue(
      chairMeeting(),
      chairUser,
      answeringSocket(vi.fn(), (answer) => answer(null, refusal)),
    );

    restore('New Topic: First (bob)');

    expect(screen.getByRole('alert')).toHaveTextContent('This meeting has reached its size limit.');
    expect(screen.getByLabelText(/Queue entries/)).toHaveValue('New Topic: First (bob)');
  });

  it('restores only as many entries as the queue has room for, saying so', () => {
    const emit = vi.fn();
    renderQueue(chairMeeting(MAX_QUEUE_ENTRIES - 2), chairUser, answeringSocket(emit));

    restore('New Topic: One\nNew Topic: Two\nNew Topic: Three\nNew Topic: Four');

    expect(emit.mock.calls[0][1].entries.map((e: { topic: string }) => e.topic)).toEqual(['One', 'Two']);
    expect(
      screen.getByText('The queue only has room for 2 more entries, so the last 2 weren’t restored.'),
    ).toBeInTheDocument();
  });

  it('refuses a paste too large to send in one message', () => {
    const emit = vi.fn();
    renderQueue(chairMeeting(), chairUser, answeringSocket(emit));

    const line = `New Topic: ${'x'.repeat(MAX_QUEUE_TOPIC_LENGTH - 10)}`;
    restore(Array.from({ length: Math.ceil(MAX_SENT_MESSAGE_BYTES / line.length) }, () => line).join('\n'));

    expect(emit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t restore this much at once.');
  });

  it('caps the topic when editing an entry and the conclusion when advancing', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: 'item-1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: 'item-2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      queue: queueOf({ q1: { id: 'q1', type: 'topic', topic: 'Mine', userId: 'github:alice' } }, ['q1']),
      current: running,
    });
    renderQueue(meeting, chairUser, answeringSocket(vi.fn()));

    fireEvent.click(within(openEntryMenu('Mine')).getByRole('menuitem', { name: 'Edit' }));
    expect(screen.getByLabelText('Topic description')).toHaveAttribute('maxLength', String(MAX_QUEUE_TOPIC_LENGTH));

    fireEvent.click(screen.getByRole('button', { name: 'Next agenda item' }));
    expect(screen.getByLabelText(/Conclusion/)).toHaveAttribute('maxLength', String(MAX_CONCLUSION_LENGTH));
  });
});

describe('QueuePanel zoned date-times', () => {
  const running = currentOf({ startedAt: TEST_TIME, agendaItemId: 'item-1' });

  it('shows date-times in topics in local time and labels entry controls with the plain topic', () => {
    const local = formatLocalDateTime(Date.UTC(2026, 11, 8, 15), { hasSeconds: false });
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: ['github:alice'] }],
      // A second entry gives the first somewhere to move, so it has a drag handle.
      queue: queueOf(
        {
          q1: { id: 'q1', type: 'topic', topic: '**Back** at 2026-12-08T15:00Z', userId: 'github:alice' },
          q2: { id: 'q2', type: 'topic', topic: 'Other', userId: 'github:alice' },
        },
        ['q1', 'q2'],
      ),
      current: running,
    });
    const { container } = renderQueue(meeting, chairUser, answeringSocket(vi.fn()));

    expect(container.querySelector('time[datetime="2026-12-08T15:00:00.000Z"]')?.textContent).toBe(local);
    // Plain text collapses whitespace, including the narrow no-break space
    // some locales put before AM or PM.
    const plainLocal = local.replace(/\s+/g, ' ');
    expect(screen.getByRole('button', { name: `Drag to reorder: Back at ${plainLocal}` })).toBeInTheDocument();

    // The editor still holds the source as typed.
    fireEvent.click(within(openEntryMenu(`Back at ${plainLocal}`)).getByRole('menuitem', { name: 'Edit' }));
    expect(screen.getByLabelText('Topic description')).toHaveValue('**Back** at 2026-12-08T15:00Z');
  });
});

describe('QueuePanel EOM entries', () => {
  const running = currentOf({ startedAt: TEST_TIME, agendaItemId: 'item-1' });
  const eomEntry: QueueEntry = { id: 'q1', type: 'topic', topic: '+1 for Stage 1', eom: true, userId: 'github:bob' };
  const plainEntry: QueueEntry = { id: 'q2', type: 'topic', topic: 'Needs discussion', userId: 'github:bob' };

  /** A chair's view of a running meeting with the given queue and current context. */
  function chairMeeting(entries: QueueEntry[], current: Partial<CurrentContext> = {}) {
    return makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: ['github:alice'] }],
      queue: queueOf(
        Object.fromEntries(entries.map((e) => [e.id, e])),
        entries.map((e) => e.id),
      ),
      current: { ...running, ...current },
    });
  }

  /** Whether `a` comes before `b` in document order. */
  function precedes(a: Element, b: Element): boolean {
    return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  }

  it('shows an EOM pill before the topic of an EOM entry only', () => {
    renderQueue(chairMeeting([eomEntry, plainEntry]), chairUser);

    const pills = screen.getAllByTitle(/end of message/i);
    expect(pills).toHaveLength(1);
    expect(pills[0]).toHaveTextContent('EOM');
    expect(precedes(pills[0], screen.getByText('+1 for Stage 1'))).toBe(true);
  });

  it('shows the EOM pill for an EOM current speaker', () => {
    renderQueue(chairMeeting([], { speaker: { ...speakerOf(eomEntry), eom: true } }), chairUser);

    expect(screen.getByRole('region', { name: 'Message from' })).toContainElement(screen.getByTitle(/end of message/i));
  });

  it('shows the EOM pill for an EOM current topic while someone else is speaking', () => {
    const reply: QueueEntry = { id: 'r1', type: 'reply', topic: 'A reply', userId: 'github:alice' };
    renderQueue(chairMeeting([], { topic: { ...topicOf(eomEntry), eom: true }, speaker: speakerOf(reply) }), chairUser);

    expect(screen.getByRole('region', { name: 'Topic' })).toContainElement(screen.getByTitle(/end of message/i));
  });

  it('pre-fills the editor with the standard marker, so removing it clears EOM', () => {
    const emit = vi.fn();
    const own = { ...eomEntry, userId: 'github:alice' as QueueEntry['userId'] };
    renderQueue(chairMeeting([own]), chairUser, answeringSocket(emit));

    fireEvent.click(within(openEntryMenu('+1 for Stage 1')).getByRole('menuitem', { name: 'Edit' }));
    const input = screen.getByLabelText('Topic description');
    expect(input).toHaveValue('+1 for Stage 1 (EOM)');

    fireEvent.change(input, { target: { value: '+1 for Stage 1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(emit).toHaveBeenCalledWith('queue:edit', { id: 'q1', topic: '+1 for Stage 1' });
  });

  it('writes the standard marker into Copy queue text', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderQueue(chairMeeting([eomEntry, plainEntry]), chairUser);

    fireEvent.click(screen.getByRole('button', { name: 'Queue: open' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy queue' }));
    });

    expect(writeText).toHaveBeenCalledWith('New Topic: +1 for Stage 1 (EOM) (bob)\nNew Topic: Needs discussion (bob)');
  });

  it('asks for something to restore before adding it', () => {
    const emit = vi.fn();
    renderQueue(chairMeeting([]), chairUser, answeringSocket(emit));
    fireEvent.click(screen.getByRole('button', { name: 'Queue: open' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore queue…' }));

    const add = screen.getByRole('button', { name: 'Restore queue' });
    expectUnavailable(add, 'Paste at least 1 entry to add.');
    fireEvent.click(add);
    expect(emit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/Queue entries/), { target: { value: 'New Topic: Agreed' } });
    expectAvailable(add);
  });

  it('does not mistake a trailing EOM marker for the author when restoring', () => {
    const emit = vi.fn();
    renderQueue(chairMeeting([]), chairUser, answeringSocket(emit));

    fireEvent.click(screen.getByRole('button', { name: 'Queue: open' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore queue…' }));
    fireEvent.change(screen.getByLabelText(/Queue entries/), {
      target: {
        value: [
          'New Topic: +1 for Stage 1 (EOM) (bob)',
          'New Topic: I support this. (EOM)',
          'New Topic: Agreed (end of message)',
        ].join('\n'),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Restore queue' }));

    // The marker stays in the topic for the server to turn into the flag.
    expect(emit.mock.calls[0][1]).toEqual({
      entries: [
        { type: 'topic', topic: '+1 for Stage 1 (EOM)', asUsername: 'bob' },
        { type: 'topic', topic: 'I support this. (EOM)' },
        { type: 'topic', topic: 'Agreed (end of message)' },
      ],
    });
  });
});

describe('QueuePanel +1s on EOM entries', () => {
  const running = currentOf({ startedAt: TEST_TIME, agendaItemId: 'item-1' });

  /** A GitHub user whose handle is `login`, named `name`. */
  const person = (login: string, name: string): User => ({
    provider: 'github',
    accountId: login,
    handle: login,
    name,
    organisation: '',
    avatarUrl: `https://github.com/${login}.png?size=80`,
  });
  const people = [
    chairUser,
    otherUser,
    ...['Carol', 'Dave', 'Erin', 'Frank', 'Grace'].map((n) => person(n.toLowerCase(), n)),
  ];
  const key = (login: string) => `github:${login}` as UserKey;

  /** A queued EOM entry of Bob's, +1'd by the given logins. */
  function eomEntry(id: string, supporters: string[] = [], author = 'bob'): QueueEntry {
    return {
      id,
      type: 'topic',
      topic: `Support ${id}`,
      eom: true,
      userId: key(author),
      ...(supporters.length > 0 ? { supporters: supporters.map(key) } : {}),
    };
  }

  /** A running meeting chaired by Alice, with the given queue and current context. */
  function meetingWith(entries: QueueEntry[], current: Partial<CurrentContext> = {}) {
    return makeMeeting({
      users: Object.fromEntries(people.map((u) => [key(u.accountId), u])),
      chairIds: [key('alice')],
      agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: [key('alice')] }],
      queue: queueOf(
        Object.fromEntries(entries.map((e) => [e.id, e])),
        entries.map((e) => e.id),
      ),
      current: { ...running, ...current },
    });
  }

  /** The hover text of each avatar in a +1 stack, in order. */
  const stackTitles = (container: HTMLElement) =>
    within(within(container).getByRole('group', { name: '+1s' }))
      .getAllByRole('img')
      .map((img) => img.getAttribute('title'));

  it("offers an unpressed +1 on an EOM entry nobody has +1'd, which gives one", () => {
    const emit = vi.fn();
    renderQueue(meetingWith([eomEntry('q1')]), chairUser, answeringSocket(emit));

    const button = screen.getByRole('button', { name: '+1 entry: Support q1' });
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('group', { name: '+1s' })).toBeNull();

    fireEvent.click(button);
    expect(emit).toHaveBeenCalledWith('queue:support', { id: 'q1', supported: true });
  });

  it("offers no +1 on an entry that isn't EOM", () => {
    const plain: QueueEntry = { id: 'q1', type: 'topic', topic: 'Needs discussion', userId: key('bob') };
    renderQueue(meetingWith([plain]), chairUser);

    expect(screen.queryByRole('button', { name: /^\+1 entry/ })).toBeNull();
  });

  it("shows the +1s on the viewer's own EOM entry, but offers no +1", () => {
    renderQueue(meetingWith([eomEntry('q1', ['carol'], 'alice')]), chairUser);

    expect(screen.queryByRole('button', { name: /^\+1 entry/ })).toBeNull();
    expect(stackTitles(document.body)).toEqual(['Carol (@carol · github)']);
  });

  it('names each supporter, with the usual label, when their avatar is hovered', () => {
    renderQueue(meetingWith([eomEntry('q1', ['carol', 'dave'])]), chairUser);

    expect(stackTitles(document.body)).toEqual(['Carol (@carol · github)', 'Dave (@dave · github)']);
    expect(screen.getByRole('img', { name: 'Carol' })).toBeTruthy();
  });

  it("draws the viewer's own +1 first and pressed, and withdraws it when pressed", () => {
    const emit = vi.fn();
    renderQueue(meetingWith([eomEntry('q1', ['carol', 'alice'])]), chairUser, answeringSocket(emit));

    const button = screen.getByRole('button', { name: '+1 entry: Support q1' });
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(stackTitles(document.body)).toEqual(['Alice (@alice · github)', 'Carol (@carol · github)']);

    fireEvent.click(button);
    expect(emit).toHaveBeenCalledWith('queue:support', { id: 'q1', supported: false });
  });

  it('shows at most 4 avatars, then how many more, listing everyone when pressed', () => {
    renderQueue(meetingWith([eomEntry('q1', ['carol', 'dave', 'erin', 'frank', 'grace', 'alice'])]), chairUser);

    expect(stackTitles(document.body)).toEqual([
      'Alice (@alice · github)',
      'Carol (@carol · github)',
      'Dave (@dave · github)',
      'Erin (@erin · github)',
    ]);
    fireEvent.click(screen.getByText('and 2 more'));
    const listed = within(screen.getByRole('list', { name: '+1s' })).getAllByRole('listitem');
    expect(listed.map((line) => line.textContent)).toEqual(['Alice (ACME)', 'Carol', 'Dave', 'Erin', 'Frank', 'Grace']);
  });

  it('draws a supporter the meeting has no record of as unknown', () => {
    renderQueue(meetingWith([eomEntry('q1', ['nobody'])]), chairUser);

    expect(stackTitles(document.body)).toEqual(['unknown']);
  });

  it('disables giving a +1 once the meeting holds as many as it can, but not withdrawing one', () => {
    const full = eomEntry('q1');
    full.supporters = [key('alice'), ...Array.from({ length: MAX_SUPPORTERS - 1 }, (_, i) => key(`s${i}`))];
    renderQueue(meetingWith([full, eomEntry('q2')]), chairUser);

    const give = screen.getByRole('button', { name: '+1 entry: Support q2' });
    expectUnavailable(give);
    expect(give.getAttribute('title')).toContain(MAX_SUPPORTERS.toLocaleString('en-US'));
    expectAvailable(screen.getByRole('button', { name: '+1 entry: Support q1' }));
  });

  it("shows the current speaker's +1s, without a +1 button", () => {
    const entry = eomEntry('s1', ['carol']);
    renderQueue(
      meetingWith([], { speaker: { ...speakerOf(entry), eom: true, supporters: entry.supporters } }),
      chairUser,
    );

    const message = screen.getByRole('region', { name: 'Message from' });
    expect(stackTitles(message)).toEqual(['Carol (@carol · github)']);
    expect(within(message).queryByRole('button', { name: /^\+1 entry/ })).toBeNull();
  });

  it("shows the current topic's +1s while someone else is speaking", () => {
    const entry = eomEntry('t1', ['carol']);
    const reply: QueueEntry = { id: 'r1', type: 'reply', topic: 'A reply', userId: key('alice') };
    renderQueue(
      meetingWith([], {
        topic: { ...topicOf(entry), eom: true, supporters: entry.supporters },
        speaker: speakerOf(reply),
      }),
      chairUser,
    );

    expect(stackTitles(screen.getByRole('region', { name: 'Topic' }))).toEqual(['Carol (@carol · github)']);
  });
});

describe('QueuePanel chair dock', () => {
  const running = currentOf({ startedAt: TEST_TIME, agendaItemId: 'item-1' });

  /** A queue entry of Bob's, topic named after its id. */
  const bobsEntry = (id: string): QueueEntry => ({ id, type: 'topic', topic: `Topic ${id}`, userId: 'github:bob' });

  /** A chair's view of a meeting with 2 agenda items, the given queue, and current context. */
  function chairMeeting({
    entries = [],
    current = running,
    closed = false,
    operational,
  }: {
    entries?: QueueEntry[];
    current?: CurrentContext;
    closed?: boolean;
    operational?: Partial<MeetingState['operational']>;
  } = {}): MeetingState {
    return makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: 'item-1', name: 'First', presenterIds: ['github:alice'] },
        { kind: 'item', id: 'item-2', name: 'Second', presenterIds: ['github:alice'] },
      ],
      queue: queueOf(
        Object.fromEntries(entries.map((e) => [e.id, e])),
        entries.map((e) => e.id),
        closed,
      ),
      current,
      ...(operational ? { operational: operational as MeetingState['operational'] } : {}),
    });
  }

  /** The chair's Queue tab for `meeting`, as an element that `rerender` can update. */
  const scene = (meeting: MeetingState, socket: TypedSocket | null = null) => (
    <TestMeetingProvider meeting={meeting} user={chairUser}>
      <PreferencesProvider>
        <SocketContext value={socket}>
          <QueueTab />
        </SocketContext>
      </PreferencesProvider>
    </TestMeetingProvider>
  );

  const dock = () => screen.getByRole('region', { name: 'Chair controls' });
  const nextSpeaker = () => within(dock()).getByRole('button', { name: 'Next speaker' });

  it('is shown to chairs only', () => {
    const { unmount } = renderQueue(chairMeeting(), chairUser);
    expect(dock()).toBeInTheDocument();
    unmount();

    renderQueue(chairMeeting(), otherUser);
    expect(screen.queryByRole('region', { name: 'Chair controls' })).not.toBeInTheDocument();
  });

  it("holds every chair control, leaving none beside the tab's headings", () => {
    renderQueue(chairMeeting({ entries: [bobsEntry('q1')] }), chairUser);

    for (const name of ['Next speaker', 'Next agenda item', 'Create poll', 'Queue: open']) {
      expect(within(dock()).getByRole('button', { name })).toBeInTheDocument();
    }
    expect(within(screen.getByRole('region', { name: 'Agenda item' })).queryByRole('button')).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Speaking' })).queryByRole('button')).toBeNull();
    expect(
      within(screen.getByRole('region', { name: 'Speaker queue' })).queryByRole('button', { name: /Queue$/ }),
    ).toBeNull();
  });

  it('offers only Start meeting before the meeting starts, and goes once it has concluded', () => {
    const { unmount } = renderQueue(chairMeeting({ current: currentOf() }), chairUser);
    expect(within(dock()).getAllByRole('button')).toEqual([
      within(dock()).getByRole('button', { name: 'Start meeting' }),
    ]);
    unmount();

    renderQueue(chairMeeting({ current: currentOf({ startedAt: TEST_TIME }) }), chairUser);
    expect(screen.queryByRole('region', { name: 'Chair controls' })).not.toBeInTheDocument();
  });

  // -- Next speaker --

  it('names who Next speaker will call', () => {
    renderQueue(chairMeeting({ entries: [bobsEntry('q1')] }), chairUser);
    expectAvailable(nextSpeaker());
    expect(nextSpeaker()).toHaveAccessibleDescription('Up next: Bob');
  });

  it('says Next speaker hands the floor back to the presenter when nobody is queued', () => {
    renderQueue(chairMeeting({ current: { ...running, speaker: speakerOf(bobsEntry('s1')) } }), chairUser);
    expectAvailable(nextSpeaker());
    expect(nextSpeaker()).toHaveAccessibleDescription('Back to Alice');
  });

  it('disables Next speaker while nobody is speaking or queued', () => {
    renderQueue(chairMeeting(), chairUser);
    expectUnavailable(nextSpeaker());
    expect(nextSpeaker()).toHaveAccessibleDescription('The queue is empty.');
  });

  it('shows the s shortcut on Next speaker only while keyboard shortcuts are enabled', () => {
    const { unmount } = renderQueue(chairMeeting({ entries: [bobsEntry('q1')] }), chairUser);
    expect(nextSpeaker()).toHaveAttribute('aria-keyshortcuts', 's');
    expect(nextSpeaker().querySelector('kbd')).toHaveTextContent('S');
    unmount();

    localStorage.setItem('tcq-keyboard-shortcuts-enabled', 'false');
    try {
      renderQueue(chairMeeting({ entries: [bobsEntry('q1')] }), chairUser);
      expect(nextSpeaker()).not.toHaveAttribute('aria-keyshortcuts');
      expect(nextSpeaker().querySelector('kbd')).toBeNull();
    } finally {
      localStorage.removeItem('tcq-keyboard-shortcuts-enabled');
    }
  });

  it('disables Next speaker for a beat after the chair uses it', () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    renderQueue(chairMeeting({ entries: [bobsEntry('q1')] }), chairUser, answeringSocket(emit));

    fireEvent.click(nextSpeaker());
    expect(emit).toHaveBeenCalledTimes(1);
    expectUnavailable(nextSpeaker());
    fireEvent.click(nextSpeaker());
    expect(emit).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expectAvailable(nextSpeaker());
  });

  it('disables Next speaker for a beat after another chair advances the speaker', () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const socket = answeringSocket(emit);
    const { rerender } = render(
      scene(chairMeeting({ entries: [bobsEntry('q1'), bobsEntry('q2')], current: { ...running } }), socket),
    );
    expectAvailable(nextSpeaker());

    rerender(
      scene(
        chairMeeting({
          entries: [bobsEntry('q2')],
          current: { ...running, speaker: speakerOf(bobsEntry('q1')) },
          operational: { lastAdvancementBy: 'github:bob' },
        }),
        socket,
      ),
    );
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expectUnavailable(nextSpeaker());
    fireEvent.click(nextSpeaker());
    expect(emit).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expectAvailable(nextSpeaker());
  });

  it('disables Next speaker for a beat when the next-up entry is deleted', () => {
    vi.useFakeTimers();
    const emit = vi.fn();
    const socket = answeringSocket(emit);
    const { rerender } = render(scene(chairMeeting({ entries: [bobsEntry('q1'), bobsEntry('q2')] }), socket));
    expectAvailable(nextSpeaker());

    rerender(scene(chairMeeting({ entries: [bobsEntry('q2')] }), socket));
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expectUnavailable(nextSpeaker());
    fireEvent.click(nextSpeaker());
    expect(emit).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expectAvailable(nextSpeaker());
  });

  // -- Queue menu --

  it('collects Close queue, Copy queue, and Restore queue in a Queue menu', () => {
    renderQueue(chairMeeting({ entries: [bobsEntry('q1')] }), chairUser);
    const trigger = within(dock()).getByRole('button', { name: 'Queue: open' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: 'Queue' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((item) => item.textContent),
    ).toEqual(['Close queue', 'Copy queue', 'Restore queue…']);
    for (const item of within(menu).getAllByRole('menuitem')) expectAvailable(item);
  });

  it('says when the queue is closed, and reopens it from the menu', () => {
    const emit = vi.fn();
    renderQueue(chairMeeting({ closed: true }), chairUser, answeringSocket(emit));
    const trigger = within(dock()).getByRole('button', { name: 'Queue: closed' });

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open queue' }));

    expect(emit).toHaveBeenCalledWith('queue:setClosed', { closed: false });
    expect(screen.queryByRole('menu', { name: 'Queue' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('copies the queue and confirms it above the menu button once the menu has closed', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderQueue(chairMeeting({ entries: [bobsEntry('q1')] }), chairUser);

    fireEvent.click(within(dock()).getByRole('button', { name: 'Queue: open' }));
    await act(async () => {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy queue' }));
    });

    expect(writeText).toHaveBeenCalledWith('New Topic: Topic q1 (bob)');
    expect(screen.queryByRole('menu', { name: 'Queue' })).not.toBeInTheDocument();
    // By text: dnd-kit keeps a live region of its own with the same role.
    expect(screen.getByText('Copied').closest('[popover]')).toHaveAttribute('role', 'status');
  });

  it('opens the restore panel with its textarea focused, and closes it with its own Cancel', () => {
    renderQueue(chairMeeting(), chairUser);

    fireEvent.click(within(dock()).getByRole('button', { name: 'Queue: open' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Restore queue…' }));

    expect(screen.queryByRole('menu', { name: 'Queue' })).not.toBeInTheDocument();
    const textarea = screen.getByLabelText(/Queue entries/);
    expect(textarea).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText(/Queue entries/)).not.toBeInTheDocument();
  });

  it('disables Copy queue while the queue is empty, saying why', () => {
    renderQueue(chairMeeting(), chairUser);

    fireEvent.click(within(dock()).getByRole('button', { name: 'Queue: open' }));
    const item = (name: string) => screen.getByRole('menuitem', { name });
    expectUnavailable(item('Copy queue'), 'The queue is empty.');
    expectAvailable(item('Close queue'));
    expectAvailable(item('Restore queue…'));
  });
});

describe('QueuePanel on a phone', () => {
  let restorePhone: (() => void) | undefined;
  afterEach(() => {
    restorePhone?.();
    restorePhone = undefined;
    vi.unstubAllGlobals();
  });

  const bobsTopic: QueueEntry = { id: 'q1', type: 'topic', topic: 'Bob’s point', userId: 'github:bob' };

  /** A meeting under way, Bob speaking on item 1 with an entry of his queued, and maybe a poll. */
  const running = (overrides: Partial<MeetingState> = {}): MeetingState =>
    makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': otherUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: '1', name: 'Iterator helpers', presenterIds: ['github:alice'] }],
      current: currentOf({
        agendaItemId: '1',
        startedAt: TEST_TIME,
        agendaItemStartTime: TEST_TIME,
        speaker: speakerOf({ ...bobsTopic, id: 's1', topic: 'Opening remarks' }),
      }),
      queue: queueOf({ q1: bobsTopic }, ['q1']),
      ...overrides,
    });

  const runningPoll = {
    options: [
      { id: 'yes', emoji: '👍', label: 'Yes' },
      { id: 'no', emoji: '👎', label: 'No' },
    ],
    reactions: [],
    startTime: TEST_TIME,
    startChairId: 'github:alice' as UserKey,
    multiSelect: true,
  };

  /** The Queue tab for `meeting` as `user` sees it, presented on a projector if `presenting`. */
  const scene = (
    meeting: MeetingState,
    user: User,
    { onAddEntry = vi.fn(), presenting = false }: { onAddEntry?: () => void; presenting?: boolean } = {},
  ) => (
    <TestMeetingProvider meeting={meeting} user={user}>
      <PreferencesProvider>
        <SocketContext value={null}>
          <QueueTab presenting={presenting} onAddEntry={onAddEntry} />
        </SocketContext>
      </PreferencesProvider>
    </TestMeetingProvider>
  );

  const follows = (earlier: Element, later: Element) =>
    Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);

  it('docks the entry buttons at the foot of the tab, between the poll’s bar and the chair dock', () => {
    restorePhone = matchPhone(true);
    render(scene(running({ poll: runningPoll }), chairUser));

    const queue = screen.getByRole('region', { name: 'Speaker queue' });
    const pollBar = screen.getByRole('region', { name: 'Poll' });
    const entries = screen.getByRole('region', { name: 'Queue entry types' });
    const dock = screen.getByRole('region', { name: 'Chair controls' });
    expect(follows(queue, pollBar)).toBe(true);
    expect(follows(pollBar, entries)).toBe(true);
    expect(follows(entries, dock)).toBe(true);
    // Docked: one row, its labels shortened, and no compact dock's Queue menu.
    expect(within(entries).getByRole('button', { name: 'New Topic' })).toHaveTextContent(/^Topic$/);
    expect(within(dock).getByRole('button', { name: /^Chair actions/ })).toBeInTheDocument();
    expect(within(dock).queryByRole('button', { name: 'Queue: open' })).not.toBeInTheDocument();
  });

  it('docks the entry buttons for participants too', () => {
    restorePhone = matchPhone(true);
    render(scene(running(), otherUser));
    const entries = screen.getByRole('region', { name: 'Queue entry types' });
    expect(follows(screen.getByRole('region', { name: 'Speaker queue' }), entries)).toBe(true);
    expect(screen.queryByRole('region', { name: 'Chair controls' })).not.toBeInTheDocument();
  });

  it('leaves the docked entry buttons and the chair dock out of presentation mode', () => {
    restorePhone = matchPhone(true);
    render(scene(running(), chairUser, { presenting: true }));
    expect(screen.queryByRole('region', { name: 'Queue entry types' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Chair controls' })).not.toBeInTheDocument();
  });

  it('docks the entry buttons at the foot on a wider screen too, keeping their full labels and keys', () => {
    render(scene(running(), chairUser));
    const entries = screen.getByRole('region', { name: 'Queue entry types' });
    expect(follows(screen.getByRole('region', { name: 'Speaker queue' }), entries)).toBe(true);
    expect(follows(entries, screen.getByRole('region', { name: 'Chair controls' }))).toBe(true);
    const topic = within(entries).getByRole('button', { name: 'New Topic' });
    expect(topic).toHaveTextContent(/^New Topic/);
    expect(topic.querySelector('kbd')).toHaveTextContent('N');
  });

  it('holds the docked entry buttons with the rest of the tab while the layout shifts', () => {
    vi.useFakeTimers();
    restorePhone = matchPhone(true);
    const onAddEntry = vi.fn();
    const request: PollRequest = {
      id: 'r1',
      requesterId: 'github:bob',
      multiSelect: true,
      options: [
        { id: 'a', emoji: '👍', label: 'Yes' },
        { id: 'b', emoji: '👎', label: 'No' },
      ],
      requestedAt: TEST_TIME,
    };
    const { rerender } = render(scene(running(), chairUser, { onAddEntry }));
    rerender(scene(running({ pollRequests: [request] }), chairUser, { onAddEntry }));

    const panel = screen.getByRole('tabpanel', { name: 'Queue' });
    const topic = screen.getByRole('button', { name: 'New Topic' });
    expect(panel).toHaveAttribute('data-interaction-locked');
    expect(topic.closest('[data-interaction-locked]')).not.toBeNull();
    fireEvent.click(topic);
    expect(onAddEntry).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    fireEvent.click(topic);
    expect(onAddEntry).toHaveBeenCalledWith('topic');
  });

  describe('the now strip', () => {
    /** The IntersectionObserver callbacks made, to report the now card's position with. */
    let callbacks: IntersectionObserverCallback[];

    function stubIntersectionObserver() {
      callbacks = [];
      vi.stubGlobal(
        'IntersectionObserver',
        class {
          constructor(callback: IntersectionObserverCallback) {
            callbacks.push(callback);
          }
          observe() {}
          disconnect() {}
        },
      );
    }

    /** Report the now card as scrolled out of view above, or back in view. */
    function scrollCard(outOfView: boolean) {
      act(() => {
        for (const callback of callbacks) {
          callback(
            [
              {
                isIntersecting: !outOfView,
                boundingClientRect: { bottom: outOfView ? -100 : 300 } as DOMRectReadOnly,
                rootBounds: { top: 0 } as DOMRectReadOnly,
              } as IntersectionObserverEntry,
            ],
            {} as IntersectionObserver,
          );
        }
      });
    }

    const strip = () => document.querySelector('[data-now-strip]');

    it('shows a strip of what is happening now, hidden from assistive technology, once the card scrolls away', () => {
      stubIntersectionObserver();
      restorePhone = matchPhone(true);
      render(scene(running(), otherUser));
      expect(strip()).toBeNull();

      scrollCard(true);
      expect(strip()).toHaveAttribute('aria-hidden', 'true');
      expect(strip()).toHaveTextContent('Bob (Corp)');
      expect(strip()).toHaveTextContent('Opening remarks');
      expect(strip()).toHaveTextContent('Iterator helpers');
      expect(strip()!.querySelector('button, a, [tabindex]')).toBeNull();

      scrollCard(false);
      expect(strip()).toBeNull();
    });

    it('says where the meeting stands while it isn’t running and nobody holds the floor', () => {
      stubIntersectionObserver();
      restorePhone = matchPhone(true);
      const { rerender } = render(scene(makeMeeting({ agenda: STARTABLE_AGENDA }), otherUser));
      scrollCard(true);
      expect(strip()).toHaveTextContent(/^This meeting hasn’t started\.$/);

      rerender(scene(makeMeeting({ current: currentOf({ startedAt: TEST_TIME }) }), otherUser));
      expect(strip()).toHaveTextContent(/^This meeting has concluded\.$/);
    });

    it('is never shown on a wider screen', () => {
      stubIntersectionObserver();
      render(scene(running(), otherUser));
      expect(callbacks).toHaveLength(0);
      expect(strip()).toBeNull();
    });

    it('is never shown in presentation mode', () => {
      stubIntersectionObserver();
      restorePhone = matchPhone(true);
      render(scene(running(), otherUser, { presenting: true }));
      expect(callbacks).toHaveLength(0);
      expect(strip()).toBeNull();
    });
  });
});

/** A queue entry of `user`'s, whose topic is "Topic" and its id. */
const entryOf = (id: string, type: QueueEntryType, user: User, extra: Partial<QueueEntry> = {}): QueueEntry => ({
  id,
  type,
  topic: `Topic ${id}`,
  userId: `github:${user.accountId}` as UserKey,
  ...extra,
});

/** A meeting under way, chaired by Alice, with `entries` queued. */
const meetingOf = (entries: QueueEntry[], current: Partial<CurrentContext> = {}): MeetingState =>
  makeMeeting({
    users: { 'github:alice': chairUser, 'github:bob': otherUser },
    chairIds: ['github:alice'],
    current: { ...RUNNING_CURRENT, ...current },
    queue: queueOf(
      Object.fromEntries(entries.map((entry) => [entry.id, entry])),
      entries.map((entry) => entry.id),
    ),
  });

describe('QueuePanel moving entries', () => {
  const restores: (() => void)[] = [];
  afterEach(() => {
    while (restores.length > 0) restores.pop()!();
  });

  const R1 = entryOf('r1', 'reply', otherUser);
  const R2 = entryOf('r2', 'reply', otherUser);
  const T1 = entryOf('t1', 'topic', otherUser);
  const T2 = entryOf('t2', 'topic', otherUser);
  const T3 = entryOf('t3', 'topic', otherUser);

  const actions = (menu: HTMLElement) =>
    within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent);

  /** The rows of the queue and the headers of its groups, in order, which show a move before the server answers. */
  const shownQueue = () =>
    [...document.querySelectorAll<HTMLElement>('[data-queue-item]')]
      .map(({ dataset }) => (dataset.queueGroup ? `${dataset.queueGroup}: ` : `${dataset.queueItem}, `))
      .join('')
      .slice(0, -2);

  /** Choose `action` from the menu of the entry with `id`. */
  const choose = (id: string, action: string) =>
    fireEvent.click(within(openEntryMenu(`Topic ${id}`)).getByRole('menuitem', { name: action }));

  /** Open the Move dialog for the entry with `id`. */
  function openMove(id: string) {
    choose(id, 'Move to…');
    const dialog = screen.getByRole('dialog', { name: `Move “Topic ${id}”` });
    return {
      dialog,
      position: within(dialog).getByLabelText('Position'),
      move: within(dialog).getByRole('button', { name: 'Move' }),
    };
  }

  describe('the menu', () => {
    it('offers chairs Move to… and both ends of the group, on anyone’s entry', () => {
      renderQueue(meetingOf([R1, T1, T2, T3]), chairUser);
      const menu = openEntryMenu('Topic t2');
      expect(actions(menu)).toEqual([
        'Edit',
        'Move to…',
        'To the top of New Topics',
        'To the bottom of New Topics',
        'Delete…',
      ]);
      expectAvailable(within(menu).getByRole('menuitem', { name: 'To the top of New Topics' }));
      expectAvailable(within(menu).getByRole('menuitem', { name: 'To the bottom of New Topics' }));
    });

    it('disables the end that the entry is already at, saying so', () => {
      renderQueue(meetingOf([R1, T1, T2]), chairUser);
      const top = within(openEntryMenu('Topic t1')).getByRole('menuitem', { name: 'To the top of New Topics' });
      expectUnavailable(top, 'The entry is already at the top of New Topics.');
    });

    it('lets a participant defer their own entry, but not pass anyone else', () => {
      const own = entryOf('own', 'topic', otherUser);
      renderQueue(meetingOf([entryOf('a1', 'topic', chairUser), own, entryOf('a2', 'topic', chairUser)]), otherUser);
      const menu = openEntryMenu('Topic own');
      expect(actions(menu)).toEqual([
        'Edit',
        'Move to…',
        'To the top of New Topics',
        'To the bottom of New Topics',
        'Delete…',
      ]);
      const top = within(menu).getByRole('menuitem', { name: 'To the top of New Topics' });
      expectUnavailable(top, 'You can only move your entry above your own entries.');
      expectAvailable(within(menu).getByRole('menuitem', { name: 'To the bottom of New Topics' }));
    });

    it('leaves the moves out when the entry has nowhere to go', () => {
      renderQueue(meetingOf([T1]), chairUser);
      expect(actions(openEntryMenu('Topic t1'))).toEqual(['Edit', 'Delete…']);
    });

    it('leaves the moves out of a participant’s entry that is last, below someone else’s', () => {
      renderQueue(meetingOf([entryOf('a1', 'topic', chairUser), T1]), otherUser);
      expect(actions(openEntryMenu('Topic t1'))).toEqual(['Edit', 'Delete…']);
    });

    it('lets a chair move an entry still being composed, as well as delete it', () => {
      renderQueue(meetingOf([T1, entryOf('p', 'topic', otherUser, { pending: true })]), chairUser);
      expect(actions(openEntryMenu('New Topic (still being written)'))).toEqual([
        'Move to…',
        'To the top of New Topics',
        'To the bottom of New Topics',
        'Delete…',
      ]);
    });

    it.each([
      ['To the top of New Topics', 'r1', 'reply: r1, topic: t2, t1, t3'],
      ['To the bottom of New Topics', 't3', 'reply: r1, topic: t1, t3, t2'],
    ])('%s moves the entry within its group, keeping its type', (action, afterId, shown) => {
      const emit = vi.fn();
      renderQueue(meetingOf([R1, T1, T2, T3]), chairUser, answeringSocket(emit));
      choose('t2', action);
      expect(emit).toHaveBeenCalledExactlyOnceWith('queue:reorder', { id: 't2', afterId, type: 'topic' });
      expect(shownQueue()).toBe(shown);
    });

    it('moves an entry to the start of the queue when its group is first', () => {
      const emit = vi.fn();
      renderQueue(meetingOf([T1, T2]), chairUser, answeringSocket(emit));
      choose('t2', 'To the top of New Topics');
      expect(emit).toHaveBeenCalledExactlyOnceWith('queue:reorder', { id: 't2', afterId: null, type: 'topic' });
    });
  });

  describe('the Move dialog', () => {
    it('lists every place under its group, starting where the entry is', () => {
      renderQueue(meetingOf([R1, R2, T1, T2]), chairUser);
      const { position } = openMove('t2');
      const groups = within(position).getAllByRole('group');
      expect(groups.map((group) => group.getAttribute('label'))).toEqual(['Replies', 'New Topics']);
      expect(
        groups.map((group) =>
          within(group)
            .getAllByRole('option')
            .map((option) => option.textContent),
        ),
      ).toEqual([
        ['At the top of Replies', 'After 1, “Topic r1”', 'After 2, “Topic r2”'],
        ['At the top of New Topics', 'After 3, “Topic t1”'],
      ]);
      expect(position).toHaveDisplayValue('After 3, “Topic t1”');
    });

    it('says when the place would change the entry’s type, then moves it there as that type', () => {
      const emit = vi.fn();
      renderQueue(meetingOf([R1, R2, T1, T2]), chairUser, answeringSocket(emit));
      const { dialog, position, move } = openMove('t2');
      expect(within(dialog).queryByText(/^Becomes/)).not.toBeInTheDocument();

      fireEvent.change(position, { target: { value: 'r2' } });
      expect(within(dialog).getByText('Becomes a Reply in this position')).toBeInTheDocument();
      expect(position).toHaveAccessibleDescription('Becomes a Reply in this position');

      fireEvent.click(move);
      expect(emit).toHaveBeenCalledExactlyOnceWith('queue:reorder', { id: 't2', afterId: 'r2', type: 'reply' });
      expect(shownQueue()).toBe('reply: r1, r2, t2, topic: t1');
    });

    it('tells the 2 sides of a group header apart', () => {
      const emit = vi.fn();
      renderQueue(meetingOf([R1, T1, T2]), chairUser, answeringSocket(emit));
      const { position, move } = openMove('t2');
      const top = within(position).getByRole('option', { name: 'At the top of New Topics' });
      fireEvent.change(position, { target: { value: (top as HTMLOptionElement).value } });
      fireEvent.click(move);
      // The same place in the order as after the Reply, but still a New Topic.
      expect(emit).toHaveBeenCalledExactlyOnceWith('queue:reorder', { id: 't2', afterId: 'r1', type: 'topic' });
    });

    it('sends nothing when the entry is left where it is', () => {
      const emit = vi.fn();
      renderQueue(meetingOf([T1, T2]), chairUser, answeringSocket(emit));
      fireEvent.click(openMove('t2').move);
      expect(emit).not.toHaveBeenCalled();
    });

    it('chooses the nearest place before the one chosen when that goes', () => {
      const { rerender } = renderQueue(meetingOf([R1, R2, T1, T2]), chairUser);
      const { position } = openMove('t2');
      fireEvent.change(position, { target: { value: 'r2' } });
      rerender(queueTree(meetingOf([R1, T1, T2]), chairUser));
      expect(position).toHaveDisplayValue('After 1, “Topic r1”');
    });

    it('chooses the first place when none before the one chosen remains', () => {
      const { rerender } = renderQueue(meetingOf([R1, T1, T2]), chairUser);
      const { position } = openMove('t2');
      fireEvent.change(position, { target: { value: 'r1' } });
      rerender(queueTree(meetingOf([T1, T2]), chairUser));
      expect(position).toHaveDisplayValue('At the top of New Topics');
    });

    it.each([
      ['leaves the queue', () => meetingOf([R1, T1])],
      ['has nowhere left to go', () => meetingOf([T2])],
    ])('closes when its entry %s', (_when, after) => {
      vi.useFakeTimers();
      const { rerender } = renderQueue(meetingOf([R1, T1, T2]), chairUser);
      openMove('t2');
      rerender(queueTree(after(), chairUser));
      act(() => void vi.advanceTimersByTime(300));
      expect(screen.queryByLabelText('Position')).not.toBeInTheDocument();
    });

    it('never opens for an entry with nowhere to go, even once the queue gives it somewhere', () => {
      // Out of priority order, as a meeting saved before the server kept the
      // order might be.
      const theirs = entryOf('a1', 'topic', chairUser);
      const own = entryOf('b1', 'topic', otherUser);
      const reply = entryOf('a2', 'reply', chairUser);
      const { rerender } = renderQueue(meetingOf([theirs, own, reply]), otherUser);
      choose('b1', 'Move to…');
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      rerender(queueTree(meetingOf([reply, own, theirs]), otherUser));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('holds Move for a beat after the queue advances, saying why', () => {
      vi.useFakeTimers();
      const emit = vi.fn();
      const socket = answeringSocket(emit);
      const { rerender } = renderQueue(meetingOf([R1, T1, T2, T3]), chairUser, socket);
      const { position, move } = openMove('t3');
      fireEvent.change(position, { target: { value: 't1' } });
      expectAvailable(move);

      rerender(queueTree(meetingOf([T1, T2, T3], { speaker: speakerOf(R1) }), chairUser, socket));
      expectUnavailable(move, 'The queue just changed. Try again in a moment.');
      fireEvent.click(move);
      expect(emit).not.toHaveBeenCalled();
      // The place can still be changed while the button is held.
      expect(position).toBeEnabled();

      act(() => void vi.advanceTimersByTime(2000));
      expectAvailable(move);
      expect(move).not.toHaveAttribute('title');
      fireEvent.click(move);
      expect(emit).toHaveBeenCalledExactlyOnceWith('queue:reorder', { id: 't3', afterId: 't1', type: 'topic' });
    });
  });

  describe('the drag handles', () => {
    const handles = () => screen.queryAllByLabelText(/^Drag to reorder: /);

    it('are kept in a wide window', () => {
      renderQueue(meetingOf([T1, T2]), chairUser);
      expect(handles()).toHaveLength(2);
    });

    it.each([
      ['on a phone', () => matchPhone(true)],
      ['on a touch-only device', () => matchMediaQuery(TOUCH_ONLY_MEDIA_QUERY, true)],
    ])('are left out %s, where the menu still moves entries', (_where, match) => {
      restores.push(match());
      const emit = vi.fn();
      renderQueue(meetingOf([T1, T2]), chairUser, answeringSocket(emit));
      expect(handles()).toHaveLength(0);
      const { position, move } = openMove('t1');
      fireEvent.change(position, { target: { value: 't2' } });
      fireEvent.click(move);
      expect(emit).toHaveBeenCalledExactlyOnceWith('queue:reorder', { id: 't1', afterId: 't2', type: 'topic' });
    });
  });
});

describe('QueuePanel deleting entries', () => {
  const THEIRS = entryOf('b1', 'topic', otherUser);
  const OWN = entryOf('a1', 'topic', chairUser);

  /** Choose Delete… from the menu of the entry with the given plain topic, returning the dialog it opens. */
  function openDelete(topic: string): HTMLElement {
    fireEvent.click(within(openEntryMenu(topic)).getByRole('menuitem', { name: 'Delete…' }));
    return screen.getByRole('dialog', { name: 'Delete queue entry' });
  }

  const press = (dialog: HTMLElement, name: string) => fireEvent.click(within(dialog).getByRole('button', { name }));

  it('asks first, and deletes the entry only once that is confirmed', () => {
    const emit = vi.fn();
    renderQueue(meetingOf([THEIRS, OWN]), chairUser, answeringSocket(emit));
    const dialog = openDelete('Topic b1');
    // Where a stray Enter or Space does nothing.
    expect(within(dialog).getByRole('heading', { name: 'Delete queue entry' })).toHaveFocus();
    expect(emit).not.toHaveBeenCalled();

    press(dialog, 'Delete');
    expect(emit).toHaveBeenCalledExactlyOnceWith('queue:remove', { id: 'b1' });
    expect(dialog).not.toHaveAttribute('open');
  });

  it('keeps the entry on Cancel', () => {
    const emit = vi.fn();
    renderQueue(meetingOf([THEIRS]), chairUser, answeringSocket(emit));
    const dialog = openDelete('Topic b1');
    press(dialog, 'Cancel');
    expect(dialog).not.toHaveAttribute('open');
    expect(emit).not.toHaveBeenCalled();
  });

  it.each([
    ['somebody else’s entry, by its author', THEIRS, 'Delete Bob’s entry, “Topic b1”?'],
    ['the viewer’s own entry', OWN, 'Delete your entry, “Topic a1”?'],
    [
      'an entry still being composed, without its placeholder topic',
      { ...THEIRS, pending: true },
      'Delete the entry that Bob is still writing?',
    ],
    [
      'an entry that the viewer is still composing in another window',
      { ...OWN, pending: true },
      'Delete the entry that you’re still writing?',
    ],
    ['a topic without its markdown', { ...THEIRS, topic: 'See [`flat`](https://example.com)' }, 'entry, “See flat”?'],
  ])('names %s', (_what, entry, question) => {
    render(queueTree(meetingOf([entry]), chairUser, null, []));
    fireEvent.click(screen.getByRole('button', { name: /^Actions for: / }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete queue entry' });
    expect(dialog).toHaveTextContent(question);
    expect(dialog).toHaveTextContent('This removes it from the queue for everyone. You can’t undo it.');
    // A link would be where the first Tab goes, in place of Cancel.
    expect(within(dialog).queryByRole('link')).not.toBeInTheDocument();
  });

  it('follows the entry as it changes, so that it always names what it would delete', () => {
    const { rerender } = renderQueue(meetingOf([{ ...THEIRS, pending: true }]), chairUser);
    const dialog = openDelete('New Topic (still being written)');
    rerender(queueTree(meetingOf([{ ...THEIRS, topic: 'Finished' }]), chairUser));
    // As a description, so that screen readers read it out as the dialog opens.
    expect(dialog).toHaveAccessibleDescription(/^Delete Bob’s entry, “Finished”\?/);
  });

  it('closes when its entry leaves the queue, still naming it as it fades, and stays closed if it returns', () => {
    const { rerender } = renderQueue(meetingOf([THEIRS, OWN]), chairUser);
    const dialog = openDelete('Topic b1');

    // Called to speak, as another chair presses Next speaker.
    rerender(queueTree(meetingOf([OWN], { speaker: speakerOf(THEIRS) }), chairUser));
    expect(dialog).not.toHaveAttribute('open');
    expect(dialog).toHaveTextContent('Delete Bob’s entry, “Topic b1”?');

    // Returned to the queue, as that chair undoes it.
    rerender(queueTree(meetingOf([THEIRS, OWN]), chairUser));
    expect(dialog).not.toHaveAttribute('open');
  });

  it('closes when the viewer stops being a chair, unless the entry is their own', () => {
    const demoted = { ...meetingOf([THEIRS, OWN]), chairIds: ['github:bob' as UserKey] };
    const { rerender } = renderQueue(meetingOf([THEIRS, OWN]), chairUser);
    const dialog = openDelete('Topic b1');
    rerender(queueTree(demoted, chairUser));
    expect(dialog).not.toHaveAttribute('open');

    rerender(queueTree(meetingOf([THEIRS, OWN]), chairUser));
    expect(openDelete('Topic a1')).toHaveAttribute('open');
    rerender(queueTree(demoted, chairUser));
    expect(dialog).toHaveAttribute('open');
  });
});
