/**
 * Every form that sends something its user typed keeps it until the server
 * accepts it, so that a refusal, or a lost connection, doesn't throw it away.
 * Each form is put through the same steps here; what else it does is tested
 * with its own component.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { LogEntry, MeetingState, PointOfOrder, PollRequest, User } from '@tcq/shared';
import { asUserKey, userKey } from '@tcq/shared';
import { MeetingBody } from './MeetingBody.js';
import { MeetingTitle } from './MeetingTitle.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { SocketContext } from '../contexts/SocketContext.js';
import type { Tab } from '../lib/meetingTabs.js';
import { makeMeeting as buildMeeting, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { matchPhone } from '../test/matchPhone.js';
import { expectAvailable, expectExplained, expectUnavailable } from '../test/availability.js';
import { answeringSocket, type Answer } from '../test/mockSocket.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';

vi.mock('../contexts/AuthContext.js', () => ({
  useAuth: () => ({ user: null, isAdmin: false, loading: false, mockAuth: true }),
}));

const chair: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: '',
  avatarUrl: '',
};
const participant: User = {
  provider: 'github',
  accountId: 'bob',
  handle: 'bob',
  name: 'Bob',
  organisation: '',
  avatarUrl: '',
};

const pollRequest: PollRequest = {
  id: 'request',
  requesterId: asUserKey('github:bob'),
  topic: 'Temp check',
  multiSelect: true,
  options: [
    { id: 'yes', emoji: '👍', label: 'Yes' },
    { id: 'no', emoji: '👎', label: 'No' },
  ],
  requestedAt: '2026-01-01T00:00:00.000Z',
};

/** A meeting on the first of 2 agenda items, with a session, an entry of the chair's queued, and a poll requested. */
const meeting = buildMeeting(
  {
    agenda: [
      { kind: 'item', id: 'item-1', name: 'First', presenterIds: [] },
      { kind: 'session', id: 'session-1', name: 'Afternoon', capacity: 60 },
      { kind: 'item', id: 'item-2', name: 'Second', presenterIds: [] },
    ],
    current: RUNNING_CURRENT,
    queue: {
      entries: { q1: { id: 'q1', type: 'topic', topic: 'A point', userId: 'github:alice' } },
      orderedIds: ['q1'],
      closed: false,
    },
    pollRequests: [pollRequest],
  },
  { users: { 'github:alice': chair, 'github:bob': participant }, chairIds: ['github:alice'] },
);

/** The meeting's log: an item that finished before the current one. */
const LOG: LogEntry[] = [
  {
    type: 'agenda-item-finished',
    id: 'finished',
    timestamp: '2026-01-01T00:00:00.000Z',
    chairId: 'github:alice',
    itemName: 'Opening',
    duration: 60_000,
    participantIds: [],
    conclusion: 'A mistake',
  },
];

const clickButton = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const chooseAction = (menu: string, action: string) => {
  clickButton(menu);
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
};

interface Form {
  name: string;
  /** Whether it is drawn as on a phone, where it differs. */
  phone?: boolean;
  tab: Tab;
  user?: User;
  meeting?: MeetingState;
  /** Open the form, and fill in whatever else it requires. Awaited, as the Log tab has to load first. */
  open: () => unknown;
  /** The name of the field typed in. */
  field: string;
  /** The button that sends it. */
  submit: string;
  /** The message it sends, with `TYPED` where the field's text goes. */
  sends: [event: string, payload: object];
  /** Why it can't be sent without a connection, if not that it can be saved later. */
  disconnected?: string;
}

const ADD_LATER = 'You’re disconnected. You can add this once the connection is back.';
const SAVE_LATER = 'You’re disconnected. You can save this once the connection is back.';
const DO_LATER = 'You’re disconnected. You can do this once the connection is back.';

/** What is typed in each form. It reads as a queue entry, for the form that takes nothing else. */
const TYPED = 'Reply: What I typed';

/** The chair's point of order. */
const pointOfOrder: PointOfOrder = {
  id: 'p1',
  userId: userKey(chair),
  reason: 'Point of order',
  raisedAt: '2026-01-01T00:00:00.000Z',
};

/** The forms for a queue entry's topic, and the reason for a point of order, which are in a sheet on phones. */
const topicForms: Form[] = [
  {
    name: 'the reason for a new point of order',
    tab: 'queue',
    // Its editor opens by itself, as the server shows it to everyone before it's written.
    meeting: { ...meeting, pointsOfOrder: [{ ...pointOfOrder, pending: true }] },
    open: () => {},
    field: 'Reason for your point of order',
    submit: 'Save',
    sends: ['pointOfOrder:edit', { id: 'p1', reason: TYPED }],
  },
  {
    name: 'the reason for a point of order being edited, above another tab',
    tab: 'agenda',
    meeting: { ...meeting, pointsOfOrder: [pointOfOrder] },
    open: () => clickButton('Edit your point of order'),
    field: 'Reason for your point of order',
    submit: 'Save',
    sends: ['pointOfOrder:edit', { id: 'p1', reason: TYPED }],
  },
  {
    name: 'a queue entry being edited',
    tab: 'queue',
    open: () => chooseAction('Actions for: A point', 'Edit'),
    field: 'Topic description',
    submit: 'Save',
    sends: ['queue:edit', { id: 'q1', topic: TYPED }],
  },
  {
    name: 'a new queue entry',
    tab: 'queue',
    // Its editor opens by itself, as the server adds it before it's written.
    meeting: {
      ...meeting,
      queue: { ...meeting.queue, entries: { q1: { ...meeting.queue.entries.q1, pending: true } } },
    },
    open: () => {},
    field: 'Topic description',
    submit: 'Save',
    sends: ['queue:edit', { id: 'q1', topic: TYPED }],
  },
  {
    name: 'a queue entry that has been called',
    tab: 'queue',
    meeting: {
      ...meeting,
      queue: { ...meeting.queue, entries: {}, orderedIds: [] },
      current: {
        ...meeting.current,
        speaker: {
          id: 'q1',
          userId: userKey(chair),
          type: 'topic',
          topic: 'New topic',
          pending: true,
          source: 'queue',
          startTime: '2026-01-01T00:00:00.000Z',
        },
      },
    },
    open: () => {},
    field: 'Topic description',
    submit: 'Save',
    sends: ['queue:edit', { id: 'q1', topic: TYPED }],
  },
];

/** The forms for the agenda, and for a conclusion in the log, which are in the same sheet. */
const editorForms: Form[] = [
  {
    name: 'a new agenda item',
    tab: 'agenda',
    open: () => clickButton('Add item'),
    field: 'Agenda item name',
    submit: 'Add',
    sends: ['agenda:add', { name: TYPED }],
    disconnected: ADD_LATER,
  },
  {
    name: 'a new session',
    tab: 'agenda',
    open: () => {
      chooseAction('More ways to add', 'Add session');
      fireEvent.change(screen.getByLabelText('Capacity'), { target: { value: '90' } });
    },
    field: 'Session name',
    submit: 'Add',
    sends: ['session:add', { name: TYPED, capacity: 90 }],
    disconnected: ADD_LATER,
  },
  {
    name: 'an agenda item being edited',
    tab: 'agenda',
    open: () => chooseAction('Actions for Second', 'Edit'),
    field: 'Agenda item name',
    submit: 'Save',
    sends: ['agenda:edit', { id: 'item-2', name: TYPED }],
  },
  {
    name: 'a saved queue',
    tab: 'agenda',
    open: () => chooseAction('Actions for Second', 'Add saved queue…'),
    field: 'Queue entries, one per line',
    submit: 'Save',
    sends: ['agenda:setSavedQueue', { id: 'item-2', entries: [{ type: 'reply', topic: 'What I typed' }] }],
  },
  {
    name: 'a session being edited',
    tab: 'agenda',
    open: () => chooseAction('Actions for session Afternoon', 'Edit'),
    field: 'Session name',
    submit: 'Save',
    sends: ['session:edit', { id: 'session-1', name: TYPED }],
  },
  {
    name: 'the prologue',
    tab: 'agenda',
    open: () => clickButton('Add an agenda prologue'),
    field: 'Agenda prologue',
    submit: 'Save',
    sends: ['agenda:setPrologue', { prologue: TYPED }],
  },
  {
    name: 'the epilogue',
    tab: 'agenda',
    open: () => clickButton('Add an agenda epilogue'),
    field: 'Agenda epilogue',
    submit: 'Save',
    sends: ['agenda:setEpilogue', { epilogue: TYPED }],
  },
  {
    name: 'a conclusion being corrected',
    tab: 'log',
    open: async () => fireEvent.click(await screen.findByRole('button', { name: 'Edit conclusion' })),
    field: 'Conclusion',
    submit: 'Save',
    sends: ['conclusion:edit', { finishedId: 'finished', latestId: 'finished', conclusion: TYPED }],
  },
];

const sheetedForms = [...editorForms, ...topicForms];

const forms: Form[] = [
  ...sheetedForms,
  ...sheetedForms.map((form) => ({ ...form, name: `${form.name}, on a phone`, phone: true })),
  {
    name: 'a conclusion',
    tab: 'queue',
    open: () => clickButton('Next agenda item'),
    field: 'Conclusion (optional)',
    submit: 'Advance',
    sends: ['meeting:nextAgendaItem', { currentAgendaItemId: 'item-1', conclusion: TYPED }],
    disconnected: DO_LATER,
  },
  {
    name: 'a new poll',
    tab: 'queue',
    open: () => clickButton('Create poll'),
    field: 'Poll topic',
    submit: 'Create poll',
    sends: ['poll:start', { topic: TYPED }],
    disconnected: DO_LATER,
  },
  {
    name: 'a poll request',
    tab: 'queue',
    user: participant,
    meeting: { ...meeting, pollRequests: undefined },
    open: () => clickButton('Request poll'),
    field: 'Poll topic',
    submit: 'Request poll',
    sends: ['poll:request', { topic: TYPED }],
    disconnected: DO_LATER,
  },
  {
    name: 'a poll request being reviewed',
    tab: 'queue',
    open: () => clickButton('Review'),
    field: 'Poll topic',
    submit: 'Approve and create poll',
    sends: ['poll:approveRequest', { id: 'request', topic: TYPED }],
    disconnected: DO_LATER,
  },
  {
    name: 'the meeting’s title',
    tab: 'queue',
    open: () => clickButton('test-meeting, rename meeting'),
    field: 'Meeting title',
    submit: 'Save',
    sends: ['meeting:setTitle', { title: TYPED }],
  },
];

describe('a form that sends what its user typed', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(LOG)),
    );
    // The poll form ignores a second submission that follows the first too
    // closely. Only the clock is faked, for the tests to step past that.
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  let restorePhone: (() => void) | undefined;
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    restorePhone?.();
    restorePhone = undefined;
  });

  /** Open `form`, and type in it. `answers` holds the server's answer to each submission. */
  async function fillInForm(form: Form) {
    const emit = vi.fn();
    const answers: Answer[] = [];
    if (form.phone) restorePhone = matchPhone(true);
    const socket = answeringSocket(emit, (answer) => answers.push(answer));
    const tree = (connected: boolean) => (
      <TestMeetingProvider meeting={form.meeting ?? meeting} user={form.user ?? chair} connected={connected}>
        <PreferencesProvider>
          <SocketContext value={socket}>
            <MeetingTitle />
            <MeetingBody
              activeTab={form.tab}
              onTabChange={() => {}}
              presenting={false}
              nextSpeaker={{ advance: () => {}, unavailable: undefined, undo: () => {}, offersUndo: false }}
              onAddEntry={() => {}}
              onRaisePointOfOrder={() => {}}
              onSavedTopic={() => {}}
            />
          </SocketContext>
        </PreferencesProvider>
      </TestMeetingProvider>
    );
    const { rerender } = render(tree(true));
    await form.open();
    // The poll form loads when first opened.
    const field = await screen.findByRole('textbox', { name: form.field });
    fireEvent.change(field, { target: { value: TYPED } });
    const container = field.closest('dialog') ?? field.closest('form')!;
    const submitButton = within(container).getByRole('button', { name: form.submit });
    const submit = () => {
      vi.setSystemTime(Date.now() + 1000);
      fireEvent.click(submitButton);
    };
    const findField = () => screen.getByRole('textbox', { name: form.field });
    const setConnected = (connected: boolean) => rerender(tree(connected));
    return { emit, answers, findField, submit, submitButton, setConnected };
  }

  /** Open `form`, type in it, and submit it. */
  async function submitForm(form: Form) {
    const filledIn = await fillInForm(form);
    filledIn.submit();
    return filledIn;
  }

  it.each(forms)('$name: keeps it until the server accepts it', async (form) => {
    const { emit, answers, findField, submit } = await submitForm(form);
    const [event, payload] = form.sends;
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(event, expect.objectContaining(payload));

    // Still there while the server decides, and sent only once.
    expect(findField()).toHaveValue(TYPED);
    submit();
    expect(emit).toHaveBeenCalledTimes(1);

    // Refused: still there, with the reason, which is in the form's dialog
    // if it has one, as nothing outside an open modal can be read or used.
    act(() => answers[0](null, { ok: false, error: 'Refused for a reason' }));
    expect(findField()).toHaveValue(TYPED);
    const reason = screen.getByRole('alert');
    expect(reason).toHaveTextContent('Refused for a reason');
    expect(reason.closest('dialog')).toBe(findField().closest('dialog'));

    // Sent again, and accepted.
    submit();
    expect(emit).toHaveBeenCalledTimes(2);
    act(() => answers[1](null, { ok: true }));
    await waitFor(() => expect(screen.queryByRole('textbox', { name: form.field })).not.toBeInTheDocument());
  });

  it.each(forms)('$name: keeps it if the server never answers', async (form) => {
    const { answers, findField } = await submitForm(form);
    act(() => answers[0](new Error('socket has been disconnected')));
    expect(findField()).toHaveValue(TYPED);
    expect(screen.getByRole('alert')).toHaveTextContent(/didn’t answer/);
  });

  it.each(forms)('$name: says why it can’t be sent without a connection, and keeps it', async (form) => {
    const { emit, findField, submit, submitButton, setConnected } = await fillInForm(form);
    setConnected(false);
    const reason = form.disconnected ?? SAVE_LATER;
    expectUnavailable(submitButton, reason);
    submit();
    expectExplained(reason);
    expect(emit).not.toHaveBeenCalled();
    expect(findField()).toHaveValue(TYPED);

    // Nothing was waiting for the connection, and it can now be sent.
    setConnected(true);
    expect(emit).not.toHaveBeenCalled();
    expectAvailable(submitButton);
    submit();
    expect(emit).toHaveBeenCalledExactlyOnceWith(form.sends[0], expect.objectContaining(form.sends[1]));
  });

  it.each(forms.filter(({ field }) => ['Conclusion (optional)', 'Conclusion', 'Agenda prologue'].includes(field)))(
    '$name: says why when it is sent with Ctrl+Enter too',
    async (form) => {
      const { emit, findField, setConnected } = await fillInForm(form);
      setConnected(false);
      fireEvent.keyDown(findField(), { key: 'Enter', ctrlKey: true });
      expectExplained(form.disconnected ?? SAVE_LATER);
      expect(emit).not.toHaveBeenCalled();

      setConnected(true);
      fireEvent.keyDown(findField(), { key: 'Enter', ctrlKey: true });
      expect(emit).toHaveBeenCalledExactlyOnceWith(form.sends[0], expect.objectContaining(form.sends[1]));
    },
  );
});
