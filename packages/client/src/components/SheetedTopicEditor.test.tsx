/**
 * The phone's sheet with a queue entry's topic to write in it, in the Queue tab
 * that the entry belongs to. What the editor does wherever it is drawn is tested
 * with the tab (see `QueuePanel.test.tsx`), what the sheet does for the other
 * tabs' editors in `FormSheet.test.tsx`, and what needs a real browser, such as
 * taps outside the sheet, in `e2e/phone-layout.spec.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { AgendaItem, MeetingState, PointOfOrder, QueueEntry, User } from '@tcq/shared';
import { MAX_QUEUE_TOPIC_LENGTH } from '@tcq/shared';
import { MeetingBody } from './MeetingBody.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { DEBOUNCE_MS } from '../hooks/useActionPause.js';
import { SWIPE_THRESHOLD_PX } from '../hooks/useSheetSwipe.js';
import type { Tab } from '../lib/meetingTabs.js';
import { makeMeeting, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { matchPhone } from '../test/matchPhone.js';
import { answeringSocket, type Answer } from '../test/mockSocket.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';

const person = (handle: string, name: string): User => ({
  provider: 'github',
  accountId: handle,
  handle,
  name,
  organisation: '',
  avatarUrl: '',
});
const alice = person('alice', 'Alice');
/** The meeting's chair. */
const bob = person('bob', 'Bob');

/** Alice's new entry, whose topic they have yet to save. */
const NEW_ENTRY: QueueEntry = {
  id: 'new',
  type: 'question',
  topic: 'Clarifying Question',
  userId: 'github:alice',
  pending: true,
};
/** An entry of Alice's that everyone has seen the topic of. */
const SAVED_ENTRY: QueueEntry = { id: 'saved', type: 'reply', topic: 'As saved', userId: 'github:alice' };

/** A meeting chaired by Bob, with `entries` queued, and perhaps `called` on the floor. */
function meetingWith(entries: QueueEntry[], called?: QueueEntry): MeetingState {
  const turn = called && {
    userId: called.userId,
    type: called.type,
    topic: called.topic,
    startTime: '2026-01-01T00:00:00.000Z',
  };
  return makeMeeting({
    users: { 'github:alice': alice, 'github:bob': bob },
    chairIds: ['github:bob'],
    queue: {
      entries: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
      orderedIds: entries.map((entry) => entry.id),
      closed: false,
    },
    current:
      called && turn
        ? {
            ...RUNNING_CURRENT,
            speaker: { ...turn, id: called.id, source: 'queue', ...(called.pending ? { pending: true } : {}) },
            topicSpeakers: [turn],
          }
        : RUNNING_CURRENT,
  });
}

/** Render the meeting's tabs, and return a function that shows it another state of the meeting, or another tab. */
function open(
  meeting: MeetingState,
  {
    user = alice,
    emit = vi.fn(),
    addedHere = undefined as readonly string[] | undefined,
    onSubmission = undefined as ((answer: Answer) => void) | undefined,
  } = {},
) {
  const socket: TypedSocket = answeringSocket(emit, onSubmission);
  const tree = (shown: MeetingState, tab: Tab) => (
    <TestMeetingProvider meeting={shown} user={user} addedHere={addedHere}>
      <PreferencesProvider>
        <SocketContext value={socket}>
          <MeetingBody
            activeTab={tab}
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
  const { rerender } = render(tree(meeting, 'queue'));
  return { emit, show: (next: MeetingState, tab: Tab = 'queue') => rerender(tree(next, tab)) };
}

const sheet = () => screen.getByRole<HTMLDialogElement>('dialog');
const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Topic description' });
const button = (name: string) => within(sheet()).getByRole('button', { name });
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const selection = () => [field().selectionStart, field().selectionEnd];
const expectClosed = () => expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

/** Choose Edit from the menu of the entry with the given topic. */
function edit(topic: string) {
  fireEvent.click(screen.getByRole('button', { name: `Actions for: ${topic}` }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
}

/** Drag the sheet's heading down far enough to count as a swipe. */
function swipeDown() {
  const heading = within(sheet()).getByRole('heading');
  fireEvent.pointerDown(heading, { pointerId: 1, clientY: 600 });
  fireEvent.pointerMove(heading, { pointerId: 1, clientY: 600 + SWIPE_THRESHOLD_PX });
  fireEvent.pointerUp(heading, { pointerId: 1, clientY: 600 + SWIPE_THRESHOLD_PX });
}

describe('the topic sheet, on phones', () => {
  let restorePhone: () => void;
  beforeEach(() => {
    restorePhone = matchPhone(true);
  });
  afterEach(() => {
    restorePhone();
    vi.useRealTimers();
  });

  describe('what it says', () => {
    it('names a new entry’s type, says that it has its place, and has the default topic selected to type over', () => {
      open(meetingWith([NEW_ENTRY]));
      expect(sheet()).toHaveAccessibleName('Clarifying Question');
      expect(within(sheet()).getByRole('heading', { name: 'Clarifying Question' })).toBeInTheDocument();
      expect(field()).toHaveValue('Clarifying Question');
      expect(field()).toHaveFocus();
      expect(selection()).toEqual([0, 'Clarifying Question'.length]);
      expect(field()).toHaveAccessibleDescription('You’re already in the queue');
      expect(field()).toHaveAttribute('maxLength', String(MAX_QUEUE_TOPIC_LENGTH));
    });

    it('says that a saved entry of the viewer’s is being edited', () => {
      open(meetingWith([SAVED_ENTRY]));
      expectClosed();
      edit('As saved');
      expect(sheet()).toHaveAccessibleName('Reply');
      expect(field()).toHaveValue('As saved');
      expect(field()).toHaveAccessibleDescription('Editing your entry');
    });

    it('tells a chair whose entry they are editing', () => {
      open(meetingWith([SAVED_ENTRY]), { user: bob });
      edit('As saved');
      expect(field()).toHaveAccessibleDescription('Editing Alice’s entry');
    });

    it('follows a change to the entry’s type', () => {
      const { show } = open(meetingWith([NEW_ENTRY]));
      type('Could we');
      show(meetingWith([{ ...NEW_ENTRY, type: 'topic' }]));
      expect(sheet()).toHaveAccessibleName('New Topic');
      expect(field()).toHaveValue('Could we');
    });
  });

  it('leaves the entry’s row as everyone else sees it', () => {
    open(meetingWith([NEW_ENTRY, SAVED_ENTRY]));
    // Out of reach of `getByRole`'s default, as a real modal makes it inert.
    const rows = screen.getByRole('list', { name: 'Queued speakers' });
    expect(within(rows).getByRole('status', { name: 'Composing topic' })).toBeInTheDocument();
    expect(within(rows).queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(rows).getByText('As saved')).toBeInTheDocument();
  });

  it('brings the entry’s row, then the now card, into view, to be in sight once the sheet closes', () => {
    const scrolled: (string | null)[] = [];
    // Browsers have begun to return a promise, which mustn't reach React as an effect's cleanup.
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      scrolled.push(this.closest('[data-now-card], [data-queue-item="new"]')?.tagName ?? null);
      return Promise.resolve() as unknown as void;
    });
    onTestFinished(() => scrollIntoView.mockRestore());
    const { show } = open(meetingWith([SAVED_ENTRY, NEW_ENTRY]));
    expect(scrolled).toEqual(['LI']);
    show(meetingWith([SAVED_ENTRY], NEW_ENTRY));
    expect(scrolled).toEqual(['LI', 'DIV']);
    // Checked before the meeting changes again, which would hide a crash (see `TabBoundary`).
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(sheet()).toBeInTheDocument();
  });

  // The author may have the meeting open on a computer too, and be writing there.
  it('isn’t opened for an entry that was added in another window', () => {
    open(meetingWith([SAVED_ENTRY, NEW_ENTRY]), { addedHere: [] });
    expect(screen.getByRole('status', { name: 'Composing topic' })).toBeInTheDocument();
    expectClosed();
    edit(SAVED_ENTRY.topic);
    expect(field()).toHaveValue(SAVED_ENTRY.topic);
  });

  it('isn’t used on wider screens', () => {
    restorePhone();
    open(meetingWith([NEW_ENTRY]));
    expect(field()).toHaveFocus();
    expectClosed();
  });

  describe('saving', () => {
    it.each<[string, () => void]>([
      ['Save', () => fireEvent.click(button('Save'))],
      ['Enter', () => fireEvent.keyDown(field(), { key: 'Enter' })],
    ])('sends the topic on %s, and closes without removing the entry', (_how, save) => {
      const { emit, show } = open(meetingWith([NEW_ENTRY]));
      type('Could we settle');
      save();
      expectClosed();
      show(meetingWith([{ ...SAVED_ENTRY, id: 'new', topic: 'Could we settle' }]));
      expectClosed();
      expect(emit.mock.calls).toEqual([['queue:edit', { id: 'new', topic: 'Could we settle' }]]);
    });

    // Safari has finished composing by the time it reports the Enter that
    // confirms the text, but gives the key the code that marks one in use.
    it.each([
      ['as the specification has it', { isComposing: true }],
      ['as Safari has it', { keyCode: 229 }],
    ])('doesn’t send on the Enter that confirms composed text, %s', (_whose, init) => {
      const { emit } = open(meetingWith([NEW_ENTRY]));
      type('にほんご');
      fireEvent.keyDown(field(), { key: 'Enter', ...init });
      expect(emit).not.toHaveBeenCalled();
      expect(field()).toHaveValue('にほんご');
    });

    it('turns pasted line breaks into spaces, as a topic is 1 line of text', () => {
      open(meetingWith([NEW_ENTRY]));
      type('Could we\r\nsettle\n\nthat\u2028first');
      expect(field()).toHaveValue('Could we settle that first');
    });
  });

  describe('cancelling', () => {
    const WAYS: [string, () => void][] = [
      ['Cancel', () => fireEvent.click(button('Cancel'))],
      ['a swipe down', swipeDown],
      // What Esc, the back gesture, and a tap outside all come to.
      ['the browser closing it', () => act(() => sheet().close())],
    ];

    it.each(WAYS)('takes a new entry out of the queue, once, on %s', (_how, cancel) => {
      const { emit } = open(meetingWith([NEW_ENTRY]));
      type('Could we');
      cancel();
      expectClosed();
      expect(emit.mock.calls).toEqual([['queue:abandon', { id: 'new' }]]);
    });

    it.each(WAYS)('leaves a saved entry as it was on %s', (_how, cancel) => {
      const { emit } = open(meetingWith([SAVED_ENTRY]));
      edit('As saved');
      type('Reworded');
      cancel();
      expectClosed();
      expect(emit).not.toHaveBeenCalled();

      // Opening it again starts from the saved topic, even at once.
      edit('As saved');
      expect(field()).toHaveValue('As saved');
    });

    it.each(WAYS)('leaves someone who has been called the floor, with the default topic, on %s', (_how, cancel) => {
      const { emit, show } = open(meetingWith([NEW_ENTRY]));
      type('Could we');
      show(meetingWith([], NEW_ENTRY));
      cancel();
      expectClosed();
      expect(emit.mock.calls).toEqual([['queue:abandon', { id: 'new' }]]);
    });
  });

  describe('a double tap on an entry button', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    const settle = () => act(() => vi.advanceTimersByTime(DEBOUNCE_MS));
    // A click by a key, or by a script, has a `detail` of 0.
    const tap = (name: string) => fireEvent.click(button(name), { detail: 1 });

    it('can’t press the sheet’s buttons, or close it, with its 2nd tap', () => {
      const { emit } = open(meetingWith([NEW_ENTRY]));
      expect(sheet()).toHaveAttribute('closedby', 'closerequest');
      tap('Cancel');
      tap('Save');
      expect(emit).not.toHaveBeenCalled();

      settle();
      expect(sheet()).toHaveAttribute('closedby', 'any');
      tap('Save');
      expect(emit.mock.calls).toEqual([['queue:edit', { id: 'new', topic: 'Clarifying Question' }]]);
    });

    it('is over once something is typed', () => {
      const { emit } = open(meetingWith([NEW_ENTRY]));
      type('Quick');
      expect(sheet()).toHaveAttribute('closedby', 'any');
      tap('Save');
      expect(emit.mock.calls).toEqual([['queue:edit', { id: 'new', topic: 'Quick' }]]);
    });

    it('doesn’t hold up Enter, which can’t be part of one', () => {
      const { emit } = open(meetingWith([NEW_ENTRY]));
      fireEvent.keyDown(field(), { key: 'Enter' });
      expect(emit.mock.calls).toEqual([['queue:edit', { id: 'new', topic: 'Clarifying Question' }]]);
    });

    it('is guarded against each time the sheet opens', () => {
      open(meetingWith([SAVED_ENTRY]));
      edit('As saved');
      settle();
      tap('Cancel');
      edit('As saved');
      expect(sheet()).toHaveAttribute('closedby', 'closerequest');
    });
  });

  describe('when the entry is called', () => {
    it('stays open, with the text, caret, and focus, and says so', () => {
      const { show } = open(meetingWith([NEW_ENTRY]));
      const [openedSheet, openedField] = [sheet(), field()];
      type('Could we settle');
      field().setSelectionRange(2, 5);
      show(meetingWith([], NEW_ENTRY));

      expect(sheet()).toBe(openedSheet);
      // A new field would cut short a word that was being composed.
      expect(field()).toBe(openedField);
      expect(field()).toHaveValue('Could we settle');
      expect(field()).toHaveFocus();
      expect(selection()).toEqual([2, 5]);
      expect(field()).toHaveAccessibleDescription(
        'You’ve been called. Finish your Clarifying Question here, or just start speaking.',
      );
      const card = within(screen.getByRole('region', { name: /speaking$/i }));
      expect(card.getByRole('status', { name: 'Composing topic' })).toBeInTheDocument();
      expect(card.queryByText(/You’ve been called/)).not.toBeInTheDocument();
    });

    it('closes once the server has accepted a topic sent before the call', () => {
      const answers: Answer[] = [];
      const { emit, show } = open(meetingWith([NEW_ENTRY]), { onSubmission: (answer) => answers.push(answer) });
      type('Could we settle');
      fireEvent.click(button('Save'));
      show(meetingWith([], NEW_ENTRY));
      expect(sheet()).toBeInTheDocument();
      act(() => answers[0](null, { ok: true }));
      expectClosed();
      expect(emit.mock.calls).toEqual([['queue:edit', { id: 'new', topic: 'Could we settle' }]]);
    });

    it('stays open as the call is undone', () => {
      const { show } = open(meetingWith([NEW_ENTRY]));
      type('Could we');
      show(meetingWith([], NEW_ENTRY));
      show(meetingWith([NEW_ENTRY]));
      expect(field()).toHaveValue('Could we');
      expect(field()).toHaveFocus();
      expect(field()).toHaveAccessibleDescription('You’re already in the queue');
    });

    it('comes back when undoing the next call gives the floor back', () => {
      const { show } = open(meetingWith([NEW_ENTRY]));
      type('Could we');
      show(meetingWith([], NEW_ENTRY));
      show(meetingWith([]));
      expectClosed();
      show(meetingWith([], NEW_ENTRY));
      expect(field()).toHaveValue('Could we');
    });

    it('only names the author to a chair who is editing the entry', () => {
      const { show } = open(meetingWith([SAVED_ENTRY]), { user: bob });
      edit('As saved');
      type('Typo fixed');
      show(meetingWith([], SAVED_ENTRY));
      expect(field()).toHaveValue('Typo fixed');
      expect(field()).toHaveAccessibleDescription('Editing Alice’s entry');
    });

    it('leaves the focus alone if it is elsewhere, as in a poll that has opened over the sheet', () => {
      const { show } = open(meetingWith([NEW_ENTRY]));
      type('Could we');
      act(() => field().blur());
      show(meetingWith([], NEW_ENTRY));
      expect(field()).toHaveValue('Could we');
      expect(field()).not.toHaveFocus();
    });
  });

  // As when the author adds an entry on their computer while writing on their phone.
  it('keeps to the entry being written when another wants writing, then turns to that', () => {
    const { emit, show } = open(meetingWith([SAVED_ENTRY]));
    edit('As saved');
    type('Reworded');
    show(meetingWith([NEW_ENTRY, SAVED_ENTRY]));
    expect(field()).toHaveValue('Reworded');
    show(meetingWith([NEW_ENTRY], SAVED_ENTRY));
    expect(field()).toHaveValue('Reworded');

    act(() => sheet().close());
    expect(sheet()).toHaveAttribute('open');
    expect(field()).toHaveValue('Clarifying Question');
    expect(field()).toHaveFocus();
    expect(emit).not.toHaveBeenCalled();
  });

  // An open modal on a hidden tab would leave nothing on the page to press.
  it('waits for a dialog that is already open, such as that for requesting a poll, to close', () => {
    const { show } = open(meetingWith([]));
    fireEvent.click(screen.getByRole('button', { name: 'Request poll' }));
    const request = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Request poll' });

    // As when undoing Next speaker puts a new entry back in the queue.
    show(meetingWith([NEW_ENTRY]));
    expect(screen.getAllByRole('dialog')).toEqual([request]);

    act(() => request.close());
    expect(sheet()).toHaveAccessibleName('Clarifying Question');
    expect(field()).toHaveFocus();
  });

  it('waits, without holding up what is written from that dialog, such as the conclusion of an ending item', () => {
    const entry: QueueEntry = { ...NEW_ENTRY, userId: 'github:bob' };
    const agenda: AgendaItem[] = [{ kind: 'item', id: 'item-1', name: 'Decimal', presenterIds: [] }];
    const { show } = open({ ...meetingWith([]), agenda }, { user: bob });
    fireEvent.click(screen.getByRole('button', { name: 'Chair actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Conclude meeting' }));
    const ending = screen.getByRole<HTMLDialogElement>('dialog', { name: 'Confirm agenda advancement' });
    show({ ...meetingWith([entry]), agenda });
    expect(screen.getAllByRole('dialog')).toEqual([ending]);

    fireEvent.click(within(ending).getByRole('button', { name: 'Add a conclusion' }));
    const conclusion = screen.getByRole('textbox', { name: 'Conclusion' });
    expect(conclusion).toHaveFocus();
    fireEvent.change(conclusion, { target: { value: 'Stage 3' } });
    fireEvent.submit(conclusion.closest('form')!);
    expect(screen.getAllByRole('dialog')).toEqual([ending]);
    expect(ending).toHaveTextContent('Stage 3');

    act(() => ending.close());
    expect(sheet()).toHaveAccessibleName('Clarifying Question');
    expect(field()).toHaveFocus();
  });

  it('closes while another tab is shown, and comes back with what was typed', () => {
    const { emit, show } = open(meetingWith([NEW_ENTRY]));
    type('Could we');
    show(meetingWith([NEW_ENTRY]), 'agenda');
    expect(document.querySelector('dialog[open]')).toBeNull();
    act(() => vi.useFakeTimers());
    show(meetingWith([NEW_ENTRY]));
    expect(field()).toHaveValue('Could we');
    expect(field()).toHaveFocus();
    expect(emit).not.toHaveBeenCalled();
  });

  describe('with a point of order to write too', () => {
    const POINT: PointOfOrder = {
      id: 'p1',
      userId: 'github:alice',
      reason: 'Point of Order',
      raisedAt: '2026-01-01T00:00:00.000Z',
      pending: true,
    };
    const reason = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Reason for your Point of Order' });
    const both = { ...meetingWith([NEW_ENTRY]), pointsOfOrder: [POINT] };

    it('turns to it while the entry’s tab is hidden, then goes back to the entry as it was', () => {
      const { emit, show } = open(meetingWith([NEW_ENTRY]));
      type('Half a que');
      show(meetingWith([NEW_ENTRY]), 'agenda');
      expectClosed();

      show(both, 'agenda');
      expect(sheet()).toHaveAccessibleName('Point of Order');
      fireEvent.change(reason(), { target: { value: 'No sound' } });
      fireEvent.submit(reason().form!);
      expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:edit', { id: 'p1', reason: 'No sound' });
      expectClosed();

      show({ ...both, pointsOfOrder: [{ ...POINT, reason: 'No sound', pending: undefined }] }, 'queue');
      expect(sheet()).toHaveAccessibleName('Clarifying Question');
      expect(field()).toHaveValue('Half a que');
    });

    it('keeps to it as its raiser changes tab, though an entry is waiting on the one they come to', () => {
      const { show } = open(both);
      type('Half a que');
      show(both, 'agenda');
      fireEvent.change(reason(), { target: { value: 'No so' } });
      show(both, 'queue');
      expect(reason()).toHaveValue('No so');
    });
  });

  it('gives way to the editor in the row, and back, as the window is resized', () => {
    const { show } = open(meetingWith([NEW_ENTRY]));
    type('Could we settle');
    field().setSelectionRange(3, 3);

    const resize = (phone: boolean) => {
      restorePhone();
      restorePhone = matchPhone(phone);
      show(meetingWith([{ ...NEW_ENTRY }]));
    };
    resize(false);
    expectClosed();
    expect(within(screen.getByRole('list', { name: 'Queued speakers' })).getByRole('textbox')).toBe(field());
    expect(field()).toHaveValue('Could we settle');
    expect(selection()).toEqual([3, 3]);

    resize(true);
    expect(within(sheet()).getByRole('textbox')).toBe(field());
    expect(field()).toHaveValue('Could we settle');
    expect(selection()).toEqual([3, 3]);
  });

  it('has the entry being typed in, of those open in their rows, once the window narrows', () => {
    restorePhone();
    restorePhone = matchPhone(false);
    const { show } = open(meetingWith([NEW_ENTRY, SAVED_ENTRY]));
    edit('As saved');
    expect(document.activeElement).toHaveValue('As saved');

    restorePhone();
    restorePhone = matchPhone(true);
    show(meetingWith([{ ...NEW_ENTRY }, SAVED_ENTRY]));
    expect(field()).toHaveValue('As saved');
    expect(field()).toHaveFocus();
  });
});
