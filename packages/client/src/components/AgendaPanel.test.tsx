import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished, type Mock } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import type {
  AgendaDocumentEntry,
  AgendaEntry,
  AgendaItem,
  MeetingState,
  SavedQueueEntry,
  Session,
  User,
} from '@tcq/shared';
import {
  MS_PER_MINUTE,
  MAX_AGENDA_ENTRIES,
  MAX_AGENDA_FILE_BYTES,
  MAX_AGENDA_ITEM_NAME_LENGTH,
  MAX_CHAIRS,
  MAX_IMPORT_URL_LENGTH,
  MAX_PROLOGUE_EPILOGUE_LENGTH,
  MAX_QUEUE_ENTRIES,
  MAX_QUEUE_TOPIC_LENGTH,
  MAX_SESSION_NAME_LENGTH,
  MAX_USER_HANDLE_LENGTH,
} from '@tcq/shared';
import { AgendaPanel } from './AgendaPanel.js';
import { CONTENTS_MEDIA_QUERY } from './ContentsList.js';
import { MeetingTab } from './MeetingTab.js';
import { TOUCH_ONLY_MEDIA_QUERY } from '../hooks/useDragHandles.js';
import { formatClockTime, formatLocalDateTime } from '../lib/timeFormat.js';
import { TabScroller, fakeReading } from '../test/fakeReading.js';
import { answeringSocket } from '../test/mockSocket.js';
import { countReads } from '../test/countReads.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { RUNNING_CURRENT, makeMeeting as buildMeeting, pausedAfter } from '../test/makeMeeting.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { matchMediaQuery } from '../test/matchMediaQuery.js';
import { matchPhone } from '../test/matchPhone.js';
import { expectAvailable, expectExplained, expectUnavailable } from '../test/availability.js';

// Mock useAuth so we can control isAdmin flag
let mockAuthState = {
  user: null as User | null,
  isAdmin: false,
  loading: false,
  mockAuth: false,
  switchUser: async () => {},
};
vi.mock('../contexts/AuthContext.js', () => ({
  useAuth: () => mockAuthState,
}));

/** Create a minimal meeting state for testing. */
function makeMeeting(overrides?: Partial<MeetingState>): MeetingState {
  return buildMeeting(overrides);
}

const chairUser: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};

/** Render the AgendaPanel with meeting context and optional socket. */
function renderAgenda(
  meeting: MeetingState,
  user: User | null = null,
  socket: TypedSocket | null = null,
  loggedItemIds?: ReadonlySet<string>,
) {
  return render(
    <TestMeetingProvider meeting={meeting} user={user}>
      <SocketContext value={socket}>
        <AgendaPanel loggedItemIds={loggedItemIds} />
      </SocketContext>
    </TestMeetingProvider>,
    // As in the page, and for any render that replaces this one too.
    { wrapper: TabScroller },
  );
}

/** Choose `action` from the menu whose trigger is labelled `menuLabel`. */
function chooseMenuAction(menuLabel: string, action: string) {
  fireEvent.click(screen.getByRole('button', { name: menuLabel }));
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
}

/** Choose `action` from the ⋯ menu of the agenda item named `rowName`. */
function chooseRowAction(rowName: string, action: string) {
  chooseMenuAction(`Actions for ${rowName}`, action);
}

/** The actions offered by the menu whose trigger is labelled `menuLabel`. */
function menuActions(menuLabel: string): string[] {
  fireEvent.click(screen.getByRole('button', { name: menuLabel }));
  const items = screen.getAllByRole('menuitem');
  fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
  return items.map((item) => item.textContent ?? '');
}

/** Choose `action` from the menu of further ways to add to the agenda, beside Add item. */
function chooseAddAction(action: string) {
  chooseMenuAction('More ways to add', action);
}

/** A meeting that Alice chairs, whose ID is "meet-123". */
const chairedMeeting = (agenda: AgendaEntry[] = []) =>
  makeMeeting({ id: 'meet-123', users: { 'github:alice': chairUser }, chairIds: ['github:alice'], agenda });

/** Answer requests with `answer` for the rest of the test. */
function stubFetch(answer: typeof fetch) {
  const fetchMock = vi.fn(answer);
  vi.stubGlobal('fetch', fetchMock);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return fetchMock;
}

/** Where each request went, and what it carried. */
function requests(fetchMock: Mock<typeof fetch>) {
  return fetchMock.mock.calls.map(([endpoint, init]) => [endpoint, JSON.parse(init!.body as string)]);
}

/**
 * Choose a file holding `entries` to import. Returns its text. `field` is the
 * one that the file picker was opened from, if it was opened earlier.
 */
async function chooseFile(entries: object[], field = screen.getByLabelText('Agenda file')): Promise<string> {
  const source = JSON.stringify(entries);
  const file = new File([source], 'agenda.json', { type: 'application/json' });
  await act(async () => {
    fireEvent.change(field, { target: { files: [file] } });
  });
  // Reading the file takes a moment.
  await act(async () => {});
  return source;
}

/** The dialog that asks what to add from an agenda. */
const importDialog = () => screen.getByRole('dialog', { name: 'Import agenda' });

/** Press the dialog's button, which says `label`. */
async function add(label: string) {
  await act(async () => {
    fireEvent.click(within(importDialog()).getByRole('button', { name: label }));
  });
}

/** Whether `a` comes before `b` in the document. */
function precedes(a: Element, b: Element): boolean {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

describe('AgendaPanel', () => {
  it('shows "The agenda is empty" when the agenda is empty', () => {
    renderAgenda(makeMeeting());
    expect(screen.getByText(/the agenda is empty/i)).toBeInTheDocument();
  });

  it('displays agenda items as a numbered list', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      agenda: [
        { kind: 'item', id: '1', name: 'First item', presenterIds: ['github:alice'], durationMs: 20 * MS_PER_MINUTE },
        { kind: 'item', id: '2', name: 'Second item', presenterIds: ['github:alice'] },
      ],
    });
    renderAgenda(meeting);

    expect(screen.getByText('1')).toBeInTheDocument();
    expect(screen.getByText('First item')).toBeInTheDocument();
    expect(screen.getByText('20m')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('Second item')).toBeInTheDocument();
  });

  it("puts chairs' controls for adding where what they add appears", () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: '1', name: 'Existing', presenterIds: [] }],
    });
    renderAgenda(meeting, chairUser);

    const list = screen.getByRole('list', { name: 'Agenda items' });
    expect(precedes(screen.getByRole('button', { name: 'Add an agenda prologue' }), list)).toBe(true);
    const addItem = screen.getByRole('button', { name: 'Add item' });
    expect(precedes(list, addItem)).toBe(true);
    expect(precedes(addItem, screen.getByRole('button', { name: 'Add an agenda epilogue' }))).toBe(true);
    expect(menuActions('More ways to add')).toEqual(['Add session', 'Import from URL…', 'Import from file…']);
  });

  it('hides the controls for adding from non-chairs', () => {
    const meeting = makeMeeting({
      users: {
        'github:other': {
          provider: 'github',
          accountId: 'other',
          handle: 'other',
          name: 'Other',
          organisation: '',
          avatarUrl: 'https://github.com/other.png?size=80',
        },
      },
      chairIds: ['github:other'],
    });
    renderAgenda(meeting, chairUser);

    expect(screen.queryByRole('button', { name: 'Add item' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More ways to add' })).not.toBeInTheDocument();
  });

  it('opens the agenda form at the end of the agenda when "Add item" is clicked', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: '1', name: 'Existing', presenterIds: [] }],
    });
    renderAgenda(meeting, chairUser);

    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));

    const name = screen.getByLabelText('Agenda item name');
    expect(name).toHaveFocus();
    expect(screen.getByLabelText('Presenters')).toBeInTheDocument();
    expect(screen.getByLabelText('Estimate')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Agenda items' }).lastElementChild).toContainElement(name);
  });

  it('hides "Add item" while the form it opened is open, as the form takes its place', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: '1', name: 'Existing', presenterIds: [] }],
    });
    renderAgenda(meeting, chairUser);

    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    expect(screen.queryByRole('button', { name: 'Add item' })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByLabelText('Agenda item name'), { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Add item' })).toBeInTheDocument();

    chooseAddAction('Add session');
    expect(screen.queryByRole('button', { name: 'Add item' })).not.toBeInTheDocument();
  });

  it('gives each row a menu of actions for chairs', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'session', id: 's1', name: 'Morning', capacity: 60 },
        { kind: 'item', id: '1', name: 'Deletable item', presenterIds: ['github:alice'] },
      ],
    });
    renderAgenda(meeting, chairUser);

    expect(menuActions('Actions for Deletable item')).toEqual([
      'Edit',
      'Add saved queue…',
      'Add item below',
      'Add session below',
      'Move to…',
      'To the top of the session',
      'To the bottom of the session',
      'Delete',
    ]);
    // A session's header moves without its items, so it isn't offered the ends.
    expect(menuActions('Actions for session Morning')).toEqual([
      'Edit',
      'Add item below',
      'Add session below',
      'Move to…',
      'Delete',
    ]);
  });

  it('hides row menus from non-chairs', () => {
    const meeting = makeMeeting({
      users: {
        'github:other': {
          provider: 'github',
          accountId: 'other',
          handle: 'other',
          name: 'Other',
          organisation: '',
          avatarUrl: 'https://github.com/other.png?size=80',
        },
        'github:alice': chairUser,
      },
      chairIds: ['github:other'],
      agenda: [{ kind: 'item', id: '1', name: 'Item', presenterIds: ['github:alice'] }],
    });
    renderAgenda(meeting, chairUser);

    expect(screen.queryByRole('button', { name: /^Actions for/ })).not.toBeInTheDocument();
  });

  it("leaves Delete out of the current agenda item's menu", () => {
    // The chair must advance off an item (Next agenda item) before it can
    // be deleted — discussion is in progress.
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'item', id: 'item-current', name: 'Currently discussing', presenterIds: ['github:alice'] },
        { kind: 'item', id: 'item-next', name: 'Next up', presenterIds: ['github:alice'] },
      ],
      current: { ...RUNNING_CURRENT, agendaItemId: 'item-current' },
    });
    renderAgenda(meeting, chairUser);

    // Edit stays available for the current item; Delete does not.
    expect(menuActions('Actions for Currently discussing')).toEqual([
      'Edit',
      'Add saved queue…',
      'Add item below',
      'Add session below',
      'Move to…',
      'To the top of the agenda',
      'To the bottom of the agenda',
    ]);
    // Other items (not current) still offer Delete.
    expect(menuActions('Actions for Next up')).toContain('Delete…');
  });

  it('deletes an item at once when Delete is chosen before the meeting starts', () => {
    const emit = vi.fn();
    const mockSocket = answeringSocket(emit);

    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: 'item-1', name: 'To delete', presenterIds: ['github:alice'] }],
    });
    renderAgenda(meeting, chairUser, mockSocket);

    chooseRowAction('To delete', 'Delete');
    expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:delete', { id: 'item-1' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  describe('a saved queue', () => {
    const SAVED: SavedQueueEntry[] = [
      { type: 'question', topic: 'Why?', userId: 'github:alice' },
      { type: 'topic', topic: 'Agreed', userId: 'github:alice', eom: true, supporters: ['github:bob'] },
    ];
    const item = (id: string, name: string, savedQueue?: SavedQueueEntry[]): AgendaItem => ({
      kind: 'item',
      id,
      name,
      presenterIds: [],
      ...(savedQueue ? { savedQueue } : {}),
    });

    /** A meeting under way on the first of its 2 items, with a queue saved for the second. */
    const savedMeeting = (overrides?: Partial<MeetingState>) =>
      makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [item('item-1', 'Under way'), item('item-2', 'Up *later*', SAVED)],
        current: RUNNING_CURRENT,
        ...overrides,
      });

    const MENU = 'Actions for Up later';
    const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Queue entries, 1 per line' });
    const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    /** Render `meeting` for Alice and open its saved queue, with a way to change the meeting. */
    function openSavedQueue(meeting = savedMeeting()) {
      const emit = vi.fn();
      const socket = answeringSocket(emit);
      const { rerender } = renderAgenda(meeting, chairUser, socket);
      chooseMenuAction(MENU, 'Edit saved queue…');
      const update = (next: MeetingState) =>
        rerender(
          <TestMeetingProvider meeting={next} user={chairUser}>
            <SocketContext value={socket}>
              <AgendaPanel />
            </SocketContext>
          </TestMeetingProvider>,
        );
      return { emit, update };
    }

    it('is counted on its item’s row, for everyone', () => {
      renderAgenda(savedMeeting({ chairIds: [] }), chairUser);
      const [current, later] = screen.getAllByRole('listitem');
      expect(current).not.toHaveTextContent('in queue');
      expect(later).toHaveTextContent('2 in queue');
    });

    it('is edited in the format that Copy queue writes, starting from what is saved', () => {
      const { emit } = openSavedQueue();
      expect(screen.getByRole('dialog', { name: 'Edit saved queue' })).toHaveTextContent('Up later');
      expect(field()).toHaveValue('Clarifying Question: Why? (alice)\nNew Topic: Agreed (EOM) (alice)');

      fireEvent.change(field(), { target: { value: '\nReply: Mine\n   \nNew Topic: Agreed (EOM) (alice)\n' } });
      save();
      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:setSavedQueue', {
        id: 'item-2',
        entries: [
          { type: 'reply', topic: 'Mine' },
          { type: 'topic', topic: 'Agreed (EOM)', asUsername: 'alice' },
        ],
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('is saved with Ctrl/Cmd+Enter, as Enter starts a new line', () => {
      const { emit } = openSavedQueue();
      fireEvent.keyDown(field(), { key: 'Enter' });
      expect(emit).not.toHaveBeenCalled();
      fireEvent.keyDown(field(), { key: 'Enter', metaKey: true });
      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:setSavedQueue', expect.anything());
    });

    it('closes for good once its user is no longer a chair', () => {
      const { update } = openSavedQueue();
      update(savedMeeting({ chairIds: [] }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      update(savedMeeting());
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('can be dismissed until it is changed, and then only with its own buttons', () => {
      openSavedQueue();
      const dialog = screen.getByRole('dialog');
      const before = field().value;
      expect(dialog).toHaveAttribute('closedby', 'any');
      fireEvent.change(field(), { target: { value: `${before}\nReply: Mine` } });
      expect(dialog).toHaveAttribute('closedby', 'none');
      fireEvent.change(field(), { target: { value: before } });
      expect(dialog).toHaveAttribute('closedby', 'any');
    });

    it('is cleared by saving an empty field, or one with only whitespace in it', () => {
      const { emit } = openSavedQueue();
      fireEvent.change(field(), { target: { value: ' \n ' } });
      save();
      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:setSavedQueue', { id: 'item-2', entries: [] });
    });

    it('isn’t saved with a topic that is too long, whose line it names and selects', () => {
      const { emit } = openSavedQueue();
      const longest = 'a'.repeat(MAX_QUEUE_TOPIC_LENGTH);
      const tooLong = `New Topic: ${longest}a (alice)`;
      fireEvent.change(field(), { target: { value: `Reply: One\n${tooLong}\nNot an entry` } });
      save();
      expect(emit).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent(
        /^Line 2 \(“New Topic: a+…”\) is too long\. A topic can have at most 1,500 characters\.$/,
      );
      const { value, selectionStart, selectionEnd } = field();
      expect(value.slice(selectionStart, selectionEnd)).toBe(tooLong);

      fireEvent.change(field(), { target: { value: `New Topic: ${longest} (alice)` } });
      save();
      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:setSavedQueue', {
        id: 'item-2',
        entries: [{ type: 'topic', topic: longest, asUsername: 'alice' }],
      });
    });

    it('isn’t saved with a line that isn’t an entry, which it names and selects', () => {
      const { emit } = openSavedQueue();
      fireEvent.change(field(), { target: { value: 'Reply: One\n\nJust some words\nReply: Two' } });
      save();
      expect(emit).not.toHaveBeenCalled();
      expect(screen.getByRole('alert')).toHaveTextContent(/Line 3 \(“Just some words”\) isn’t a queue entry/);
      expect(field()).toHaveFocus();
      expect(field()).toBeInvalid();
      const { value, selectionStart, selectionEnd } = field();
      expect(value.slice(selectionStart, selectionEnd)).toBe('Just some words');

      fireEvent.change(field(), { target: { value: 'Reply: One' } });
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(field()).toBeValid();
      save();
      expect(emit).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['too many entries', 'Reply: a\n'.repeat(MAX_QUEUE_ENTRIES + 1), /at most/],
      [
        'more than a message can hold',
        `Reply: ${'a'.repeat(MAX_QUEUE_TOPIC_LENGTH - 10)}\n`.repeat(MAX_QUEUE_ENTRIES),
        /this much at once/,
      ],
    ])('isn’t saved with %s', (_, value, reason) => {
      const { emit } = openSavedQueue();
      fireEvent.change(field(), { target: { value } });
      save();
      expect(screen.getByRole('alert')).toHaveTextContent(reason);
      expect(emit).not.toHaveBeenCalled();
    });

    it('can’t be edited for the current item, whose queue is on the Queue tab', () => {
      renderAgenda(savedMeeting(), chairUser);
      fireEvent.click(screen.getByRole('button', { name: 'Actions for Under way' }));
      expectUnavailable(
        screen.getByRole('menuitem', { name: 'Add saved queue…' }),
        'This is the current item, so its queue is on the Queue tab.',
      );
    });

    it('closes if its item starts, or is deleted', () => {
      const { update } = openSavedQueue();
      update(savedMeeting({ current: { ...RUNNING_CURRENT, agendaItemId: 'item-2' } }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

      update(savedMeeting());
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      chooseMenuAction(MENU, 'Edit saved queue…');
      update(savedMeeting({ agenda: [item('item-1', 'Under way')] }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('warns of a change to what is saved while it is open, unless it is the same as what was typed', () => {
      const { emit, update } = openSavedQueue();
      const savedAs = (...savedQueue: SavedQueueEntry[]) =>
        savedMeeting({ agenda: [item('item-1', 'Under way'), item('item-2', 'Renamed', savedQueue)] });
      fireEvent.change(field(), { target: { value: 'Reply: Mine (alice)' } });
      update(savedAs(...SAVED));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      update(savedAs({ type: 'reply', topic: 'Theirs', userId: 'github:alice' }));
      expect(screen.getByRole('alert')).toHaveTextContent(
        'This queue has changed since you started. Saving replaces it with yours.',
      );
      expect(field()).toHaveValue('Reply: Mine (alice)');

      update(savedAs({ type: 'reply', topic: 'Mine', userId: 'github:alice' }));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      // Even if it has been cleared. Saving goes ahead all the same.
      update(savedAs());
      expect(screen.getByRole('alert')).toBeInTheDocument();
      save();
      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:setSavedQueue', {
        id: 'item-2',
        entries: [{ type: 'reply', topic: 'Mine', asUsername: 'alice' }],
      });
    });

    it('starts each time from what is saved by then', () => {
      const { update } = openSavedQueue();
      fireEvent.change(field(), { target: { value: 'Reply: Not saved' } });
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      update(savedMeeting({ agenda: [item('item-1', 'Under way'), item('item-2', 'Up later')] }));
      // With none saved, there is nothing to edit.
      chooseMenuAction(MENU, 'Add saved queue…');
      expect(screen.getByRole('dialog', { name: 'Add saved queue' })).toContainElement(
        screen.getByRole('heading', { name: 'Add saved queue' }),
      );
      expect(field()).toHaveValue('');
    });
  });

  describe('deleting an entry once the meeting has started', () => {
    const CURRENT: AgendaItem = { kind: 'item', id: 'item-1', name: 'Under way', presenterIds: [] };
    const SESSION: Session = { kind: 'session', id: 's1', name: 'Morning', capacity: 60 };
    const ITEM: AgendaItem = { kind: 'item', id: 'item-2', name: 'Up later', presenterIds: [] };

    /** A meeting under way, chaired by Alice, on the first of its 2 items. */
    const startedMeeting = (overrides: Partial<MeetingState> = {}) =>
      makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [CURRENT, SESSION, ITEM],
        current: RUNNING_CURRENT,
        ...overrides,
      });

    /** Render `meeting` for Alice, returning what is sent, and a way to change the meeting as other chairs would. */
    function renderStarted(meeting: MeetingState) {
      const emit = vi.fn();
      const socket = answeringSocket(emit);
      const { rerender } = renderAgenda(meeting, chairUser, socket);
      const update = (next: MeetingState) =>
        rerender(
          <TestMeetingProvider meeting={next} user={chairUser}>
            <SocketContext value={socket}>
              <AgendaPanel />
            </SocketContext>
          </TestMeetingProvider>,
        );
      return { emit, update };
    }

    /** Choose Delete… from the menu labelled `menuLabel`, returning the dialog it opens. */
    function openDelete(menuLabel: string): HTMLElement {
      chooseMenuAction(menuLabel, 'Delete…');
      return screen.getByRole('dialog');
    }

    const press = (dialog: HTMLElement, name: string) => fireEvent.click(within(dialog).getByRole('button', { name }));

    const ITEM_MENU = 'Actions for Up later';
    const SESSION_MENU = 'Actions for session Morning';

    it.each([
      ['an item', ITEM_MENU, 'Delete agenda item', 'agenda:delete', 'item-2'],
      ['a session', SESSION_MENU, 'Delete session', 'session:delete', 's1'],
    ])('asks first, and deletes %s only once that is confirmed', (_what, menuLabel, title, event, id) => {
      const { emit } = renderStarted(startedMeeting());
      const dialog = openDelete(menuLabel);
      expect(dialog).toHaveAccessibleName(title);
      // Where a stray Enter or Space does nothing.
      expect(within(dialog).getByRole('heading', { name: title })).toHaveFocus();
      expect(emit).not.toHaveBeenCalled();

      press(dialog, 'Delete');
      expect(emit).toHaveBeenCalledExactlyOnceWith(event, { id });
      expect(dialog).not.toHaveAttribute('open');
    });

    it.each([
      ['an item', ITEM_MENU],
      ['a session', SESSION_MENU],
    ])('keeps %s on Cancel', (_what, menuLabel) => {
      const { emit } = renderStarted(startedMeeting());
      const dialog = openDelete(menuLabel);
      press(dialog, 'Cancel');
      expect(dialog).not.toHaveAttribute('open');
      expect(emit).not.toHaveBeenCalled();
    });

    it('asks after the meeting has concluded too', () => {
      const { emit } = renderStarted(startedMeeting({ current: { ...RUNNING_CURRENT, agendaItemId: undefined } }));
      expect(openDelete('Actions for Under way')).toHaveTextContent('Delete “Under way”?');
      expect(emit).not.toHaveBeenCalled();
    });

    it('names the item, without its markdown', () => {
      renderStarted(startedMeeting({ agenda: [CURRENT, { ...ITEM, name: 'See [`flat`](https://example.com)' }] }));
      const dialog = openDelete('Actions for See flat');
      expect(dialog).toHaveTextContent(
        'Delete “See flat”? This removes it from the agenda for everyone. You can’t undo it.',
      );
      // A link would be where the first Tab goes, in place of Cancel.
      expect(within(dialog).queryByRole('link')).not.toBeInTheDocument();
    });

    it('names the session, and says that its items stay', () => {
      renderStarted(startedMeeting());
      expect(openDelete(SESSION_MENU)).toHaveTextContent(
        'Delete the session “Morning”? This removes it from the agenda for everyone, but not the items in it. ' +
          'You can’t undo it.',
      );
    });

    it('follows the entry as it changes, so that it always names what it would delete', () => {
      const { update } = renderStarted(startedMeeting());
      const dialog = openDelete(ITEM_MENU);
      update(startedMeeting({ agenda: [CURRENT, SESSION, { ...ITEM, name: 'Renamed' }] }));
      expect(dialog).toHaveTextContent('Delete “Renamed”?');
    });

    it.each([
      ['another chair deletes its entry', { agenda: [CURRENT, SESSION] }],
      // The server refuses to delete the current item.
      ['another chair advances to its item', { current: { ...RUNNING_CURRENT, agendaItemId: ITEM.id } }],
    ])('closes when %s, still naming it as it fades, and stays closed', (_when, change) => {
      const { emit, update } = renderStarted(startedMeeting());
      const dialog = openDelete(ITEM_MENU);
      update(startedMeeting(change));
      expect(dialog).not.toHaveAttribute('open');
      expect(dialog).toHaveTextContent('Delete “Up later”?');

      update(startedMeeting());
      expect(dialog).not.toHaveAttribute('open');
      expect(emit).not.toHaveBeenCalled();
    });

    it('closes for good once its chair stops being one', () => {
      const { update } = renderStarted(startedMeeting());
      openDelete(ITEM_MENU);
      update(startedMeeting({ chairIds: [] }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      update(startedMeeting());
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it(`stops offering to add entries at ${MAX_AGENDA_ENTRIES}`, () => {
    const agenda: MeetingState['agenda'] = Array.from({ length: MAX_AGENDA_ENTRIES }, (_, i) => ({
      kind: 'item',
      id: `item-${i}`,
      name: `Item ${i}`,
      presenterIds: [],
    }));
    renderAgenda(makeMeeting({ users: { 'github:alice': chairUser }, chairIds: ['github:alice'], agenda }), chairUser);

    // Finding each by its text, as working out the role of everything in an
    // agenda this long takes seconds.
    const why = `The agenda can have at most ${MAX_AGENDA_ENTRIES} entries.`;
    const expectRefused = (label: string) => {
      const control = screen.getByText(label, { selector: 'button' });
      expectUnavailable(control, why);
    };
    expectRefused('Add item');
    fireEvent.click(screen.getByLabelText('More ways to add'));
    expectRefused('Add session');
    fireEvent.click(screen.getByLabelText('Actions for Item 0'));
    expectRefused('Add item below');
    expectRefused('Add session below');
  });

  describe('an empty agenda', () => {
    const emptyMeeting = (overrides: Partial<MeetingState> = {}) =>
      makeMeeting({ id: 'meet-123', users: { 'github:alice': chairUser }, chairIds: ['github:alice'], ...overrides });
    const startOptions = () => screen.getByRole('region', { name: 'Start the agenda' });

    it('offers a chair 3 equal ways to begin, each saying what it takes, in place of the usual controls', () => {
      renderAgenda(emptyMeeting(), chairUser);

      const options = startOptions();
      expect(
        within(options)
          .getAllByRole('heading', { level: 3 })
          .map((h) => h.textContent),
      ).toEqual(['Add an item', 'Import a TC39 agenda', 'Import a JSON file']);
      expect(within(options).getByRole('button', { name: 'Add item' })).toHaveAccessibleDescription(
        'Type a name, its presenters, and an estimate.',
      );
      expect(within(options).getByRole('button', { name: 'Import from URL' })).toHaveAccessibleDescription(
        'Paste the link to a meeting’s agenda on GitHub.',
      );
      expect(within(options).getByRole('button', { name: 'Choose file' })).toHaveAccessibleDescription(
        'Load an agenda exported from another TCQ meeting.',
      );
      expect(screen.queryByRole('button', { name: 'More ways to add' })).not.toBeInTheDocument();
      expect(precedes(options, screen.getByRole('button', { name: 'Add an agenda epilogue' }))).toBe(true);
    });

    it('opens the form for a first item in place of the options, which return when it is cancelled', () => {
      renderAgenda(emptyMeeting(), chairUser);

      fireEvent.click(within(startOptions()).getByRole('button', { name: 'Add item' }));
      expect(screen.getByLabelText('Agenda item name')).toHaveFocus();
      expect(screen.queryByRole('region', { name: 'Start the agenda' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add session' })).not.toBeInTheDocument();

      fireEvent.keyDown(screen.getByLabelText('Agenda item name'), { key: 'Escape' });
      expect(startOptions()).toBeInTheDocument();
    });

    it('opens the URL import form, marking its button expanded', () => {
      renderAgenda(emptyMeeting(), chairUser);

      const importFromUrl = within(startOptions()).getByRole('button', { name: 'Import from URL' });
      expect(importFromUrl).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(importFromUrl);
      expect(screen.getByLabelText('Agenda markdown URL')).toHaveFocus();
      expect(importFromUrl).toHaveAttribute('aria-expanded', 'true');
    });

    it('opens the file picker', () => {
      renderAgenda(emptyMeeting(), chairUser);
      const click = vi.spyOn(screen.getByLabelText('Agenda file'), 'click').mockImplementation(() => {});
      fireEvent.click(within(startOptions()).getByRole('button', { name: 'Choose file' }));
      expect(click).toHaveBeenCalledOnce();
    });

    it('still lets a chair begin with a session', () => {
      renderAgenda(emptyMeeting(), chairUser);
      fireEvent.click(screen.getByRole('button', { name: 'Add session' }));
      expect(screen.getByLabelText('Session name')).toHaveFocus();
      expect(screen.queryByRole('region', { name: 'Start the agenda' })).not.toBeInTheDocument();
    });

    it('gives the usual controls back once the agenda has an entry, even a session', () => {
      renderAgenda(emptyMeeting({ agenda: [{ kind: 'session', id: 's1', name: 'Morning', capacity: 60 }] }), chairUser);
      expect(screen.queryByRole('region', { name: 'Start the agenda' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'More ways to add' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add session' })).not.toBeInTheDocument();
    });

    it('shows a participant only that there are no items yet', () => {
      renderAgenda(emptyMeeting({ chairIds: [] }), chairUser);
      expect(screen.getByText(/the agenda is empty/i)).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: 'Start the agenda' })).not.toBeInTheDocument();
    });
  });

  describe('adding in place', () => {
    const chairMeeting = (overrides: Partial<MeetingState> = {}) =>
      makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [
          { kind: 'item', id: 'a', name: 'First', presenterIds: [] },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: [] },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: [] },
        ],
        ...overrides,
      });

    /** The row of the inline form for a new item or session. */
    const formRow = (label: string) => screen.getByLabelText(label).closest('li')!;

    it("opens the item form right after a row from the row's menu, and adds the item there", () => {
      const emit = vi.fn();
      renderAgenda(chairMeeting(), chairUser, answeringSocket(emit));

      chooseRowAction('First', 'Add item below');
      const form = formRow('Agenda item name');
      expect(precedes(screen.getByText('First'), form)).toBe(true);
      expect(precedes(form, screen.getByText('Second'))).toBe(true);

      fireEvent.change(screen.getByLabelText('Agenda item name'), { target: { value: 'Inserted' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      expect(emit).toHaveBeenCalledWith('agenda:add', expect.objectContaining({ name: 'Inserted', afterId: 'a' }));
    });

    it('opens the session form below a row, focused, and moves the form to wherever is chosen next', () => {
      renderAgenda(chairMeeting(), chairUser);

      chooseRowAction('Second', 'Add session below');
      const form = formRow('Session name');
      expect(precedes(screen.getByText('Second'), form)).toBe(true);
      expect(precedes(form, screen.getByText('Third'))).toBe(true);
      expect(screen.getByLabelText('Session name')).toHaveFocus();

      chooseRowAction('Third', 'Add item below');
      expect(screen.queryByLabelText('Session name')).not.toBeInTheDocument();
      expect(precedes(screen.getByText('Third'), formRow('Agenda item name'))).toBe(true);
    });

    it('cancels the form on Escape', () => {
      renderAgenda(chairMeeting(), chairUser);
      chooseRowAction('First', 'Add item below');
      fireEvent.keyDown(screen.getByLabelText('Agenda item name'), { key: 'Escape' });
      expect(screen.queryByLabelText('Agenda item name')).not.toBeInTheDocument();
    });

    it('keeps the form and its draft in place when another chair deletes the row it follows', () => {
      const emit = vi.fn();
      const socket = answeringSocket(emit);
      const { rerender } = renderAgenda(chairMeeting(), chairUser, socket);

      chooseRowAction('Second', 'Add item below');
      fireEvent.change(screen.getByLabelText('Agenda item name'), { target: { value: 'Draft' } });

      const withoutSecond = chairMeeting({
        agenda: [
          { kind: 'item', id: 'a', name: 'First', presenterIds: [] },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: [] },
        ],
      });
      rerender(
        <TestMeetingProvider meeting={withoutSecond} user={chairUser}>
          <SocketContext value={socket}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>,
      );

      expect(screen.getByLabelText('Agenda item name')).toHaveValue('Draft');
      const form = formRow('Agenda item name');
      expect(precedes(screen.getByText('First'), form)).toBe(true);
      expect(precedes(form, screen.getByText('Third'))).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      expect(emit).toHaveBeenCalledWith('agenda:add', expect.objectContaining({ name: 'Draft', afterId: 'a' }));
    });

    it('moves the form to the start of the agenda when another chair deletes the first row, which it followed', () => {
      const emit = vi.fn();
      const socket = answeringSocket(emit);
      const { rerender } = renderAgenda(chairMeeting(), chairUser, socket);

      chooseRowAction('First', 'Add session below');
      fireEvent.change(screen.getByLabelText('Session name'), { target: { value: 'Morning' } });
      fireEvent.change(screen.getByLabelText('Capacity'), { target: { value: '90' } });

      const withoutFirst = chairMeeting({
        agenda: [
          { kind: 'item', id: 'b', name: 'Second', presenterIds: [] },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: [] },
        ],
      });
      rerender(
        <TestMeetingProvider meeting={withoutFirst} user={chairUser}>
          <SocketContext value={socket}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>,
      );

      expect(precedes(formRow('Session name'), screen.getByText('Second'))).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      expect(emit).toHaveBeenCalledWith('session:add', { name: 'Morning', capacity: 90, afterId: null });
    });
  });

  describe('moving', () => {
    it('moves a row to the position chosen in the Move dialog', () => {
      const emit = vi.fn();
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [
          { kind: 'session', id: 's1', name: 'Morning', capacity: 60 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: [] },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: [] },
        ],
      });
      renderAgenda(meeting, chairUser, answeringSocket(emit));

      chooseRowAction('Second', 'Move to…');
      const dialog = screen.getByRole('dialog', { name: 'Move “Second”' });
      const position = within(dialog).getByLabelText('Position');
      // Every place the row could go, with where it is now chosen.
      expect(
        within(position)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(['At the start', 'After the session “Morning”', 'After “First”']);
      expect(position).toHaveDisplayValue('After “First”');

      fireEvent.change(position, { target: { value: 's1' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
      expect(emit).toHaveBeenCalledWith('agenda:reorder', { id: 'b', afterId: 's1' });
    });

    it('moves a row to the start', () => {
      const emit = vi.fn();
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [
          { kind: 'item', id: 'a', name: 'First', presenterIds: [] },
          { kind: 'session', id: 's1', name: 'Morning', capacity: 60 },
        ],
      });
      renderAgenda(meeting, chairUser, answeringSocket(emit));

      chooseMenuAction('Actions for session Morning', 'Move to…');
      const dialog = screen.getByRole('dialog', { name: 'Move “Morning”' });
      fireEvent.change(within(dialog).getByLabelText('Position'), { target: { value: '' } });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
      expect(emit).toHaveBeenCalledWith('agenda:reorder', { id: 's1', afterId: null });
    });

    describe('to come next', () => {
      const AGENDA: MeetingState['agenda'] = ['First', 'Second', 'Third', 'Fourth'].map((name) => ({
        kind: 'item',
        id: name.toLowerCase(),
        name,
        presenterIds: [],
      }));
      const meetingAt = (agendaItemId: string, agenda = AGENDA) =>
        makeMeeting({
          users: { 'github:alice': chairUser },
          chairIds: ['github:alice'],
          agenda,
          current: { ...RUNNING_CURRENT, agendaItemId },
        });

      /** Open the Move dialog for `row` while the first item is current. */
      function openMove(row: string) {
        const emit = vi.fn();
        const socket = answeringSocket(emit);
        const { rerender } = renderAgenda(meetingAt('first'), chairUser, socket);
        chooseRowAction(row, 'Move to…');
        const dialog = screen.getByRole('dialog', { name: `Move “${row}”` });
        return {
          emit,
          dialog,
          next: () => within(dialog).queryByRole('radio', { name: /^Next/ }),
          elsewhere: () => within(dialog).queryByRole('radio', { name: 'Somewhere else' }),
          position: () => within(dialog).getByRole('combobox', { name: 'Position' }),
          move: () => fireEvent.click(within(dialog).getByRole('button', { name: 'Move' })),
          /** Have another chair change the meeting. */
          update: (meeting: MeetingState) =>
            rerender(
              <TestMeetingProvider meeting={meeting} user={chairUser}>
                <SocketContext value={socket}>
                  <AgendaPanel />
                </SocketContext>
              </TestMeetingProvider>,
            ),
        };
      }

      it('offers Next, chosen to begin with, above the list of positions', () => {
        const { emit, dialog, next, elsewhere, position, move } = openMove('Fourth');
        expect(within(dialog).getByRole('heading', { name: 'Move “Fourth”' })).toHaveFocus();
        expect(next()).toBeChecked();
        expect(next()).toHaveAccessibleName('Next After “First”, which is current');
        expect(elsewhere()).not.toBeChecked();
        expect(position()).toHaveDisplayValue('After “Third”');
        move();
        expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:reorder', {
          id: 'fourth',
          afterId: 'first',
          currentAgendaItemId: 'first',
        });
      });

      it('starts on Next each time, whatever was chosen the last', () => {
        const { next, position, dialog } = openMove('Fourth');
        fireEvent.change(position(), { target: { value: 'second' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        for (const row of ['Fourth', 'Third']) {
          chooseRowAction(row, 'Move to…');
          expect(next()).toBeChecked();
          fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
        }
      });

      it('moves it somewhere else once a position is chosen', () => {
        const { emit, next, elsewhere, position, move } = openMove('Fourth');
        fireEvent.change(position(), { target: { value: 'second' } });
        expect(elsewhere()).toBeChecked();
        expect(next()).not.toBeChecked();
        move();
        expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:reorder', { id: 'fourth', afterId: 'second' });
      });

      it('goes back to Next, keeping the position chosen', () => {
        const { emit, next, elsewhere, position, move } = openMove('Fourth');
        fireEvent.change(position(), { target: { value: 'second' } });
        fireEvent.click(next()!);
        expect(elsewhere()).not.toBeChecked();
        expect(position()).toHaveDisplayValue('After “Second”');
        move();
        expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:reorder', {
          id: 'fourth',
          afterId: 'first',
          currentAgendaItemId: 'first',
        });
      });

      it('stays next as another chair advances the agenda', () => {
        const { emit, next, move, update } = openMove('Fourth');
        update(meetingAt('second'));
        expect(next()).toBeChecked();
        expect(next()).toHaveAccessibleName('Next After “Second”, which is current');
        move();
        expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:reorder', {
          id: 'fourth',
          afterId: 'second',
          currentAgendaItemId: 'second',
        });
      });

      it('says that nothing was current while the meeting is paused', () => {
        const emit = vi.fn();
        renderAgenda(
          makeMeeting({
            users: { 'github:alice': chairUser },
            chairIds: ['github:alice'],
            agenda: AGENDA,
            current: pausedAfter('first'),
          }),
          chairUser,
          answeringSocket(emit),
        );
        chooseRowAction('Fourth', 'Move to…');
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Move' }));
        expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:reorder', {
          id: 'fourth',
          afterId: 'first',
          currentAgendaItemId: null,
        });
      });

      it('leaves only the list once the item is no longer to come', () => {
        const { emit, next, position, move, update } = openMove('Fourth');
        update(meetingAt('fourth'));
        expect(next()).not.toBeInTheDocument();
        expect(position()).toHaveDisplayValue('After “Third”');
        expect(position()).toHaveFocus();
        move();
        expect(emit).not.toHaveBeenCalled();
      });

      it('leaves the focus on Cancel as the choice of Next goes, and as it comes back', () => {
        const { dialog, next, update } = openMove('Fourth');
        const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
        act(() => cancel.focus());
        update(meetingAt('fourth'));
        expect(next()).not.toBeInTheDocument();
        expect(cancel).toHaveFocus();
        update(meetingAt('first'));
        expect(next()).toBeInTheDocument();
        expect(cancel).toHaveFocus();
      });

      it('has only the list for an item that is next already', () => {
        const { next, position } = openMove('Second');
        expect(next()).not.toBeInTheDocument();
        expect(position()).toHaveFocus();
      });
    });

    describe('to an end of the group', () => {
      const item = (id: string): MeetingState['agenda'][number] => ({ kind: 'item', id, name: id, presenterIds: [] });
      const session = (id: string): MeetingState['agenda'][number] => ({ kind: 'session', id, name: id, capacity: 60 });

      /** Choose `action` for the item `name` of `agenda`, returning what was sent. */
      function moveWith(agenda: MeetingState['agenda'], name: string, action: string) {
        const emit = vi.fn();
        const meeting = makeMeeting({ users: { 'github:alice': chairUser }, chairIds: ['github:alice'], agenda });
        renderAgenda(meeting, chairUser, answeringSocket(emit));
        chooseRowAction(name, action);
        return emit;
      }

      const SESSIONS = [item('x'), session('s'), item('a'), item('b'), item('c'), session('t'), item('d')];

      /** The names of the rows, in order, which show a move before the server answers. */
      const shown = () =>
        screen
          .getAllByRole('button', { name: /^Actions for / })
          .map((button) => button.getAttribute('aria-label')!.split(' ').at(-1))
          .join(' ');

      it.each([
        ['top', 's', 'x s b a c t d'],
        ['bottom', 'c', 'x s a c b t d'],
      ])('moves an item to the %s of its session', (end, afterId, order) => {
        const emit = moveWith(SESSIONS, 'b', `To the ${end} of the session`);
        expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:reorder', { id: 'b', afterId });
        expect(shown()).toBe(order);
      });

      it('moves an item above every session within the whole agenda', () => {
        const emit = moveWith(SESSIONS, 'x', 'To the bottom of the agenda');
        expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:reorder', { id: 'x', afterId: 'd' });
        expect(shown()).toBe('s a b c t d x');
      });

      it.each([
        ['top', null, 'b a c'],
        ['bottom', 'c', 'a c b'],
      ])('moves an item to the %s of an agenda without sessions', (end, afterId, order) => {
        const emit = moveWith([item('a'), item('b'), item('c')], 'b', `To the ${end} of the agenda`);
        expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:reorder', { id: 'b', afterId });
        expect(shown()).toBe(order);
      });

      it('disables the end that the item is already at, saying so', () => {
        const meeting = makeMeeting({
          users: { 'github:alice': chairUser },
          chairIds: ['github:alice'],
          agenda: SESSIONS,
        });
        renderAgenda(meeting, chairUser);
        fireEvent.click(screen.getByRole('button', { name: 'Actions for a' }));
        const top = screen.getByRole('menuitem', { name: 'To the top of the session' });
        expectUnavailable(top, 'The item is already at the top of the session.');
        expectAvailable(screen.getByRole('menuitem', { name: 'To the bottom of the session' }));
      });
    });

    describe('when another chair deletes the row chosen to move after', () => {
      const ROWS: MeetingState['agenda'] = ['First', 'Second', 'Third', 'Fourth'].map((name) => ({
        kind: 'item',
        id: name.toLowerCase(),
        name,
        presenterIds: [],
      }));

      /** Choose to move `row` after the third, which another chair then deletes, and return the dialog. */
      function moveAfterDeletedThird(row: string, emit: (...args: unknown[]) => void) {
        const socket = answeringSocket(emit);
        const meeting = (agenda: MeetingState['agenda']) =>
          makeMeeting({ users: { 'github:alice': chairUser }, chairIds: ['github:alice'], agenda });
        const { rerender } = renderAgenda(meeting(ROWS), chairUser, socket);

        chooseRowAction(row, 'Move to…');
        const dialog = screen.getByRole('dialog', { name: `Move “${row}”` });
        fireEvent.change(within(dialog).getByLabelText('Position'), { target: { value: 'third' } });
        rerender(
          <TestMeetingProvider meeting={meeting(ROWS.filter((e) => e.id !== 'third'))} user={chairUser}>
            <SocketContext value={socket}>
              <AgendaPanel />
            </SocketContext>
          </TestMeetingProvider>,
        );
        return dialog;
      }

      it('chooses the nearest remaining row before it, which is the same place', () => {
        const emit = vi.fn();
        const dialog = moveAfterDeletedThird('First', emit);
        expect(within(dialog).getByLabelText('Position')).toHaveDisplayValue('After “Second”');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
        expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:reorder', { id: 'first', afterId: 'second' });
      });

      it('passes over the row being moved, which can’t go after itself', () => {
        const dialog = moveAfterDeletedThird('Second', vi.fn());
        expect(within(dialog).getByLabelText('Position')).toHaveDisplayValue('After “First”');
      });
    });
  });

  it('renders a badge per presenter when an item has multiple', () => {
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
      agenda: [{ kind: 'item', id: '1', name: 'Joint', presenterIds: ['github:alice', 'github:bob'] }],
    });
    renderAgenda(meeting);

    // Both users' names appear alongside the item.
    expect(screen.getByText(/Alice/)).toBeInTheDocument();
    expect(screen.getByText(/Bob/)).toBeInTheDocument();
  });

  it('gives an item’s estimate, then its presenters', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      agenda: [{ kind: 'item', id: '1', name: 'Only', presenterIds: ['github:alice'], durationMs: 20 * MS_PER_MINUTE }],
    });
    renderAgenda(meeting);

    const estimate = screen.getByLabelText('Estimate: 20m');
    expect(precedes(screen.getByText('Only'), estimate)).toBe(true);
    expect(precedes(estimate, screen.getByText('Alice'))).toBe(true);
  });

  it('measures the current item’s time against its estimate, in the estimate’s place', () => {
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      agenda: [{ kind: 'item', id: '1', name: 'Only', presenterIds: ['github:alice'], durationMs: 20 * MS_PER_MINUTE }],
      current: { agendaItemId: '1', agendaItemStartTime: new Date().toISOString(), topicSpeakers: [] },
    });
    renderAgenda(meeting);

    expect(screen.queryByLabelText(/^Estimate/)).not.toBeInTheDocument();
    const progress = screen.getByText('of 20m');
    expect(precedes(screen.getByText('Only'), progress)).toBe(true);
    expect(precedes(progress, screen.getByText('Alice'))).toBe(true);
  });

  it('shows presenter organisation in parentheses', () => {
    const meeting = makeMeeting({
      users: {
        'github:alice': {
          provider: 'github',
          accountId: 'alice',
          handle: 'alice',
          name: 'Alice',
          organisation: 'ACME Corp',
          avatarUrl: 'https://github.com/alice.png?size=80',
        },
      },
      agenda: [
        {
          kind: 'item',
          id: '1',
          name: 'Test',
          presenterIds: ['github:alice'],
        },
      ],
    });
    renderAgenda(meeting);

    expect(screen.getByText(/ACME Corp/)).toBeInTheDocument();
  });

  describe('Current item styling', () => {
    const a: User = {
      provider: 'github',
      accountId: 'a',
      handle: 'a',
      name: 'A',
      organisation: '',
      avatarUrl: 'https://github.com/a.png?size=80',
    };

    /** Whether an item's text is dimmed, by itself or by whatever it is in. */
    const dimmed = (text: string) => screen.getByText(text).closest('.opacity-60') !== null;

    it('dims items strictly before the current one and highlights the current item', () => {
      const meeting = makeMeeting({
        users: { 'github:a': a },
        agenda: [
          { kind: 'item', id: '1', name: 'Past item', presenterIds: ['github:a'] },
          { kind: 'item', id: '2', name: 'Current item', presenterIds: ['github:a'] },
          { kind: 'item', id: '3', name: 'Upcoming item', presenterIds: ['github:a'] },
        ],
        current: { agendaItemId: '2', topicSpeakers: [] },
      });
      renderAgenda(meeting);

      const pastLi = screen.getByText('Past item').closest('li')!;
      const currentLi = screen.getByText('Current item').closest('li')!;
      const upcomingLi = screen.getByText('Upcoming item').closest('li')!;

      // Past: dimmed, NOT highlighted.
      expect(dimmed('Past item')).toBe(true);
      expect(pastLi.className).not.toMatch(/bg-marked/);

      // Current: highlighted in the now card's teal, NOT dimmed.
      expect(currentLi.className).toMatch(/bg-marked/);
      expect(dimmed('Current item')).toBe(false);

      // Upcoming: neither.
      expect(dimmed('Upcoming item')).toBe(false);
      expect(upcomingLi.className).not.toMatch(/bg-marked/);
    });

    it('labels the current item Now in words, and no other item', () => {
      const meeting = makeMeeting({
        users: { 'github:a': a },
        agenda: [
          { kind: 'item', id: '1', name: 'Past item', presenterIds: ['github:a'] },
          { kind: 'item', id: '2', name: 'Current item', presenterIds: ['github:a'] },
          { kind: 'item', id: '3', name: 'Upcoming item', presenterIds: ['github:a'] },
        ],
        current: { agendaItemId: '2', topicSpeakers: [] },
      });
      renderAgenda(meeting);

      const currentLi = screen.getByText('Current item').closest('li')!;
      expect(within(currentLi).getByText('Now')).toBeInTheDocument();
      expect(screen.getAllByText('Now')).toHaveLength(1);
    });

    it('does not dim or highlight anything when no item is current', () => {
      const meeting = makeMeeting({
        users: { 'github:a': a },
        agenda: [
          { kind: 'item', id: '1', name: 'Alpha', presenterIds: ['github:a'] },
          { kind: 'item', id: '2', name: 'Beta', presenterIds: ['github:a'] },
        ],
      });
      renderAgenda(meeting);

      for (const name of ['Alpha', 'Beta']) {
        expect(dimmed(name)).toBe(false);
        expect(screen.getByText(name).closest('li')!.className).not.toMatch(/bg-marked/);
      }
      expect(screen.queryByText('Now')).toBeNull();
    });

    it('shows the conclusion under a past item that has one', () => {
      const meeting = makeMeeting({
        users: { 'github:a': a },
        agenda: [
          { kind: 'item', id: '1', name: 'Past', presenterIds: ['github:a'], conclusion: 'agreed unanimously' },
          { kind: 'item', id: '2', name: 'Current', presenterIds: ['github:a'] },
        ],
        current: { agendaItemId: '2', topicSpeakers: [] },
      });
      renderAgenda(meeting);

      expect(screen.getByText('agreed unanimously')).toBeInTheDocument();
    });

    it('shows conclusions on every item in the past-final state (no current item, but meeting has started)', () => {
      // Once the chair advances past the final item, `agendaItemId` is
      // undefined but `startedAt` is set — every item is now in the past
      // and any saved conclusions (including the one just recorded for
      // the final item via the Conclude meeting dialog) must surface on
      // the agenda.
      const meeting = makeMeeting({
        users: { 'github:a': a },
        agenda: [
          { kind: 'item', id: '1', name: 'First', presenterIds: ['github:a'], conclusion: 'first conclusion' },
          { kind: 'item', id: '2', name: 'Final', presenterIds: ['github:a'], conclusion: 'final conclusion' },
        ],
        current: { topicSpeakers: [], startedAt: '2026-04-01T10:00:00.000Z' },
      });
      renderAgenda(meeting);

      expect(screen.getByText('first conclusion')).toBeInTheDocument();
      expect(screen.getByText('final conclusion')).toBeInTheDocument();
    });

    it('does not show a conclusion on the current or upcoming items even if one is set', () => {
      // Setting `conclusion` on a current/future item should never happen in
      // practice (the dialog only writes on advance), but if it did the UI
      // must not surface it on those rows.
      const meeting = makeMeeting({
        users: { 'github:a': a },
        agenda: [
          { kind: 'item', id: '1', name: 'Past', presenterIds: ['github:a'] },
          {
            kind: 'item',
            id: '2',
            name: 'Current',
            presenterIds: ['github:a'],
            conclusion: 'should be hidden — current',
          },
          {
            kind: 'item',
            id: '3',
            name: 'Upcoming',
            presenterIds: ['github:a'],
            conclusion: 'should be hidden — upcoming',
          },
        ],
        current: { agendaItemId: '2', topicSpeakers: [] },
      });
      renderAgenda(meeting);

      expect(screen.queryByText('should be hidden — current')).not.toBeInTheDocument();
      expect(screen.queryByText('should be hidden — upcoming')).not.toBeInTheDocument();
    });
  });

  describe('while the meeting is paused', () => {
    const LUNCH = new Date(2026, 0, 1, 12, 0).toISOString();
    const agenda: MeetingState['agenda'] = [
      { kind: 'session', id: 'morning', name: 'Morning', capacity: 10 },
      { kind: 'item', id: 'a', name: 'Alpha', presenterIds: [], durationMs: 15 * MS_PER_MINUTE, conclusion: 'Agreed' },
      { kind: 'session', id: 'afternoon', name: 'Afternoon', capacity: 60 },
      { kind: 'item', id: 'b', name: 'Bravo', presenterIds: [], durationMs: 15 * MS_PER_MINUTE, conclusion: 'Hidden' },
    ];
    const paused = (overrides: Partial<MeetingState> = {}) =>
      makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda,
        current: pausedAfter('a', LUNCH),
        ...overrides,
      });
    const rowNames = () =>
      within(screen.getByRole('list', { name: 'Agenda items' }))
        .getAllByRole('listitem')
        .map((row) => row.textContent?.match(/Morning|Alpha|Paused since|Afternoon|Bravo|Charlie/)?.[0] ?? 'form');

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date(2026, 0, 1, 12, 30));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('has a line where the meeting stopped, saying since when', () => {
      renderAgenda(paused());
      expect(rowNames()).toEqual(['Morning', 'Alpha', 'Paused since', 'Afternoon', 'Bravo']);
      expect(screen.getByText(/^Paused since/)).toHaveTextContent(`Paused since ${formatClockTime(LUNCH)}`);
      expect(screen.queryByText('Now')).toBeNull();
    });

    it('treats what is above the line as finished, and what is below it as still to come', () => {
      renderAgenda(paused());
      expect(screen.getByText('Agreed')).toBeInTheDocument();
      expect(screen.queryByText('Hidden')).toBeNull();
      // Over its capacity, which no longer matters.
      expect(screen.getByText('15m used')).toBeInTheDocument();
      expect(screen.queryByText(/over capacity/i)).toBeNull();
      expect(screen.getByText('45m free')).toBeInTheDocument();
    });

    it('keeps the line above an item being added there, as that will come next', () => {
      renderAgenda(paused(), chairUser);
      chooseRowAction('Alpha', 'Add item below');
      expect(rowNames()).toEqual(['Morning', 'Alpha', 'Paused since', 'form', 'Afternoon', 'Bravo']);
    });

    it('has the line at the top once everything before it has gone', () => {
      renderAgenda(paused({ agenda: agenda.slice(2), current: pausedAfter(null, LUNCH) }));
      expect(rowNames()).toEqual(['Paused since', 'Afternoon', 'Bravo']);
    });

    it('opens at the line', () => {
      const scrolled: Element[] = [];
      Element.prototype.scrollIntoView = function (this: Element) {
        scrolled.push(this);
      };
      renderAgenda(paused());
      expect(scrolled).toEqual([screen.getByText(/^Paused since/).closest('li')]);
    });
  });

  describe('links to the Log', () => {
    const agenda: MeetingState['agenda'] = [
      { kind: 'item', id: 'done', name: 'Done *item*', presenterIds: [], conclusion: 'Agreed' },
      { kind: 'item', id: 'added', name: 'Added late', presenterIds: [] },
      { kind: 'item', id: 'current', name: 'Current item', presenterIds: [] },
      { kind: 'item', id: 'later', name: 'Later item', presenterIds: [] },
    ];
    const meeting = makeMeeting({ agenda, current: { agendaItemId: 'current', topicSpeakers: [] } });
    const linksToLog = () => screen.queryAllByRole('link', { name: /^Log / }).map((link) => link.getAttribute('href'));

    it('links an item that the log has a finished section for to that section', () => {
      renderAgenda(meeting, null, null, new Set(['done']));

      const link = screen.getByRole('link', { name: 'Log of Done item' });
      expect(link).toHaveAttribute('href', '#log/done');
      expect(link.closest('li')).toHaveTextContent('Done item');
      // Not the item above the current one that was never discussed.
      expect(linksToLog()).toEqual(['#log/done']);
    });

    it('has no link on the current item, though it may have finished before', () => {
      renderAgenda(meeting, null, null, new Set(['done', 'current']));
      expect(linksToLog()).toEqual(['#log/done']);
    });

    it('links an item moved back below the current one to its earlier section', () => {
      renderAgenda(meeting, null, null, new Set(['later']));
      expect(linksToLog()).toEqual(['#log/later']);
    });

    it('links every discussed item once the meeting has concluded', () => {
      const concluded = makeMeeting({
        agenda,
        current: { topicSpeakers: [], startedAt: '2026-04-01T10:00:00.000Z' },
      });
      renderAgenda(concluded, null, null, new Set(['done', 'current', 'later']));
      expect(linksToLog()).toEqual(['#log/done', '#log/current', '#log/later']);
    });

    it("leaves the link and a chair's menu at full strength on a dimmed row", () => {
      renderAgenda(
        { ...meeting, chairIds: ['github:alice'], users: { 'github:alice': chairUser } },
        chairUser,
        null,
        new Set(['done']),
      );
      const link = screen.getByRole('link', { name: 'Log of Done item' });
      const menu = screen.getByRole('button', { name: 'Actions for Done item' });
      for (const control of [link, menu]) expect(control.closest('.opacity-60')).toBeNull();
      expect(screen.getByText('Agreed').closest('.opacity-60')).not.toBeNull();
      expect(precedes(link, menu)).toBe(true);
    });
  });

  describe('Auto-scroll on tab visibility', () => {
    const a: User = {
      provider: 'github',
      accountId: 'a',
      handle: 'a',
      name: 'A',
      organisation: '',
      avatarUrl: 'https://github.com/a.png?size=80',
    };

    // jsdom doesn't implement scrollIntoView; stub on Element.prototype.
    let scrollSpy: Mock<Element['scrollIntoView']>;
    beforeEach(() => {
      scrollSpy = vi.fn();
      Element.prototype.scrollIntoView = scrollSpy;
    });

    it('tags the current row with the tcq-agenda-current-item marker class', () => {
      const meeting = makeMeeting({
        users: { 'github:a': a },
        agenda: [
          { kind: 'item', id: '1', name: 'Past', presenterIds: ['github:a'] },
          { kind: 'item', id: '2', name: 'Current', presenterIds: ['github:a'] },
          { kind: 'item', id: '3', name: 'Upcoming', presenterIds: ['github:a'] },
        ],
        current: { agendaItemId: '2', topicSpeakers: [] },
      });
      renderAgenda(meeting);

      const currentLi = screen.getByText('Current').closest('li')!;
      expect(currentLi.className).toMatch(/tcq-agenda-current-item/);
      expect(screen.getByText('Past').closest('li')!.className).not.toMatch(/tcq-agenda-current-item/);
      expect(screen.getByText('Upcoming').closest('li')!.className).not.toMatch(/tcq-agenda-current-item/);
    });

    it('scrolls the current item into view when the panel transitions from hidden to visible', () => {
      const meeting = makeMeeting({
        users: { 'github:a': a },
        agenda: [
          { kind: 'item', id: '1', name: 'Past', presenterIds: ['github:a'] },
          { kind: 'item', id: '2', name: 'Current', presenterIds: ['github:a'] },
        ],
        current: { agendaItemId: '2', topicSpeakers: [] },
      });

      const { rerender } = render(
        <TestMeetingProvider meeting={meeting}>
          <MeetingTab tab="agenda" hidden>
            <AgendaPanel />
          </MeetingTab>
        </TestMeetingProvider>,
      );
      // While hidden, the inner content (and therefore the current row) isn't rendered, so no scroll.
      expect(scrollSpy).not.toHaveBeenCalled();

      // Reveal the panel.
      rerender(
        <TestMeetingProvider meeting={meeting}>
          <MeetingTab tab="agenda" hidden={false}>
            <AgendaPanel />
          </MeetingTab>
        </TestMeetingProvider>,
      );

      expect(scrollSpy).toHaveBeenCalledTimes(1);
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'center', behavior: 'auto' });
    });

    it('scrolls on initial mount when the panel starts visible with a current item set', () => {
      const meeting = makeMeeting({
        users: { 'github:a': a },
        agenda: [{ kind: 'item', id: '1', name: 'Only', presenterIds: ['github:a'] }],
        current: { agendaItemId: '1', topicSpeakers: [] },
      });
      renderAgenda(meeting);

      expect(scrollSpy).toHaveBeenCalledTimes(1);
    });

    it('does not scroll when the current item changes while the panel is already visible', () => {
      const meeting = makeMeeting({
        users: { 'github:a': a },
        agenda: [
          { kind: 'item', id: '1', name: 'First', presenterIds: ['github:a'] },
          { kind: 'item', id: '2', name: 'Second', presenterIds: ['github:a'] },
        ],
        current: { agendaItemId: '1', topicSpeakers: [] },
      });

      const { rerender } = render(
        <TestMeetingProvider meeting={meeting}>
          <MeetingTab tab="agenda" hidden={false}>
            <AgendaPanel />
          </MeetingTab>
        </TestMeetingProvider>,
      );
      expect(scrollSpy).toHaveBeenCalledTimes(1); // initial mount counts as a visibility edge

      // Chair advances — current item changes but visibility doesn't.
      const advanced = makeMeeting({
        users: { 'github:a': a },
        agenda: meeting.agenda,
        current: { agendaItemId: '2', topicSpeakers: [] },
      });
      rerender(
        <TestMeetingProvider meeting={advanced}>
          <MeetingTab tab="agenda" hidden={false}>
            <AgendaPanel />
          </MeetingTab>
        </TestMeetingProvider>,
      );

      // Still one call — advancement alone must not trigger an auto-scroll.
      expect(scrollSpy).toHaveBeenCalledTimes(1);
    });

    it('scrolls a form left open into view when the tab is shown again', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [{ kind: 'item', id: '1', name: 'Only', presenterIds: [] }],
        current: { agendaItemId: '1', topicSpeakers: [] },
      });
      const tab = (hidden: boolean) => (
        <TestMeetingProvider meeting={meeting} user={chairUser}>
          <MeetingTab tab="agenda" hidden={hidden}>
            <AgendaPanel />
          </MeetingTab>
        </TestMeetingProvider>
      );
      const { rerender } = render(tab(false));
      fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
      rerender(tab(true));
      scrollSpy.mockClear();

      rerender(tab(false));
      expect(scrollSpy).toHaveBeenCalledTimes(1);
      expect(scrollSpy.mock.contexts[0]).toBe(screen.getByRole('form', { name: 'Add agenda item' }));
    });

    it('does not scroll when there is no current item', () => {
      const meeting = makeMeeting({
        users: { 'github:a': a },
        agenda: [{ kind: 'item', id: '1', name: 'Only', presenterIds: ['github:a'] }],
        // No current.agendaItemId — meeting hasn't started.
      });

      const { rerender } = render(
        <TestMeetingProvider meeting={meeting}>
          <MeetingTab tab="agenda" hidden>
            <AgendaPanel />
          </MeetingTab>
        </TestMeetingProvider>,
      );
      rerender(
        <TestMeetingProvider meeting={meeting}>
          <MeetingTab tab="agenda" hidden={false}>
            <AgendaPanel />
          </MeetingTab>
        </TestMeetingProvider>,
      );

      expect(scrollSpy).not.toHaveBeenCalled();
    });
  });

  describe('Chair management', () => {
    const otherChair: User = {
      provider: 'github',
      accountId: 'bob',
      handle: 'bob',
      name: 'Bob',
      organisation: '',
      avatarUrl: 'https://github.com/bob.png?size=80',
    };

    /** Open the dialog for managing the chairs. */
    function openManageChairs() {
      fireEvent.click(screen.getByRole('button', { name: 'Manage chairs' }));
      return screen.getByRole('dialog', { name: 'Chairs' });
    }

    it('shows everyone the chairs as avatars named for each chair', () => {
      mockAuthState = { ...mockAuthState, user: null, isAdmin: false };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherChair },
        chairIds: ['github:alice', 'github:bob'],
      });
      renderAgenda(meeting);

      const chairs = screen.getByRole('group', { name: 'Chairs' });
      const avatars = within(chairs).getAllByRole('img');
      expect(avatars.map((a) => a.getAttribute('alt'))).toEqual(['Alice', 'Bob']);
      expect(avatars[0]).toHaveAttribute('title', 'Alice (@alice · github)');
      expect(screen.queryByRole('button', { name: 'Manage chairs' })).not.toBeInTheDocument();
    });

    it('lists the chairs, 1 per line, when their avatars are pressed', () => {
      mockAuthState = { ...mockAuthState, user: null, isAdmin: false };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherChair },
        chairIds: ['github:alice', 'github:bob'],
      });
      renderAgenda(meeting);

      const chairs = screen.getByRole('group', { name: 'Chairs' });
      fireEvent.click(within(chairs).getByRole('button', { name: 'Alice, Bob' }));
      const listed = within(within(chairs).getByRole('list', { name: 'Chairs' })).getAllByRole('listitem');
      expect(listed.map((line) => line.textContent)).toEqual(['Alice (ACME)', 'Bob']);
    });

    it('lists the chairs in the Manage dialog, with Remove on other chairs but not on oneself', () => {
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherChair },
        chairIds: ['github:alice', 'github:bob'],
      });
      renderAgenda(meeting, chairUser);

      const dialog = openManageChairs();
      expect(within(dialog).getByText('Alice')).toBeInTheDocument();
      expect(within(dialog).getByText('Bob')).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Remove chair bob' })).toBeInTheDocument();
      expect(within(dialog).queryByRole('button', { name: 'Remove chair alice' })).not.toBeInTheDocument();
    });

    it('opens the Manage dialog with its title focused, rather than a button', () => {
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherChair },
        chairIds: ['github:alice', 'github:bob'],
      });
      renderAgenda(meeting, chairUser);

      const dialog = openManageChairs();
      expect(within(dialog).getByRole('heading', { name: 'Chairs' })).toHaveFocus();
    });

    it('admins can remove any chair, including themselves', () => {
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: true };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherChair },
        chairIds: ['github:alice', 'github:bob'],
      });
      renderAgenda(meeting, chairUser);

      const dialog = openManageChairs();
      expect(within(dialog).getByRole('button', { name: 'Remove chair alice' })).toBeInTheDocument();
      expect(within(dialog).getByRole('button', { name: 'Remove chair bob' })).toBeInTheDocument();
    });

    it('names a chair who has no username in the button that removes them', () => {
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: true };
      const meeting = makeMeeting({
        users: {
          'github:alice': chairUser,
          'google:12345': { provider: 'google', accountId: '12345', name: 'Carol', organisation: '', avatarUrl: '' },
        },
        chairIds: ['github:alice', 'google:12345'],
      });
      renderAgenda(meeting, chairUser);

      expect(within(openManageChairs()).getByRole('button', { name: 'Remove chair Carol' })).toBeInTheDocument();
    });

    it('admins who are not chairs can manage the chairs too', () => {
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: true };
      renderAgenda(makeMeeting({ users: { 'github:bob': otherChair }, chairIds: ['github:bob'] }), chairUser);

      expect(screen.getByRole('button', { name: 'Manage chairs' })).toBeInTheDocument();
    });

    it('asks for confirmation before removing a chair', () => {
      const emit = vi.fn();
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherChair },
        chairIds: ['github:alice', 'github:bob'],
      });
      renderAgenda(meeting, chairUser, answeringSocket(emit));

      const dialog = openManageChairs();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove chair bob' }));
      expect(dialog).toHaveTextContent('Remove Bob as a chair?');
      expect(emit).not.toHaveBeenCalled();

      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(dialog).not.toHaveTextContent('as a chair?');
      expect(emit).not.toHaveBeenCalled();
    });

    it('asks with the focus on Remove, for whoever pressed the button from the keyboard', () => {
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherChair },
        chairIds: ['github:alice', 'github:bob'],
      });
      renderAgenda(meeting, chairUser);

      const dialog = openManageChairs();
      const remove = within(dialog).getByRole('button', { name: 'Remove chair bob' });
      remove.focus();
      fireEvent.click(remove);
      expect(within(dialog).getByRole('button', { name: 'Remove' })).toHaveFocus();
    });

    it('removes a chair once confirmed, naming only them', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser, 'github:bob': otherChair },
        chairIds: ['github:alice', 'github:bob'],
      });
      renderAgenda(meeting, chairUser, mockSocket);

      const dialog = openManageChairs();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove chair bob' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));

      expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:removeChair', { provider: 'github', accountId: 'bob' });
    });

    it('adds a chair, naming only them', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
      const meeting = makeMeeting({ users: { 'github:alice': chairUser }, chairIds: ['github:alice'] });
      renderAgenda(meeting, chairUser, mockSocket);

      openManageChairs();
      const input = screen.getByLabelText(/add a chair/i);
      fireEvent.change(input, { target: { value: 'newperson' } });
      fireEvent.keyDown(input, { key: 'Enter' });

      // Typed rather than picked, so it is left to the server to resolve.
      expect(emit).toHaveBeenCalledExactlyOnceWith('meeting:addChair', { user: { handle: 'newperson' } });
    });

    // Users may type or paste handles in GitHub-style `@name` form; the
    // chair-add input strips a leading `@` and surrounding whitespace
    // before the username is added.
    it('strips a leading @ and surrounding whitespace from the new chair username', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
      const meeting = makeMeeting({ users: { 'github:alice': chairUser }, chairIds: ['github:alice'] });
      renderAgenda(meeting, chairUser, mockSocket);

      openManageChairs();
      const input = screen.getByLabelText(/add a chair/i);
      fireEvent.change(input, { target: { value: ' @newperson ' } });
      fireEvent.keyDown(input, { key: 'Enter' });

      expect(emit).toHaveBeenCalledWith('meeting:addChair', { user: { handle: 'newperson' } });
    });
  });

  describe('inline edit', () => {
    // Edit the presenters of an existing item via the chip combobox: each
    // typed-and-Enter'd handle is normalised before becoming a token.
    it('strips a leading @ and surrounding whitespace from edited presenters', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [{ kind: 'item', id: '1', name: 'Topic', presenterIds: ['github:alice'] }],
      });
      renderAgenda(meeting, chairUser, mockSocket);

      // Open the inline edit form on the only item
      chooseRowAction('Topic', 'Edit');

      // Drop the auto-prefilled 'alice' chip, then add three new ones.
      fireEvent.click(screen.getByLabelText('Remove alice'));
      const presentersInput = screen.getByLabelText('Presenters');
      for (const raw of [' @alice ', ' @ bob', 'charlie']) {
        fireEvent.change(presentersInput, { target: { value: raw } });
        fireEvent.keyDown(presentersInput, { key: 'Enter' });
      }

      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:edit', {
        id: '1',
        presenters: [{ handle: 'alice' }, { handle: 'bob' }, { handle: 'charlie' }],
      });
    });

    /** Render a chair's view of a completed item that took 10m 40s, with a later current item. */
    function renderPastItemForEditing() {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [
          {
            kind: 'item',
            id: '1',
            name: 'Done',
            presenterIds: ['github:alice'],
            durationMs: 10 * MS_PER_MINUTE + 40_000,
          },
          { kind: 'item', id: '2', name: 'Now', presenterIds: ['github:alice'] },
        ],
        current: { agendaItemId: '2', topicSpeakers: [] },
      });
      renderAgenda(meeting, chairUser, mockSocket);
      chooseRowAction('Done', 'Edit');
      return emit;
    }

    it('keeps an exact realised duration when only the name is edited', () => {
      const emit = renderPastItemForEditing();

      // The field shows the rounded minutes…
      expect(screen.getByLabelText('Duration in minutes')).toHaveValue(11);
      fireEvent.change(screen.getByLabelText('Agenda item name'), { target: { value: 'Done (renamed)' } });
      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

      // …but saving without touching it leaves the exact value alone, and
      // the presenters too, which another chair may have changed meanwhile.
      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:edit', { id: '1', name: 'Done (renamed)' });
    });

    it('closes without sending anything when nothing was changed', () => {
      const emit = renderPastItemForEditing();
      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
      expect(emit).not.toHaveBeenCalled();
      expect(screen.queryByLabelText('Agenda item name')).not.toBeInTheDocument();
    });

    it('cancels an edit of an item or a session on Escape, sending nothing', () => {
      const emit = vi.fn();
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [
          { kind: 'session', id: 's1', name: 'Morning', capacity: 60 },
          { kind: 'item', id: '1', name: 'Item', presenterIds: ['github:alice'] },
        ],
      });
      renderAgenda(meeting, chairUser, { emit, on: vi.fn(), off: vi.fn() } as unknown as TypedSocket);

      for (const [menu, field] of [
        ['Actions for Item', 'Agenda item name'],
        ['Actions for session Morning', 'Session name'],
      ]) {
        chooseMenuAction(menu, 'Edit');
        fireEvent.change(screen.getByLabelText(field), { target: { value: 'Changed' } });
        fireEvent.keyDown(screen.getByLabelText(field), { key: 'Escape' });
        expect(screen.queryByLabelText(field)).not.toBeInTheDocument();
      }
      expect(emit).not.toHaveBeenCalled();
    });

    it('includes a presenter typed but not yet added to the list when saving an item', () => {
      const emit = renderPastItemForEditing();
      fireEvent.change(screen.getByLabelText('Presenters'), { target: { value: 'bob' } });
      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:edit', {
        id: '1',
        presenters: [{ provider: 'github', accountId: 'alice' }, { handle: 'bob' }],
      });
    });

    it('sends only what was changed of a session', () => {
      const emit = vi.fn();
      mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [{ kind: 'session', id: 's1', name: 'Morning', capacity: 90 }],
      });
      renderAgenda(meeting, chairUser, answeringSocket(emit));

      chooseRowAction('session Morning', 'Edit');
      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
      expect(emit).not.toHaveBeenCalled();

      chooseRowAction('session Morning', 'Edit');
      fireEvent.change(screen.getByLabelText('Session capacity in minutes'), { target: { value: '120' } });
      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
      expect(emit).toHaveBeenCalledExactlyOnceWith('session:edit', { id: 's1', capacity: 120 });
    });

    it('sends the new whole minutes when the duration is edited', () => {
      const emit = renderPastItemForEditing();

      fireEvent.change(screen.getByLabelText('Duration in minutes'), { target: { value: '12' } });
      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:edit', { id: '1', duration: 12 });
    });

    it('sends null when the duration field is cleared', () => {
      const emit = renderPastItemForEditing();

      fireEvent.change(screen.getByLabelText('Duration in minutes'), { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:edit', { id: '1', duration: null });
    });
  });

  describe('exact durations', () => {
    it('displays a realised duration rounded to the nearest minute', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          {
            kind: 'item',
            id: 'a',
            name: 'Under',
            presenterIds: ['github:alice'],
            durationMs: 4 * MS_PER_MINUTE + 29_999,
          },
          {
            kind: 'item',
            id: 'b',
            name: 'Over',
            presenterIds: ['github:alice'],
            durationMs: 6 * MS_PER_MINUTE + 30_000,
          },
          { kind: 'item', id: 'c', name: 'Now', presenterIds: ['github:alice'] },
        ],
        current: { agendaItemId: 'c', topicSpeakers: [] },
      });
      renderAgenda(meeting);

      expect(screen.getByLabelText('Duration: 4m')).toHaveTextContent('4m');
      expect(screen.getByLabelText('Duration: 7m')).toHaveTextContent('7m');
    });

    it('does not report a session overflowing by less than 30s (issue #70)', () => {
      // Three completed items of 10m 25s each: 31m 15s in a 31m session,
      // with the current (unestimated) item still inside the run so the
      // in-list overflow indicators would show if the run overflowed.
      // Rounding each item up to 11m would have reported a 2m overflow.
      const tenMinutesTwentyFive = 10 * MS_PER_MINUTE + 25_000;
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Block', capacity: 31 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'], durationMs: tenMinutesTwentyFive },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'], durationMs: tenMinutesTwentyFive },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: ['github:alice'], durationMs: tenMinutesTwentyFive },
          { kind: 'item', id: 'd', name: 'Now', presenterIds: ['github:alice'] },
        ],
        current: { agendaItemId: 'd', topicSpeakers: [] },
      });
      const { container } = renderAgenda(meeting);

      expect(screen.queryByText(/over/i)).not.toBeInTheDocument();
      expect(container.querySelector('[aria-label="Over capacity"]')).toBeNull();
      for (const name of ['First', 'Second', 'Third']) {
        expect(screen.getByTitle(`${name} · 10m`)).not.toHaveAttribute('data-fill', 'over');
      }
      const header = screen.getByText('Block').closest('li');
      expect(header).toHaveTextContent('0m free of 31m');
    });

    it('computes overflow from the exact sum of realised durations', () => {
      // Three completed items of 10m 40s each (32m exactly) in a 30m
      // session, with the current item still inside the run. Rounding each
      // item up to 11m would have reported 33m and an overflow of 3m.
      const tenMinutesForty = 10 * MS_PER_MINUTE + 40_000;
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Block', capacity: 30 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'], durationMs: tenMinutesForty },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'], durationMs: tenMinutesForty },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: ['github:alice'], durationMs: tenMinutesForty },
          { kind: 'item', id: 'd', name: 'Now', presenterIds: ['github:alice'] },
        ],
        current: { agendaItemId: 'd', topicSpeakers: [] },
      });
      renderAgenda(meeting);

      const header = screen.getByText('Block').closest('li');
      expect(header).toHaveTextContent('2m over 30m');
      // Only the third item runs past the capacity.
      expect(screen.getByLabelText('Duration: 11m, over the session’s capacity')).toBeInTheDocument();
      expect(screen.getAllByLabelText('Duration: 11m')).toHaveLength(2);
    });
  });

  it('labels agenda item controls with the plain, localised item name', () => {
    // Plain text collapses whitespace, including the narrow no-break space
    // some locales put before AM or PM.
    const local = formatLocalDateTime(Date.UTC(2026, 11, 8, 15), { hasSeconds: false }).replace(/\s+/g, ' ');
    const meeting = makeMeeting({
      users: { 'github:alice': chairUser },
      chairIds: ['github:alice'],
      agenda: [{ kind: 'item', id: 'a', name: '**Break** until 2026-12-08T15:00Z', presenterIds: [] }],
    });
    renderAgenda(meeting, chairUser);
    expect(screen.getByRole('button', { name: `Actions for Break until ${local}` })).toBeInTheDocument();
  });

  describe('sessions', () => {
    it('opens a session form at the end of the agenda and emits session:add on submit', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeMeeting({ users: { 'github:alice': chairUser }, chairIds: ['github:alice'] });
      renderAgenda(meeting, chairUser, mockSocket);

      fireEvent.click(screen.getByRole('button', { name: 'Add session' }));
      expect(screen.getByLabelText(/session name/i)).toHaveFocus();
      fireEvent.change(screen.getByLabelText(/session name/i), { target: { value: 'Morning block' } });
      fireEvent.change(screen.getByLabelText(/^capacity$/i), { target: { value: '90' } });
      fireEvent.submit(screen.getByLabelText(/session name/i));

      expect(emit).toHaveBeenCalledWith('session:add', { name: 'Morning block', capacity: 90 });
      expect(emit.mock.calls[0][1]).not.toHaveProperty('afterId');
    });

    it('renders a session header with how much of its capacity is free', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Morning', capacity: 90 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'], durationMs: 45 * MS_PER_MINUTE },
        ],
      });
      renderAgenda(meeting);

      // "Morning" session header present (rendered in upper case by Tailwind
      // but the text node itself preserves the original casing).
      const header = screen.getByText('Morning').closest('li');
      expect(header).toHaveTextContent('30m free of 1h 30m');
      // The time the run takes follows from those two, so isn't given.
      expect(header).not.toHaveTextContent('1h of');
    });

    it('draws a capacity bar with a piece per item, lighter for past items', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Morning', capacity: 90 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: [], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: [], durationMs: 30 * MS_PER_MINUTE },
        ],
        current: { agendaItemId: 'b', topicSpeakers: [] },
      });
      renderAgenda(meeting);

      const first = screen.getByTitle('First · 15m');
      const second = screen.getByTitle('Second · 30m');
      expect(parseFloat(first.style.width)).toBeCloseTo((15 / 90) * 100);
      expect(parseFloat(second.style.left)).toBeCloseTo((15 / 90) * 100);
      expect(first).toHaveAttribute('data-past');
      expect(second).not.toHaveAttribute('data-past');
    });

    it("draws the current item's piece of the capacity bar apart from the items around it", () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Morning', capacity: 90 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: [], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: [], durationMs: 30 * MS_PER_MINUTE },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: [], durationMs: 10 * MS_PER_MINUTE },
          { kind: 'session', id: 's2', name: 'Afternoon', capacity: 90 },
          { kind: 'item', id: 'd', name: 'Fourth', presenterIds: [], durationMs: 20 * MS_PER_MINUTE },
        ],
        current: { agendaItemId: 'b', topicSpeakers: [] },
      });
      renderAgenda(meeting);

      expect(screen.getByTitle('Second · 30m')).toHaveAttribute('data-fill', 'current');
      // The items around it, including the first of a session yet to come.
      for (const title of ['First · 15m', 'Third · 10m', 'Fourth · 20m']) {
        expect(screen.getByTitle(title)).toHaveAttribute('data-fill', 'other');
      }
    });

    it("draws the current item's piece as its own up to the capacity, and as time over past it", () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Tight', capacity: 30 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: [], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: [], durationMs: 20 * MS_PER_MINUTE },
        ],
        current: { agendaItemId: 'b', topicSpeakers: [] },
      });
      renderAgenda(meeting);

      const [within, past] = screen.getAllByTitle('Second · 20m');
      expect(within).toHaveAttribute('data-fill', 'current');
      expect(past).toHaveAttribute('data-fill', 'over');
    });

    it('renders a session name as markdown, with date-times in local time', () => {
      const name = '**Day 1** 2026-12-08T10:00[America/New_York]';
      const local = formatLocalDateTime(Date.UTC(2026, 11, 8, 15), { hasSeconds: false });
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [{ kind: 'session', id: 's1', name, capacity: 90 }],
      });
      const { container } = renderAgenda(meeting, chairUser);

      expect(screen.getByText('Day 1').tagName).toBe('STRONG');
      const time = container.querySelector('time[datetime="2026-12-08T15:00:00.000Z"]');
      expect(time?.textContent).toBe(local);
      expect(time?.getAttribute('title')).toBe('2026-12-08T10:00[America/New_York]');
      // The header truncates, so its tooltip repeats the name as plain text.
      // Plain text collapses whitespace, including the narrow no-break space
      // some locales put before AM or PM.
      const plainLocal = local.replace(/\s+/g, ' ');
      expect(time?.closest('[title^="Day 1"]')).toHaveAttribute('title', `Day 1 ${plainLocal}`);
      expect(screen.getByRole('button', { name: `Actions for session Day 1 ${plainLocal}` })).toBeInTheDocument();
    });

    it('says how far over capacity an overflowing run is', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Tight', capacity: 30 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: ['github:alice'], durationMs: 10 * MS_PER_MINUTE },
        ],
      });
      renderAgenda(meeting);

      // The first two items fill the 30m capacity exactly; the third runs 10m over.
      expect(screen.getByText('Tight').closest('li')).toHaveTextContent('10m over 30m');
      expect(screen.getByText('Tight').closest('li')).not.toHaveTextContent('free');
      expect(screen.getByLabelText('Estimate: 10m, over the session’s capacity')).toBeInTheDocument();
      expect(screen.getAllByLabelText('Estimate: 15m')).toHaveLength(2);
      // As in the bar, where all of the third is past the capacity.
      expect(screen.getByTitle('Second · 15m')).not.toHaveAttribute('data-fill', 'over');
      expect(screen.getByTitle('Third · 10m')).toHaveAttribute('data-fill', 'over');
    });

    it('covers the whole of an overflowing run, showing what is past a mark labelled with the capacity as over it', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Tight', capacity: 30 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'], durationMs: 20 * MS_PER_MINUTE },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
        ],
      });
      renderAgenda(meeting);

      // 50 minutes in all, of which the last 5 of the second and all of the
      // third are past the capacity.
      const [second, secondPast] = screen.getAllByTitle('Second · 20m');
      const third = screen.getByTitle('Third · 15m');
      for (const piece of [screen.getByTitle('First · 15m'), second]) {
        expect(piece).not.toHaveAttribute('data-fill', 'over');
      }
      for (const piece of [secondPast, third]) expect(piece).toHaveAttribute('data-fill', 'over');
      expect(parseFloat(secondPast.style.left)).toBeCloseTo(60);
      expect(parseFloat(secondPast.style.width)).toBeCloseTo(10);
      expect(parseFloat(third.style.width)).toBeCloseTo(30);

      expect(parseFloat(screen.getByTitle('Capacity · 30m').style.left)).toBeCloseTo(60);
      // Once beside "20m over", and once beneath the mark.
      expect(within(screen.getByText('Tight').closest('li')!).getAllByText('30m')).toHaveLength(2);
    });

    it('marks no capacity on the bar of a run that fits, whose end is the capacity', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Full', capacity: 30 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'], durationMs: 30 * MS_PER_MINUTE },
        ],
      });
      renderAgenda(meeting);

      expect(screen.getByTitle('First · 30m')).toBeInTheDocument();
      expect(screen.queryByTitle(/^Capacity/)).not.toBeInTheDocument();
    });

    it('renders an "over capacity" subsection divider before the first overflowing item', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Tight', capacity: 30 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: ['github:alice'], durationMs: 10 * MS_PER_MINUTE },
        ],
      });
      const { container } = renderAgenda(meeting);

      const overflowHeader = container.querySelector('[aria-label="Over capacity"]');
      expect(overflowHeader).not.toBeNull();
      // The overflow header must sit between the last contained item ("Second")
      // and the first overflowing item ("Third"), inside the agenda list.
      const list = container.querySelector('ol[aria-label="Agenda items"]');
      expect(list).not.toBeNull();
      const children = Array.from(list!.children);
      const overflowIndex = children.findIndex((el) => el.getAttribute('aria-label') === 'Over capacity');
      const secondIndex = children.findIndex((el) => (el.textContent ?? '').includes('Second'));
      const thirdIndex = children.findIndex((el) => (el.textContent ?? '').includes('Third'));
      expect(overflowIndex).toBeGreaterThan(secondIndex);
      expect(overflowIndex).toBeLessThan(thirdIndex);
    });

    it('does not render an "over capacity" subsection divider when the run fits', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Roomy', capacity: 60 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
        ],
      });
      const { container } = renderAgenda(meeting);

      expect(container.querySelector('[aria-label="Over capacity"]')).toBeNull();
    });

    it('hides the overflow indicators for a concluded (past-final) session, whose header gives only the time it took', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Tight', capacity: 30 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: ['github:alice'], durationMs: 10 * MS_PER_MINUTE },
        ],
        // Concluded: chair advanced past the last item, so every session is past.
        current: { topicSpeakers: [], startedAt: '2026-04-01T10:00:00.000Z' },
      });
      const { container } = renderAgenda(meeting);

      // The header gives the time the run took, in plain text: a past
      // session's capacity no longer matters.
      const header = screen.getByText('Tight').closest('li');
      expect(header).toHaveTextContent('40m used');
      expect(header).not.toHaveTextContent(/over|free|30m/);
      expect(screen.getByText('40m used')).not.toHaveClass('text-red-700');
      // Its bar still marks where the capacity ended, without the label that
      // the header's text was found above not to have.
      expect(screen.getByTitle('Capacity · 30m')).toBeInTheDocument();
      // The auto-inserted divider and the red duration are gone too.
      expect(container.querySelector('[aria-label="Over capacity"]')).toBeNull();
      expect(screen.queryByLabelText(/over the session’s capacity/)).toBeNull();
    });

    it('hides the overflow indicators once the meeting advances past the session run', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Tight', capacity: 30 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: ['github:alice'], durationMs: 10 * MS_PER_MINUTE },
          { kind: 'session', id: 's2', name: 'Later', capacity: 60 },
          { kind: 'item', id: 'd', name: 'Fourth', presenterIds: ['github:alice'], durationMs: 5 * MS_PER_MINUTE },
        ],
        // Current item sits in the later session's run, so 'Tight' is fully past.
        current: { agendaItemId: 'd', topicSpeakers: [] },
      });
      const { container } = renderAgenda(meeting);

      expect(screen.getByText('Tight').closest('li')).toHaveTextContent('40m used');
      expect(screen.getByText('Tight').closest('li')).not.toHaveTextContent('over');
      // The session it's in now is current, so it still counts down.
      expect(screen.getByText('Later').closest('li')).toHaveTextContent('55m free of 1h');
      expect(container.querySelector('[aria-label="Over capacity"]')).toBeNull();
      expect(screen.queryByLabelText(/over the session’s capacity/)).toBeNull();
    });

    it('keeps the in-list overflow indicators while the session is current', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'session', id: 's1', name: 'Tight', capacity: 30 },
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'], durationMs: 15 * MS_PER_MINUTE },
          { kind: 'item', id: 'c', name: 'Third', presenterIds: ['github:alice'], durationMs: 10 * MS_PER_MINUTE },
        ],
        // Current item is inside the run, so the session is current, not past.
        current: { agendaItemId: 'b', topicSpeakers: [] },
      });
      const { container } = renderAgenda(meeting);

      expect(container.querySelector('[aria-label="Over capacity"]')).not.toBeNull();
      expect(screen.getByLabelText('Estimate: 10m, over the session’s capacity')).toBeInTheDocument();
    });

    describe("the current item's overrun", () => {
      const START = Date.UTC(2026, 4, 1, 9);
      beforeEach(() => {
        vi.useFakeTimers();
      });
      afterEach(() => {
        vi.useRealTimers();
      });

      /**
       * A 2-hour session, 19 minutes of which are over, with item b current and
       * 2 items to come. `b` is item b's duration in minutes, if it has one.
       */
      const meetingAt = (currentId: string, b?: number) =>
        makeMeeting({
          agenda: [
            { kind: 'session', id: 's1', name: 'Morning', capacity: 120 },
            { kind: 'item', id: 'a', name: 'First', presenterIds: [], durationMs: 19 * MS_PER_MINUTE },
            {
              kind: 'item',
              id: 'b',
              name: 'Second',
              presenterIds: [],
              durationMs: b === undefined ? undefined : b * MS_PER_MINUTE,
            },
            { kind: 'item', id: 'c', name: 'Third', presenterIds: [], durationMs: 45 * MS_PER_MINUTE },
            { kind: 'item', id: 'd', name: 'Fourth', presenterIds: [], durationMs: 75 * MS_PER_MINUTE },
          ],
          current: { agendaItemId: currentId, agendaItemStartTime: new Date(START).toISOString(), topicSpeakers: [] },
        });
      const setMinutesIn = (minutes: number) => vi.setSystemTime(START + minutes * MS_PER_MINUTE);
      const header = () => screen.getByText('Morning').closest('li');
      /** The names of the items, with the overflow divider where it comes among them. */
      const order = () =>
        within(screen.getByRole('list', { name: 'Agenda items' }))
          .getAllByText(/^(First|Second|Third|Fourth|over capacity)$/)
          .map((el) => el.textContent?.replace(/[↓]/g, ''));

      it('is counted in its session as it happens, and drawn after its estimate in the bar', () => {
        setMinutesIn(20);
        renderAgenda(meetingAt('b', 30));
        expect(header()).toHaveTextContent('49m over 2h');
        expect(screen.queryByTitle(/Second · .* over/)).not.toBeInTheDocument();

        // A second more than needed, as the clock ticks just after the minute.
        act(() => vi.advanceTimersByTime(32 * MS_PER_MINUTE + 1000));
        expect(header()).toHaveTextContent('1h 11m over 2h');
        const estimate = screen.getByTitle('Second · 30m');
        const overrun = screen.getByTitle('Second · 22m over');
        expect(estimate).toHaveAttribute('data-fill', 'current');
        expect(overrun).toHaveAttribute('data-fill', 'over');
        // Along the whole run: 19 + 52 + 45 + 75 minutes.
        expect(parseFloat(estimate.style.width)).toBeCloseTo((30 / 191) * 100);
        expect(parseFloat(overrun.style.left)).toBeCloseTo((49 / 191) * 100);
        expect(parseFloat(overrun.style.width)).toBeCloseTo((22 / 191) * 100);
        expect(parseFloat(screen.getByTitle('Third · 45m').style.left)).toBeCloseTo((71 / 191) * 100);
        expect(parseFloat(screen.getByTitle('Capacity · 2h').style.left)).toBeCloseTo((120 / 191) * 100);
      });

      it('redraws only the header of the session that has it', () => {
        setMinutesIn(40);
        const meeting = meetingAt('b', 30);
        const morning = countReads(meeting.agenda[0], 'name');
        const afternoon = countReads<AgendaEntry>(
          { kind: 'session', id: 's2', name: 'Afternoon', capacity: 60 },
          'name',
        );
        const agenda = [morning.counted, ...meeting.agenda.slice(1, 4), afternoon.counted, ...meeting.agenda.slice(4)];
        renderAgenda({ ...meeting, agenda });
        const before = { morning: morning.reads(), afternoon: afternoon.reads() };
        act(() => vi.advanceTimersByTime(5 * MS_PER_MINUTE));
        expect(header()).toHaveTextContent('11m free of 2h');
        expect(morning.reads()).toBeGreaterThan(before.morning);
        expect(afternoon.reads()).toBe(before.afternoon);
      });

      it('moves the overflow divider up to the first item that no longer fits', () => {
        // The first 3 items take 119 minutes once the second has had 55.
        setMinutesIn(55);
        renderAgenda(meetingAt('b', 30));
        expect(order()).toEqual(['First', 'Second', 'Third', 'over capacity', 'Fourth']);

        act(() => vi.advanceTimersByTime(2 * MS_PER_MINUTE));
        expect(order()).toEqual(['First', 'Second', 'over capacity', 'Third', 'Fourth']);
        expect(screen.getByLabelText('Estimate: 45m, over the session’s capacity')).toBeInTheDocument();
      });

      it("leaves the session's total where it was when the chair moves on", () => {
        setMinutesIn(52);
        const { unmount } = renderAgenda(meetingAt('b', 30));
        const before = header()?.textContent;
        expect(before).toContain('1h 11m over 2h');
        unmount();

        // The server gives the finished item the time that it took.
        const advanced = meetingAt('c', 52);
        advanced.current.agendaItemStartTime = new Date().toISOString();
        renderAgenda(advanced);
        expect(header()?.textContent).toBe(before);
      });

      it('counts the time taken by an item without an estimate, which has none to run over', () => {
        setMinutesIn(12);
        renderAgenda(meetingAt('b'));
        // 19 + 12 + 45 + 75 minutes.
        expect(header()).toHaveTextContent('31m over 2h');
        expect(screen.getByTitle('Second · 12m')).toHaveAttribute('data-fill', 'current');
      });
    });

    it('numbers agenda items sequentially, skipping session headers', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        agenda: [
          { kind: 'item', id: 'a', name: 'First', presenterIds: ['github:alice'] },
          { kind: 'session', id: 's1', name: 'Block', capacity: 30 },
          { kind: 'item', id: 'b', name: 'Second', presenterIds: ['github:alice'] },
        ],
      });
      renderAgenda(meeting);

      // Items should be numbered 1, 2 — not 1, 3 — even though a session
      // sits between them in the list.
      expect(screen.getByText('1')).toBeInTheDocument();
      expect(screen.getByText('2')).toBeInTheDocument();
      expect(screen.queryByText('3')).not.toBeInTheDocument();
    });

    it('deletes a session at once when Delete is chosen before the meeting starts', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [{ kind: 'session', id: 's1', name: 'Block', capacity: 30 }],
      });
      renderAgenda(meeting, chairUser, mockSocket);

      chooseMenuAction('Actions for session Block', 'Delete');
      expect(emit).toHaveBeenCalledExactlyOnceWith('session:delete', { id: 's1' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  describe('agenda file import', () => {
    it('offers both imports when the agenda already has items', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [{ kind: 'item', id: '1', name: 'Existing', presenterIds: ['github:alice'] }],
      });
      renderAgenda(meeting, chairUser);

      expect(menuActions('More ways to add')).toEqual(
        expect.arrayContaining(['Import from URL…', 'Import from file…']),
      );
    });

    it('opens the file picker from the menu', () => {
      renderAgenda(
        makeMeeting({
          users: { 'github:alice': chairUser },
          chairIds: ['github:alice'],
          agenda: [{ kind: 'item', id: '1', name: 'Existing', presenterIds: [] }],
        }),
        chairUser,
      );
      const click = vi.spyOn(screen.getByLabelText('Agenda file'), 'click').mockImplementation(() => {});
      chooseAddAction('Import from file…');
      expect(click).toHaveBeenCalledOnce();
    });

    it('says that an import is under way instead of starting another', async () => {
      // A document that is never read.
      stubFetch(() => new Promise<Response>(() => {}));
      renderAgenda(chairedMeeting(), chairUser);
      await chooseFile([]);

      const again = screen.getByRole('button', { name: 'Choose file' });
      expectUnavailable(again, 'An import is under way.');
      const click = vi.spyOn(screen.getByLabelText('Agenda file'), 'click').mockImplementation(() => {});
      fireEvent.click(again);
      expect(click).not.toHaveBeenCalled();
      expectExplained('An import is under way.');
    });

    it('sends the file to be read, adding nothing yet', async () => {
      const fetchMock = stubFetch(async () => Response.json({ entries: [{ type: 'topic', name: 'Imported' }] }));
      renderAgenda(chairedMeeting(), chairUser);
      const source = await chooseFile([{ type: 'topic', name: 'Imported' }]);

      expect(requests(fetchMock)).toEqual([['/api/meetings/meet-123/read-agenda-file', { source }]]);
      expect(importDialog()).toBeInTheDocument();
    });

    it('reads a file chosen after somebody else adds the first entry', async () => {
      const fetchMock = stubFetch(async () => Response.json({ entries: [{ type: 'topic', name: 'Imported' }] }));
      const { rerender } = renderAgenda(chairedMeeting(), chairUser);
      const field = screen.getByLabelText('Agenda file');

      rerender(
        <TestMeetingProvider
          meeting={chairedMeeting([{ kind: 'item', id: '1', name: 'Existing', presenterIds: [] }])}
          user={chairUser}
        >
          <SocketContext value={null}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>,
      );
      const source = await chooseFile([{ type: 'topic', name: 'Imported' }], field);

      expect(requests(fetchMock)).toEqual([['/api/meetings/meet-123/read-agenda-file', { source }]]);
      expect(importDialog()).toBeInTheDocument();
    });

    it('shows an error alert when file import fails', async () => {
      const fetchMock = vi.fn(async () => Response.json({ error: 'Invalid agenda file' }, { status: 400 }));
      vi.stubGlobal('fetch', fetchMock);

      try {
        renderAgenda(chairedMeeting(), chairUser);

        const file = new File(['[]'], 'agenda.json', { type: 'application/json' });
        await act(async () => {
          fireEvent.change(screen.getByLabelText('Agenda file'), { target: { files: [file] } });
          await Promise.resolve();
        });

        expect(await screen.findByRole('alert')).toHaveTextContent('Invalid agenda file');
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  describe('agenda URL import', () => {
    it('offers to slot items into sessions only while the agenda has a session', () => {
      const slot = 'Slot into sessions with time free';
      const { unmount } = renderAgenda(chairedMeeting(), chairUser);
      fireEvent.click(screen.getByRole('button', { name: 'Import from URL' }));
      expect(screen.queryByLabelText(slot)).not.toBeInTheDocument();
      unmount();

      renderAgenda(
        makeMeeting({
          users: { 'github:alice': chairUser },
          chairIds: ['github:alice'],
          agenda: [{ kind: 'item', id: '1', name: 'Existing', presenterIds: [] }],
        }),
        chairUser,
      );
      chooseAddAction('Import from URL…');
      expect(screen.queryByLabelText(slot)).not.toBeInTheDocument();
    });

    const url = 'https://github.com/tc39/agendas/blob/main/2026/03.md';
    const found: AgendaDocumentEntry[] = [{ type: 'topic', name: 'Imported' }];

    /** Fill in the form's URL, and submit it. */
    async function submitUrl() {
      fireEvent.change(screen.getByLabelText('Agenda markdown URL'), { target: { value: url } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Import' }));
      });
    }

    it.each([
      ['asks for the items to be slotted into sessions when the checkbox is ticked', true],
      ['does not ask for that when it isn’t', false],
    ])('%s', async (_, slot) => {
      const fetchMock = stubFetch(async () => Response.json({ entries: found }));
      renderAgenda(chairedMeeting([{ kind: 'session', id: 's1', name: 'Morning', capacity: 60 }]), chairUser);
      chooseAddAction('Import from URL…');
      expect(screen.getByLabelText('Agenda markdown URL')).toHaveFocus();
      if (slot) fireEvent.click(screen.getByLabelText('Slot into sessions with time free'));
      await submitUrl();
      await add('Add 1 item');

      expect(requests(fetchMock)).toEqual([
        ['/api/meetings/meet-123/read-agenda', { url }],
        ['/api/meetings/meet-123/import-agenda', { entries: found, slotIntoSessions: slot }],
      ]);
      // It has done its job.
      expect(screen.queryByLabelText('Agenda markdown URL')).not.toBeInTheDocument();
    });

    it('doesn’t slot what is imported from a file instead, though the checkbox is ticked', async () => {
      const fetchMock = stubFetch(async () => Response.json({ entries: found }));
      renderAgenda(chairedMeeting([{ kind: 'session', id: 's1', name: 'Morning', capacity: 60 }]), chairUser);
      chooseAddAction('Import from URL…');
      fireEvent.click(screen.getByLabelText('Slot into sessions with time free'));
      await chooseFile(found);
      await add('Add 1 item');
      expect(requests(fetchMock).at(-1)![1]).toEqual({ entries: found, slotIntoSessions: false });
    });

    it('keeps the URL when the import is cancelled, as it may be the wrong one', async () => {
      const fetchMock = stubFetch(async () => Response.json({ entries: found }));
      renderAgenda(chairedMeeting(), chairUser);
      fireEvent.click(screen.getByRole('button', { name: 'Import from URL' }));
      await submitUrl();
      fireEvent.click(within(importDialog()).getByRole('button', { name: 'Cancel' }));

      expect(document.querySelector('dialog[open]')).toBeNull();
      expect(screen.getByLabelText('Agenda markdown URL')).toHaveValue(url);
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    // Its green outline would say that nothing is wrong with the URL.
    it('marks the URL as refused for as long as it says that it couldn’t be read', async () => {
      stubFetch(async () => Response.json({ error: 'Couldn’t read the agenda.' }, { status: 400 }));
      renderAgenda(chairedMeeting(), chairUser);
      fireEvent.click(screen.getByRole('button', { name: 'Import from URL' }));
      const field = screen.getByLabelText('Agenda markdown URL');
      expect(field).not.toHaveAttribute('data-refused');
      await submitUrl();
      expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t read the agenda.');
      expect(field).toHaveAttribute('data-refused');

      stubFetch(() => new Promise<Response>(() => {}));
      await submitUrl();
      expect(field).not.toHaveAttribute('data-refused');
    });

    it('opens nothing once the form has been cancelled while the document was being read', async () => {
      let answer!: (res: Response) => void;
      stubFetch(() => new Promise<Response>((resolve) => (answer = resolve)));
      renderAgenda(chairedMeeting(), chairUser);
      fireEvent.click(screen.getByRole('button', { name: 'Import from URL' }));
      await submitUrl();
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      // It can be started again at once.
      expectAvailable(screen.getByRole('button', { name: 'Import from URL' }));
      await act(async () => answer(Response.json({ entries: found })));

      expect(document.querySelector('dialog[open]')).toBeNull();
    });
  });

  describe('choosing what an import adds', () => {
    const morning: AgendaDocumentEntry = { type: 'session', name: 'Morning', capacity: 120 };
    const welcome: AgendaDocumentEntry = { type: 'topic', name: 'Welcome', presenters: ['Alice'], duration: 10 };
    const late: AgendaDocumentEntry = {
      type: 'topic',
      name: 'Late addition',
      presenters: ['Bob', 'Carol'],
      duration: 90,
    };
    const agenda: AgendaEntry[] = [
      { kind: 'session', id: 's1', name: 'Morning', capacity: 120 },
      { kind: 'item', id: 'a', name: 'Welcome', presenterIds: [] },
    ];

    /** Import `entries` into `meeting`, as far as the dialog. The server then answers `added` to adding them. */
    async function openDialog(
      entries: AgendaDocumentEntry[],
      meeting: MeetingState = chairedMeeting(),
      added: () => Response | Promise<Response> = () => Response.json({ imported: 0, sessions: 0 }),
    ) {
      const fetchMock = stubFetch(async (endpoint) =>
        String(endpoint).endsWith('/import-agenda') ? added() : Response.json({ entries }),
      );
      const { rerender } = renderAgenda(meeting, chairUser);
      await chooseFile(entries);
      fetchMock.mockClear();
      return {
        fetchMock,
        /** Has the agenda become `agenda`, as by another chair's doing. */
        setAgenda: (agenda: AgendaEntry[]) =>
          rerender(
            <TestMeetingProvider meeting={{ ...meeting, agenda }} user={chairUser}>
              <SocketContext value={null}>
                <AgendaPanel />
              </SocketContext>
            </TestMeetingProvider>,
          ),
      };
    }

    /** What each row of the dialog says, after "x " if it is ticked or "- " if not. */
    const rows = () =>
      within(importDialog())
        .getAllByRole('checkbox')
        .map((box) => `${(box as HTMLInputElement).checked ? 'x' : '-'} ${box.closest('label')!.textContent}`);
    const tick = (name: RegExp) => fireEvent.click(within(importDialog()).getByRole('checkbox', { name }));

    it('lists everything, ticked, when none of it is on the agenda', async () => {
      const { fetchMock } = await openDialog([morning, welcome, late]);

      expect(rows()).toEqual(['x Session: Morning2h', 'x WelcomeAlice · 10m', 'x Late additionBob, Carol · 1h 30m']);
      expect(importDialog()).toHaveAccessibleDescription(
        '2 items and 1 session. Untick any that you don’t want to add.',
      );
      // Where a stray Enter adds nothing.
      expect(within(importDialog()).getByRole('heading', { name: 'Import agenda' })).toHaveFocus();

      await add('Add 2 items and 1 session');
      expect(requests(fetchMock)).toEqual([
        ['/api/meetings/meet-123/import-agenda', { entries: [morning, welcome, late], slotIntoSessions: false }],
      ]);
      expect(document.querySelector('dialog[open]')).toBeNull();
    });

    it('can be used again for the next import', async () => {
      const { fetchMock } = await openDialog([welcome, late]);
      tick(/^Welcome/);
      await add('Add 1 item');
      await chooseFile([welcome, late]);
      expect(rows()).toEqual(['x WelcomeAlice · 10m', 'x Late additionBob, Carol · 1h 30m']);
      await add('Add 2 items');
      expect(requests(fetchMock).at(-1)![1]).toMatchObject({ entries: [welcome, late] });
      expect(document.querySelector('dialog[open]')).toBeNull();
    });

    it('opens once the tab is shown again, if another was chosen while the document was read', async () => {
      let answer!: (res: Response) => void;
      stubFetch(() => new Promise<Response>((resolve) => (answer = resolve)));
      const tab = (hidden: boolean) => (
        <TestMeetingProvider meeting={chairedMeeting()} user={chairUser}>
          <MeetingTab tab="agenda" hidden={hidden}>
            <AgendaPanel />
          </MeetingTab>
        </TestMeetingProvider>
      );
      const { rerender } = render(tab(false));
      await chooseFile([late]);
      rerender(tab(true));
      await act(async () => answer(Response.json({ entries: [late] })));
      expect(document.querySelector('dialog[open]')).toBeNull();

      rerender(tab(false));
      expect(rows()).toEqual(['x Late additionBob, Carol · 1h 30m']);
    });

    it('puts what is new first, and leaves what is on the agenda already unticked', async () => {
      const { fetchMock } = await openDialog([morning, welcome, late], chairedMeeting(agenda));

      expect(rows()).toEqual([
        'x Late additionBob, Carol · 1h 30m',
        '- Session: Morning2h, on your agenda already',
        '- Welcome10m, on your agenda already',
      ]);
      expect(importDialog()).toHaveAccessibleDescription(
        '1 new item. The other item and 1 session are on your agenda already.',
      );

      await add('Add 1 item');
      expect(requests(fetchMock)[0][1]).toMatchObject({ entries: [late] });
    });

    it('adds what is ticked, in the order of the document', async () => {
      const { fetchMock } = await openDialog(
        [welcome, late, { type: 'topic', name: 'Unwanted' }],
        chairedMeeting(agenda),
      );
      tick(/^Unwanted/);
      tick(/^Welcome/);
      await add('Add 2 items');
      expect(requests(fetchMock)[0][1]).toMatchObject({ entries: [welcome, late] });
    });

    it('says why it can add nothing while nothing is ticked', async () => {
      const { fetchMock } = await openDialog([morning, welcome], chairedMeeting(agenda));
      const button = within(importDialog()).getByRole('button', { name: 'Add' });
      expectUnavailable(button, 'Tick what you want to add.');
      fireEvent.click(button);
      expectExplained('Tick what you want to add.');
      expect(fetchMock).not.toHaveBeenCalled();

      tick(/Welcome/);
      expectAvailable(within(importDialog()).getByRole('button', { name: 'Add 1 item' }));
    });

    it('says why it can’t add more than the agenda has room for', async () => {
      const almostFull = Array.from({ length: MAX_AGENDA_ENTRIES - 1 }, (_, i): AgendaEntry => ({
        kind: 'item',
        id: `${i}`,
        name: `Item ${i}`,
        presenterIds: [],
      }));
      await openDialog([welcome, late], chairedMeeting(almostFull));
      expectUnavailable(
        within(importDialog()).getByRole('button', { name: 'Add 2 items' }),
        `The agenda can have at most ${MAX_AGENDA_ENTRIES} entries.`,
      );
      tick(/^Welcome/);
      expectAvailable(within(importDialog()).getByRole('button', { name: 'Add 1 item' }));
    });

    it('shows why the server refused, keeping what was ticked', async () => {
      const error = 'This import would take the meeting past its size limit.';
      const { fetchMock } = await openDialog([welcome, late], chairedMeeting(), () =>
        Response.json({ error }, { status: 413 }),
      );
      tick(/^Welcome/);
      await add('Add 1 item');

      expect(within(importDialog()).getByRole('alert')).toHaveTextContent(error);
      expect(rows()).toEqual(['- WelcomeAlice · 10m', 'x Late additionBob, Carol · 1h 30m']);
      await add('Add 1 item');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('adds nothing a second time while the first is under way', async () => {
      const { fetchMock } = await openDialog([welcome], chairedMeeting(), () => new Promise<Response>(() => {}));
      await add('Add 1 item');
      fireEvent.click(within(importDialog()).getByRole('button', { name: 'Adding…' }));
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('waits for a dialog that was opened as the document was read to close', async () => {
      let answer!: (res: Response) => void;
      stubFetch(() => new Promise<Response>((resolve) => (answer = resolve)));
      renderAgenda(chairedMeeting(agenda), chairUser);
      await chooseFile([late]);
      chooseRowAction('Welcome', 'Move to…');
      await act(async () => answer(Response.json({ entries: [late] })));

      const moving = screen.getByRole('dialog', { name: 'Move “Welcome”' });
      expect(screen.queryByRole('dialog', { name: 'Import agenda' })).not.toBeInTheDocument();
      fireEvent.click(within(moving).getByRole('button', { name: 'Cancel' }));
      expect(moving).not.toHaveAttribute('open');
      expect(rows()).toEqual(['x Late additionBob, Carol · 1h 30m']);
    });

    it('gives up on adding once cancelled, so that the server does too', async () => {
      const { fetchMock } = await openDialog([welcome], chairedMeeting(), () => new Promise<Response>(() => {}));
      await add('Add 1 item');
      const { signal } = fetchMock.mock.calls[0][1]!;
      expect(signal!.aborted).toBe(false);
      fireEvent.click(within(importDialog()).getByRole('button', { name: 'Cancel' }));

      expect(signal!.aborted).toBe(true);
      expect(document.querySelector('dialog[open]')).toBeNull();
    });

    // As when another chair imports the same agenda, or when the answer to
    // adding it is lost.
    it('unticks what reaches the agenda meanwhile, unless the chair has chosen it', async () => {
      const { setAgenda } = await openDialog([morning, welcome, late]);
      tick(/^Late addition/);
      tick(/^Late addition/);
      setAgenda([...agenda, { kind: 'item', id: 'b', name: 'Late addition', presenterIds: [] }]);
      expect(rows()).toEqual([
        '- Session: Morning2h, on your agenda already',
        '- Welcome10m, on your agenda already',
        'x Late addition1h 30m, on your agenda already',
      ]);
    });

    // Otherwise its rows would change just before it closed.
    it('stays as it is while what was chosen reaches the agenda', async () => {
      const { setAgenda } = await openDialog([welcome], chairedMeeting(), () => new Promise<Response>(() => {}));
      await add('Add 1 item');
      setAgenda([agenda[1]]);
      expect(rows()).toEqual(['x WelcomeAlice · 10m']);
    });

    it('asks the chair to check whether it was added when no answer comes', async () => {
      await openDialog([welcome], chairedMeeting(), () => Promise.reject(new TypeError('Failed to fetch')));
      await add('Add 1 item');
      expect(within(importDialog()).getByRole('alert')).toHaveTextContent(
        'The server didn’t answer, so this may not have been added. Check your agenda before you try again.',
      );
    });

    it('shows names without their links, which would open instead of ticking', async () => {
      await openDialog([{ type: 'topic', name: '[Iterator join](https://example.com/) for `Stage 3`' }]);
      expect(rows()).toEqual(['x Iterator join for Stage 3']);
      expect(within(importDialog()).queryByRole('link')).not.toBeInTheDocument();
    });
  });

  describe('agenda export', () => {
    const chairMeetingWithAgenda = () =>
      makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        agenda: [
          { kind: 'session', id: 's1', name: 'Morning', capacity: 60 },
          { kind: 'item', id: 'a', name: 'Welcome', presenterIds: ['github:alice'], durationMs: 5 * MS_PER_MINUTE },
        ],
      });

    it('does not offer export when the agenda is empty', () => {
      renderAgenda(makeMeeting({ users: { 'github:alice': chairUser }, chairIds: ['github:alice'] }), chairUser);
      expect(screen.queryByRole('button', { name: 'Export' })).not.toBeInTheDocument();
    });

    it('does not offer export to non-chairs', () => {
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: [],
        agenda: [{ kind: 'item', id: 'a', name: 'Welcome', presenterIds: ['github:alice'] }],
      });
      renderAgenda(meeting, chairUser);
      expect(screen.queryByRole('button', { name: 'Export' })).not.toBeInTheDocument();
    });

    it('downloads the current agenda as a flat JSON document', async () => {
      // jsdom implements neither URL.createObjectURL nor a navigating anchor
      // click; stub both so downloadFile runs and we can inspect the Blob.
      let captured: Blob | undefined;
      const originalCreate = URL.createObjectURL;
      const originalRevoke = URL.revokeObjectURL;
      URL.createObjectURL = vi.fn((blob: Blob) => {
        captured = blob;
        return 'blob:mock';
      });
      URL.revokeObjectURL = vi.fn();
      const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      try {
        renderAgenda(chairMeetingWithAgenda(), chairUser);
        fireEvent.click(screen.getByRole('button', { name: 'Export' }));

        expect(clickSpy).toHaveBeenCalledTimes(1);
        expect(captured).toBeInstanceOf(Blob);
        expect(captured?.type).toBe('application/json');
        expect(JSON.parse(await captured!.text())).toEqual([
          { type: 'session', name: 'Morning', capacity: 60 },
          { type: 'topic', name: 'Welcome', presenters: ['Alice'], duration: 5 },
        ]);
      } finally {
        clickSpy.mockRestore();
        URL.createObjectURL = originalCreate;
        URL.revokeObjectURL = originalRevoke;
      }
    });
  });

  describe('prologue / epilogue', () => {
    function makeChairMeeting(overrides: Partial<MeetingState> = {}) {
      return makeMeeting({
        users: { 'github:alice': chairUser },
        chairIds: ['github:alice'],
        ...overrides,
      });
    }

    it('hides both sections from non-chairs when unset', () => {
      const meeting = makeMeeting({
        users: {
          'github:alice': chairUser,
          'github:other': {
            provider: 'github',
            accountId: 'other',
            handle: 'other',
            name: 'Other',
            organisation: '',
            avatarUrl: 'https://github.com/other.png?size=80',
          },
        },
        chairIds: ['github:alice'],
      });
      renderAgenda(meeting, {
        provider: 'github',
        accountId: 'other',
        handle: 'other',
        name: 'Other',
        organisation: '',
        avatarUrl: 'https://github.com/other.png?size=80',
      });

      expect(screen.queryByRole('button', { name: 'Add an agenda prologue' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add an agenda epilogue' })).not.toBeInTheDocument();
    });

    it('offers chairs buttons to add each section while it is unset', () => {
      const meeting = makeChairMeeting({ epilogue: 'set' });
      renderAgenda(meeting, chairUser);

      expect(screen.getByRole('button', { name: 'Add an agenda prologue' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Add an agenda epilogue' })).not.toBeInTheDocument();
    });

    it('opens an auto-focused textarea from the prologue button, which hides while it is open', () => {
      const meeting = makeChairMeeting();
      renderAgenda(meeting, chairUser);

      fireEvent.click(screen.getByRole('button', { name: 'Add an agenda prologue' }));
      const textarea = screen.getByRole('textbox', { name: /agenda prologue/i });
      expect(textarea).toBeInTheDocument();
      expect(textarea).toHaveFocus();
      expect(screen.queryByRole('button', { name: 'Add an agenda prologue' })).not.toBeInTheDocument();
    });

    it('places the epilogue editor after the agenda', () => {
      const meeting = makeChairMeeting({ agenda: [{ kind: 'item', id: 'a', name: 'Only item', presenterIds: [] }] });
      renderAgenda(meeting, chairUser);

      fireEvent.click(screen.getByRole('button', { name: 'Add an agenda epilogue' }));
      expect(precedes(screen.getByText('Only item'), screen.getByRole('textbox', { name: /agenda epilogue/i }))).toBe(
        true,
      );
    });

    it('Save emits agenda:setPrologue with the entered text', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeChairMeeting();
      renderAgenda(meeting, chairUser, mockSocket);

      fireEvent.click(screen.getByRole('button', { name: 'Add an agenda prologue' }));
      const textarea = screen.getByRole('textbox', { name: /agenda prologue/i });
      fireEvent.change(textarea, { target: { value: 'welcome **everyone**' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(emit).toHaveBeenCalledWith('agenda:setPrologue', { prologue: 'welcome **everyone**' });
    });

    it('Save with an empty textarea emits an empty prologue (server treats as clear)', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeChairMeeting();
      renderAgenda(meeting, chairUser, mockSocket);

      fireEvent.click(screen.getByRole('button', { name: 'Add an agenda prologue' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(emit).toHaveBeenCalledWith('agenda:setPrologue', { prologue: '' });
    });

    it('Ctrl+Enter inside the textarea submits', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeChairMeeting();
      renderAgenda(meeting, chairUser, mockSocket);

      fireEvent.click(screen.getByRole('button', { name: 'Add an agenda prologue' }));
      const textarea = screen.getByRole('textbox', { name: /agenda prologue/i });
      fireEvent.change(textarea, { target: { value: 'hi' } });
      fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });

      expect(emit).toHaveBeenCalledWith('agenda:setPrologue', { prologue: 'hi' });
    });

    it('Cancel discards the draft and offers the prologue button again', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeChairMeeting();
      renderAgenda(meeting, chairUser, mockSocket);

      fireEvent.click(screen.getByRole('button', { name: 'Add an agenda prologue' }));
      const textarea = screen.getByRole('textbox', { name: /agenda prologue/i });
      fireEvent.change(textarea, { target: { value: 'never sent' } });
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(emit).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Add an agenda prologue' })).toBeInTheDocument();
    });

    it('renders populated content via BlockMarkdown with a chair-only menu of actions', () => {
      const meeting = makeChairMeeting({ prologue: '# heading\n\nbody text', epilogue: 'see you later' });
      renderAgenda(meeting, chairUser);

      // BlockMarkdown produces real heading + paragraph elements.
      expect(screen.getByRole('heading', { level: 1, name: 'heading' })).toBeInTheDocument();
      expect(screen.getByText('body text')).toBeInTheDocument();
      expect(screen.getByText('see you later')).toBeInTheDocument();

      // Chair sees Edit and Delete for each populated section.
      expect(menuActions('Prologue actions')).toEqual(['Edit', 'Delete…']);
      expect(menuActions('Epilogue actions')).toEqual(['Edit', 'Delete…']);
    });

    it('non-chairs see populated content but no menu of actions', () => {
      const other: User = {
        provider: 'github',
        accountId: 'other',
        handle: 'other',
        name: 'Other',
        organisation: '',
        avatarUrl: 'https://github.com/other.png?size=80',
      };
      const meeting = makeMeeting({
        users: { 'github:alice': chairUser, 'github:other': other },
        chairIds: ['github:alice'],
        prologue: 'visible to all',
      });
      renderAgenda(meeting, other);

      expect(screen.getByText('visible to all')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Prologue actions' })).not.toBeInTheDocument();
    });

    it('choosing Delete… for the prologue opens a confirmation dialogue', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeChairMeeting({ prologue: 'to be deleted' });
      renderAgenda(meeting, chairUser, mockSocket);

      chooseMenuAction('Prologue actions', 'Delete…');
      // The delete is gated behind a confirmation — no emit yet.
      expect(emit).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: /delete prologue/i })).toBeInTheDocument();
    });

    it('opens the confirmation dialogue with its title focused, rather than Delete', () => {
      const meeting = makeChairMeeting({ prologue: 'to be deleted' });
      renderAgenda(meeting, chairUser, answeringSocket(vi.fn()));

      chooseMenuAction('Prologue actions', 'Delete…');
      const dialog = screen.getByRole('dialog', { name: /delete prologue/i });
      expect(within(dialog).getByRole('heading', { name: /delete prologue/i })).toHaveFocus();
    });

    it('confirming the deletion emits an empty prologue', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeChairMeeting({ prologue: 'to be deleted' });
      renderAgenda(meeting, chairUser, mockSocket);

      chooseMenuAction('Prologue actions', 'Delete…');
      const dialog = screen.getByRole('dialog', { name: /delete prologue/i });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));

      expect(emit).toHaveBeenCalledWith('agenda:setPrologue', { prologue: '' });
    });

    it('cancelling the deletion does not emit', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeChairMeeting({ prologue: 'to be deleted' });
      renderAgenda(meeting, chairUser, mockSocket);

      chooseMenuAction('Prologue actions', 'Delete…');
      const dialog = screen.getByRole('dialog', { name: /delete prologue/i });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      expect(emit).not.toHaveBeenCalled();
      // The populated content and its menu are still there.
      expect(screen.getByText('to be deleted')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Prologue actions' })).toBeInTheDocument();
    });

    it('opens the deletion confirmation as a native modal dialog', () => {
      const meeting = makeChairMeeting({ prologue: 'to be deleted' });
      renderAgenda(meeting, chairUser, answeringSocket(vi.fn()));

      chooseMenuAction('Prologue actions', 'Delete…');
      // Shown with showModal(), which traps focus and closes on Esc and the
      // back gesture, as the app's other dialogs do (see useNativeDialog).
      const dialog = screen.getByRole('dialog', { name: /delete prologue/i });
      expect(dialog.tagName).toBe('DIALOG');
      expect(dialog).toHaveAttribute('open');
    });

    it('closing the deletion confirmation as Esc does cancels the deletion', () => {
      const emit = vi.fn();
      const meeting = makeChairMeeting({ prologue: 'to be deleted' });
      renderAgenda(meeting, chairUser, answeringSocket(emit));

      chooseMenuAction('Prologue actions', 'Delete…');
      const dialog = screen.getByRole('dialog', { name: /delete prologue/i }) as HTMLDialogElement;
      // Esc, the back gesture, and a click outside each close the dialog.
      act(() => dialog.close());

      expect(screen.queryByRole('dialog', { name: /delete prologue/i })).not.toBeInTheDocument();
      expect(emit).not.toHaveBeenCalled();
      expect(screen.getByText('to be deleted')).toBeInTheDocument();
    });

    it('takes a change that matches the draft for no conflict', () => {
      const panel = (meeting: MeetingState) => (
        <TestMeetingProvider meeting={meeting} user={chairUser}>
          <SocketContext value={answeringSocket(vi.fn(), () => {})}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>
      );
      const { rerender } = render(panel(makeChairMeeting({ prologue: 'original' })));
      chooseMenuAction('Prologue actions', 'Edit');
      fireEvent.change(screen.getByRole('textbox', { name: /agenda prologue/i }), { target: { value: 'mine ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      // The save took effect, but the connection dropped before the answer.
      rerender(panel(makeChairMeeting({ prologue: 'mine' })));
      expect(screen.queryByText(/another chair has changed/i)).not.toBeInTheDocument();

      rerender(panel(makeChairMeeting({ prologue: 'theirs' })));
      expect(screen.getByText(/another chair has changed/i)).toBeInTheDocument();
    });

    it.each([
      ['an item', 'Actions for Opening', 'Agenda item name'],
      ['a session', 'Actions for session Morning', 'Session name'],
    ])('closes the editor of %s for good once its chair stops being one', (_what, menu, field) => {
      const agenda: MeetingState['agenda'] = [
        { kind: 'session', id: 's', name: 'Morning', capacity: 60 },
        { kind: 'item', id: 'i', name: 'Opening', presenterIds: [] },
      ];
      const panel = (chairIds: MeetingState['chairIds']) => (
        <TestMeetingProvider meeting={makeChairMeeting({ agenda, chairIds })} user={chairUser}>
          <AgendaPanel />
        </TestMeetingProvider>
      );
      const { rerender } = render(panel(['github:alice']));
      chooseMenuAction(menu, 'Edit');
      expect(screen.getByLabelText(field)).toBeInTheDocument();

      rerender(panel([]));
      expect(screen.queryByLabelText(field)).not.toBeInTheDocument();
      rerender(panel(['github:alice']));
      expect(screen.queryByLabelText(field)).not.toBeInTheDocument();
    });

    it('closes the editor for good once its chair stops being one', () => {
      const panel = (meeting: MeetingState) => (
        <TestMeetingProvider meeting={meeting} user={chairUser}>
          <AgendaPanel />
        </TestMeetingProvider>
      );
      const { rerender } = render(panel(makeChairMeeting()));
      fireEvent.click(screen.getByRole('button', { name: 'Add an agenda prologue' }));
      expect(screen.getByRole('textbox', { name: 'Agenda prologue' })).toBeInTheDocument();

      rerender(panel(makeChairMeeting({ chairIds: [] })));
      expect(screen.queryByRole('textbox', { name: 'Agenda prologue' })).not.toBeInTheDocument();

      rerender(panel(makeChairMeeting()));
      expect(screen.queryByRole('textbox', { name: 'Agenda prologue' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add an agenda prologue' })).toBeInTheDocument();
    });

    describe('a deletion confirmation left open', () => {
      const socket = answeringSocket(vi.fn());
      const panel = (meeting: MeetingState) => (
        <TestMeetingProvider meeting={meeting} user={chairUser}>
          <SocketContext value={socket}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>
      );

      it('closes for good once another chair clears the section', () => {
        const { rerender } = render(panel(makeChairMeeting({ prologue: 'to be deleted' })));
        chooseMenuAction('Prologue actions', 'Delete…');

        // Another chair deletes the prologue, then a chair writes a new one.
        rerender(panel(makeChairMeeting({ prologue: '' })));
        rerender(panel(makeChairMeeting({ prologue: 'a new prologue' })));

        expect(screen.getByText('a new prologue')).toBeInTheDocument();
        expect(screen.queryByRole('dialog', { name: /delete prologue/i })).not.toBeInTheDocument();
      });

      it('closes for good once its chair stops being one', () => {
        const { rerender } = render(panel(makeChairMeeting({ prologue: 'to be deleted' })));
        chooseMenuAction('Prologue actions', 'Delete…');

        rerender(panel(makeChairMeeting({ prologue: 'to be deleted', chairIds: [] })));
        expect(screen.queryByRole('dialog', { name: /delete prologue/i })).not.toBeInTheDocument();

        rerender(panel(makeChairMeeting({ prologue: 'to be deleted' })));
        expect(screen.queryByRole('dialog', { name: /delete prologue/i })).not.toBeInTheDocument();
      });
    });

    it('Save with the conflict toast up opens an overwrite confirmation', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeChairMeeting({ prologue: 'original' });
      const { rerender } = render(
        <TestMeetingProvider meeting={meeting} user={chairUser}>
          <SocketContext value={mockSocket}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>,
      );

      // Open the editor.
      chooseMenuAction('Prologue actions', 'Edit');

      // Make a local change so the draft differs from the incoming value.
      const textarea = screen.getByRole('textbox', { name: /agenda prologue/i });
      fireEvent.change(textarea, { target: { value: 'local change' } });

      // Simulate a concurrent update from another chair.
      const remoteUpdate = makeChairMeeting({ prologue: 'remote change' });
      rerender(
        <TestMeetingProvider meeting={remoteUpdate} user={chairUser}>
          <SocketContext value={mockSocket}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>,
      );
      expect(screen.getByText(/another chair has changed the prologue/i)).toBeInTheDocument();

      // Click Save — this should open the overwrite dialogue, not emit yet.
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(emit).not.toHaveBeenCalled();
      expect(screen.getByRole('dialog', { name: /overwrite prologue/i })).toBeInTheDocument();
    });

    it('confirming the overwrite emits the draft value', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeChairMeeting({ prologue: 'original' });
      const { rerender } = render(
        <TestMeetingProvider meeting={meeting} user={chairUser}>
          <SocketContext value={mockSocket}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>,
      );
      chooseMenuAction('Prologue actions', 'Edit');
      fireEvent.change(screen.getByRole('textbox', { name: /agenda prologue/i }), {
        target: { value: 'local change' },
      });
      rerender(
        <TestMeetingProvider meeting={makeChairMeeting({ prologue: 'remote change' })} user={chairUser}>
          <SocketContext value={mockSocket}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      const dialog = screen.getByRole('dialog', { name: /overwrite prologue/i });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Save anyway' }));

      expect(emit).toHaveBeenCalledWith('agenda:setPrologue', { prologue: 'local change' });
    });

    it('cancelling the overwrite leaves the editor open with the draft intact', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeChairMeeting({ prologue: 'original' });
      const { rerender } = render(
        <TestMeetingProvider meeting={meeting} user={chairUser}>
          <SocketContext value={mockSocket}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>,
      );
      chooseMenuAction('Prologue actions', 'Edit');
      const textarea = screen.getByRole('textbox', { name: /agenda prologue/i });
      fireEvent.change(textarea, { target: { value: 'local change' } });
      rerender(
        <TestMeetingProvider meeting={makeChairMeeting({ prologue: 'remote change' })} user={chairUser}>
          <SocketContext value={mockSocket}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      const dialog = screen.getByRole('dialog', { name: /overwrite prologue/i });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

      expect(emit).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox', { name: /agenda prologue/i })).toHaveValue('local change');
    });

    it('closing the overwrite confirmation as Esc does leaves the editor open, unsaved', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const panel = (meeting: MeetingState) => (
        <TestMeetingProvider meeting={meeting} user={chairUser}>
          <SocketContext value={mockSocket}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>
      );
      const { rerender } = render(panel(makeChairMeeting({ prologue: 'original' })));
      chooseMenuAction('Prologue actions', 'Edit');
      fireEvent.change(screen.getByRole('textbox', { name: /agenda prologue/i }), {
        target: { value: 'local change' },
      });
      rerender(panel(makeChairMeeting({ prologue: 'remote change' })));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      const dialog = screen.getByRole('dialog', { name: /overwrite prologue/i }) as HTMLDialogElement;
      expect(dialog.tagName).toBe('DIALOG');
      act(() => dialog.close());

      expect(screen.queryByRole('dialog', { name: /overwrite prologue/i })).not.toBeInTheDocument();
      expect(emit).not.toHaveBeenCalled();
      expect(screen.getByRole('textbox', { name: /agenda prologue/i })).toHaveValue('local change');
    });

    it('Save without the conflict banner submits directly (no overwrite dialogue)', () => {
      const emit = vi.fn();
      const mockSocket = answeringSocket(emit);
      const meeting = makeChairMeeting({ prologue: 'original' });
      renderAgenda(meeting, chairUser, mockSocket);

      chooseMenuAction('Prologue actions', 'Edit');
      fireEvent.change(screen.getByRole('textbox', { name: /agenda prologue/i }), {
        target: { value: 'updated by me' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(emit).toHaveBeenCalledWith('agenda:setPrologue', { prologue: 'updated by me' });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('shows a sticky conflict toast when the value changes mid-edit', () => {
      vi.useFakeTimers();
      onTestFinished(() => void vi.useRealTimers());
      const meeting = makeChairMeeting({ prologue: 'original' });
      const { rerender } = renderAgenda(meeting, chairUser);

      // Open the editor on the populated section.
      chooseMenuAction('Prologue actions', 'Edit');
      expect(screen.queryByText(/another chair has changed the prologue/i)).not.toBeInTheDocument();

      // Simulate another chair's update arriving — rerender with new state.
      const updated = makeChairMeeting({ prologue: 'updated by someone else' });
      rerender(
        <TestMeetingProvider meeting={updated} user={chairUser}>
          <SocketContext value={null}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>,
      );

      expect(screen.getByText(/another chair has changed the prologue/i)).toBeInTheDocument();

      // The toast is sticky: it outlasts any other, and a further update
      // doesn't dismiss it or raise a second one — exactly one stays.
      act(() => vi.advanceTimersByTime(60_000));
      expect(screen.getByText(/another chair has changed the prologue/i)).toBeInTheDocument();
      const updatedAgain = makeChairMeeting({ prologue: 'another remote change' });
      rerender(
        <TestMeetingProvider meeting={updatedAgain} user={chairUser}>
          <SocketContext value={null}>
            <AgendaPanel />
          </SocketContext>
        </TestMeetingProvider>,
      );
      expect(screen.getAllByText(/another chair has changed the prologue/i)).toHaveLength(1);

      // Closing the toast clears the conflict without exiting the editor.
      // (The close button hides the popover via popovertargetaction in a real
      // browser; jsdom doesn't process invokers, so drive hidePopover directly
      // — it fires the same `toggle` the close button would.)
      const toast = screen.getByRole('status');
      act(() => toast.hidePopover());
      expect(screen.queryByText(/another chair has changed the prologue/i)).not.toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: /agenda prologue/i })).toBeInTheDocument();
    });
  });
});

describe('AgendaPanel limits', () => {
  const chairMeeting = (overrides: Partial<MeetingState> = {}) =>
    makeMeeting({ id: 'meet-123', users: { 'github:alice': chairUser }, chairIds: ['github:alice'], ...overrides });
  const socket = () => ({ emit: vi.fn() }) as unknown as TypedSocket;

  it('caps the new agenda item and session names', () => {
    renderAgenda(chairMeeting(), chairUser, socket());
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    expect(screen.getByLabelText('Agenda item name')).toHaveAttribute('maxLength', String(MAX_AGENDA_ITEM_NAME_LENGTH));
    expect(screen.getByLabelText('Presenters')).toHaveAttribute('maxLength', String(MAX_USER_HANDLE_LENGTH));
  });

  it('caps the new session name', () => {
    renderAgenda(chairMeeting(), chairUser, socket());
    fireEvent.click(screen.getByRole('button', { name: 'Add session' }));
    expect(screen.getByLabelText('Session name')).toHaveAttribute('maxLength', String(MAX_SESSION_NAME_LENGTH));
  });

  it('caps names when editing items and sessions in place', () => {
    renderAgenda(
      chairMeeting({
        agenda: [
          { kind: 'session', id: 's1', name: 'Morning', capacity: 60 },
          { kind: 'item', id: '1', name: 'Item', presenterIds: ['github:alice'] },
        ],
      }),
      chairUser,
      socket(),
    );
    chooseRowAction('Item', 'Edit');
    expect(screen.getByLabelText('Agenda item name')).toHaveAttribute('maxLength', String(MAX_AGENDA_ITEM_NAME_LENGTH));
    chooseMenuAction('Actions for session Morning', 'Edit');
    expect(screen.getByLabelText('Session name')).toHaveAttribute('maxLength', String(MAX_SESSION_NAME_LENGTH));
  });

  it('caps the prologue', () => {
    renderAgenda(chairMeeting(), chairUser, socket());
    fireEvent.click(screen.getByRole('button', { name: 'Add an agenda prologue' }));
    expect(screen.getByRole('textbox', { name: /agenda prologue/i })).toHaveAttribute(
      'maxLength',
      String(MAX_PROLOGUE_EPILOGUE_LENGTH),
    );
  });

  it('caps the import URL', () => {
    renderAgenda(chairMeeting(), chairUser, socket());
    fireEvent.click(screen.getByRole('button', { name: 'Import from URL' }));
    expect(screen.getByLabelText('Agenda markdown URL')).toHaveAttribute('maxLength', String(MAX_IMPORT_URL_LENGTH));
  });

  it('refuses an oversized agenda file without uploading it', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    try {
      renderAgenda(chairMeeting(), chairUser, socket());
      const file = new File(['x'.repeat(MAX_AGENDA_FILE_BYTES + 1)], 'agenda.json', { type: 'application/json' });
      await act(async () => {
        fireEvent.change(screen.getByLabelText('Agenda file'), { target: { files: [file] } });
      });
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Couldn’t import the agenda, as it’s larger than 64 KB.',
      );
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it(`stops offering to add chairs at ${MAX_CHAIRS}`, () => {
    const users: MeetingState['users'] = { 'github:alice': chairUser };
    const chairIds: MeetingState['chairIds'] = ['github:alice'];
    for (let i = 1; i < MAX_CHAIRS; i++) {
      users[`github:c${i}`] = { ...chairUser, accountId: `c${i}`, handle: `c${i}`, name: `C${i}` };
      chairIds.push(`github:c${i}`);
    }
    mockAuthState = { ...mockAuthState, user: chairUser, isAdmin: false };
    renderAgenda(chairMeeting({ users, chairIds }), chairUser, socket());
    fireEvent.click(screen.getByRole('button', { name: 'Manage chairs' }));
    const dialog = screen.getByRole('dialog', { name: 'Chairs' });
    expect(within(dialog).getByLabelText('Add a chair')).toBeDisabled();
    expect(within(dialog).getByText(`A meeting can have at most ${MAX_CHAIRS} chairs.`)).toBeInTheDocument();
  });
});

describe('AgendaPanel on a phone', () => {
  let restorePhone: () => void;
  beforeEach(() => {
    restorePhone = matchPhone(true);
  });
  afterEach(() => {
    restorePhone();
  });

  const presenter: User = { ...chairUser, accountId: 'bob', handle: 'bob', name: 'Bob', organisation: 'Corp' };

  const meeting = () =>
    makeMeeting({
      users: { 'github:alice': chairUser, 'github:bob': presenter },
      chairIds: ['github:alice'],
      agenda: [
        { kind: 'session', id: 's1', name: 'Morning session: proposals seeking advancement', capacity: 60 },
        {
          kind: 'item',
          id: 'a',
          name: 'Iterator helpers',
          presenterIds: ['github:bob'],
          durationMs: 30 * MS_PER_MINUTE,
        },
      ],
    });

  it('leaves reordering to Move to…, with no drag handles', () => {
    const emit = vi.fn();
    renderAgenda(meeting(), chairUser, answeringSocket(emit));
    expect(screen.queryByLabelText(/^Drag to reorder/)).not.toBeInTheDocument();
    // The session row is no longer a drag handle, so it isn't a button, nor
    // in the tab order.
    const sessionRow = screen.getByText('Morning session: proposals seeking advancement').closest('li')!;
    expect(sessionRow).not.toHaveAttribute('role');
    expect(sessionRow.tabIndex).toBe(-1);

    chooseRowAction('Iterator helpers', 'Move to…');
    const dialog = screen.getByRole('dialog', { name: 'Move “Iterator helpers”' });
    fireEvent.change(within(dialog).getByLabelText('Position'), { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Move' }));
    expect(emit).toHaveBeenCalledWith('agenda:reorder', { id: 'a', afterId: null });
  });

  it('leaves the drag handles out of a wider screen on a touch-only device, as the queue does', () => {
    restorePhone();
    restorePhone = matchMediaQuery(TOUCH_ONLY_MEDIA_QUERY, true);
    renderAgenda(meeting(), chairUser);
    expect(screen.queryByLabelText(/^Drag to reorder/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Drag to reorder session/ })).not.toBeInTheDocument();
  });

  it('keeps the drag handles on a wider screen', () => {
    restorePhone();
    restorePhone = () => {};
    renderAgenda(meeting(), chairUser);
    expect(screen.getByLabelText('Drag to reorder item 1')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Drag to reorder session Morning session: proposals seeking advancement' }),
    ).toBeInTheDocument();
  });

  it('keeps a session’s row a list item, whose drag handle leaves out its menu and its times', () => {
    restorePhone();
    restorePhone = () => {};
    renderAgenda(meeting(), chairUser);

    const handle = screen.getByRole('button', { name: /^Drag to reorder session/ });
    const row = handle.closest('li')!;
    expect(screen.getAllByRole('listitem')).toContain(row);
    // Whatever is inside a button is hidden from screen readers, and a button
    // inside another is one that they may not reach.
    expect(handle).not.toBe(row);
    expect(within(handle).queryByRole('button')).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: /^Actions for session/ })).toBeInTheDocument();
  });

  it('keeps the presenters, with their organisations, and the estimate together, after the name', () => {
    renderAgenda(meeting(), chairUser);
    const name = screen.getByText('Iterator helpers');
    const bob = screen.getByText('Bob');
    const estimate = screen.getByText('30m');
    expect(screen.getByText('Corp')).toBeInTheDocument();
    // One element holds the presenters and the estimate, for a phone to set
    // on a line of its own; the name is outside it.
    const meta = estimate.parentElement!;
    expect(meta).toContainElement(bob);
    expect(meta).not.toContainElement(name);
  });
});

describe('AgendaPanel sessions list', () => {
  let restoreMatchMedia: () => void;
  let scrollIntoView: Mock<Element['scrollIntoView']>;

  beforeEach(() => {
    restoreMatchMedia = matchMediaQuery(CONTENTS_MEDIA_QUERY, true);
    // jsdom doesn't implement scrollIntoView.
    scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    restoreMatchMedia();
    vi.unstubAllGlobals();
    window.history.replaceState(null, '', window.location.pathname);
  });

  const session = (id: string, name: string) => ({ kind: 'session' as const, id, name, capacity: 60 });
  const item = (id: string, name: string) => ({ kind: 'item' as const, id, name, presenterIds: [] });

  /** 3 sessions, of 2 items, 1 item, and none, after an item in no session. */
  const agenda: MeetingState['agenda'] = [
    item('welcome', 'Welcome'),
    session('am', 'Morning *session*'),
    item('a', 'Proposal A'),
    item('b', 'Proposal B'),
    session('pm', 'Afternoon'),
    item('c', 'Proposal C'),
    session('eve', 'Evening'),
  ];
  const meeting = (overrides: Partial<MeetingState> = {}) =>
    makeMeeting({ users: { 'github:alice': chairUser }, chairIds: ['github:alice'], agenda, ...overrides });

  const contents = () => screen.getByRole('navigation', { name: 'Contents' });
  const links = () => within(contents()).getAllByRole('link');
  const marked = () => links().filter((link) => link.getAttribute('aria-current') === 'location');
  const row = (name: string) =>
    within(screen.getByRole('list', { name: 'Agenda items' }))
      .getByText(name)
      .closest('li')!;

  it('links to every session, in order, with the numbers of its items', () => {
    renderAgenda(meeting());
    const list = within(contents()).getByRole('list', { name: 'Sessions' });
    expect(
      within(list)
        .getAllByRole('link')
        .map((link) => link.textContent.trim()),
    ).toEqual(['Morning session Items 2–3', 'Afternoon Item 4', 'Evening']);
    expect(links().map((link) => document.getElementById(link.getAttribute('href')!.slice(1)))).toEqual([
      row('session'),
      row('Afternoon'),
      row('Evening'),
    ]);
    expect(links()[0]).toHaveAttribute('href', '#agenda/am');
  });

  it('lists nothing but the sessions, for chairs too', () => {
    renderAgenda(meeting(), chairUser);
    expect(links()).toHaveLength(3);
    expect(within(contents()).getAllByRole('listitem')).toHaveLength(3);
    expect(within(contents()).queryByRole('button')).toBeNull();
  });

  it('gives the full name of a session on hover, as plain text', () => {
    renderAgenda(meeting());
    expect(within(contents()).getByTitle('Morning session')).toHaveTextContent('Morning session');
  });

  it('says which session the meeting is in, and at which item', () => {
    renderAgenda(meeting({ current: { agendaItemId: 'b', topicSpeakers: [] } }));
    expect(links().map((link) => link.textContent.trim())).toEqual([
      'Morning session Items 2–3 Now: item 3',
      'Afternoon Item 4',
      'Evening',
    ]);
  });

  it('says nothing of where the meeting is while that is in no session', () => {
    renderAgenda(meeting({ current: { agendaItemId: 'welcome', topicSpeakers: [] } }));
    expect(contents()).not.toHaveTextContent('Now');
  });

  it('marks the session being read, rather than the one before, whose last items are still on the screen', () => {
    const reading = fakeReading();
    renderAgenda(meeting());
    expect(marked()).toEqual([]);

    reading.scrollTo([
      [row('Proposal B'), 0, 100],
      [row('Afternoon'), 100, 200],
      [row('Proposal C'), 200, 300],
    ]);
    expect(marked()).toEqual([links()[1]]);

    // The end of the first session fills the screen, its header scrolled away.
    reading.scrollTo([
      [row('Proposal A'), -100, 400],
      [row('Proposal B'), 400, 900],
    ]);
    expect(marked()).toEqual([links()[0]]);
  });

  it('marks no session while the reader is above the first', () => {
    const reading = fakeReading();
    renderAgenda(meeting());
    reading.scrollTo([[row('session'), 900, 1000]]);
    expect(marked()).toEqual([]);
  });

  it('follows a row to the session it has moved to', () => {
    const reading = fakeReading();
    const panel = (agenda: MeetingState['agenda']) => (
      <TestMeetingProvider meeting={meeting({ agenda })}>
        <AgendaPanel />
      </TestMeetingProvider>
    );
    const { rerender } = render(panel(agenda), { wrapper: TabScroller });
    const [welcome, am, a, b, pm, c, eve] = agenda;
    rerender(panel([welcome, am, a, pm, b, c, eve]));
    expect(links()[1]).toHaveTextContent('Items 3–4');
    reading.scrollTo([[row('Proposal B'), 0, 1000]]);
    expect(marked()).toEqual([links()[1]]);
  });

  it('keeps marking a session while a row of it is edited', () => {
    const reading = fakeReading();
    renderAgenda(meeting(), chairUser, answeringSocket(vi.fn()));
    const header = row('Afternoon');
    chooseMenuAction('Actions for session Afternoon', 'Edit');
    expect(document.getElementById('agenda/pm')).toBe(header);
    reading.scrollTo([[header, 0, 1000]]);
    expect(marked()).toEqual([links()[1]]);

    const edited = row('Proposal A');
    chooseRowAction('Proposal A', 'Edit');
    reading.scrollTo([[edited, 0, 1000]]);
    expect(marked()).toEqual([links()[0]]);
  });

  it('is left out of an agenda with fewer than 2 sessions to choose between', () => {
    const { unmount } = renderAgenda(meeting({ agenda: agenda.slice(0, 4) }));
    expect(screen.queryByRole('navigation')).toBeNull();
    unmount();
    renderAgenda(meeting({ agenda: [] }));
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('is left out of a window without room for it', () => {
    restoreMatchMedia();
    renderAgenda(meeting());
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('keeps an open form, with its draft, as the list arrives', () => {
    const panel = (agenda: MeetingState['agenda']) => (
      <TestMeetingProvider meeting={meeting({ agenda })} user={chairUser}>
        <AgendaPanel />
      </TestMeetingProvider>
    );
    const { rerender } = render(panel(agenda.slice(0, 4)));
    fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
    const name = screen.getByLabelText('Agenda item name');
    fireEvent.change(name, { target: { value: 'Half-typed' } });

    rerender(panel(agenda));
    expect(contents()).toBeInTheDocument();
    expect(screen.getByLabelText('Agenda item name')).toBe(name);
    expect(name).toHaveValue('Half-typed');
  });

  describe('opened at a session', () => {
    const started = () => meeting({ current: { agendaItemId: 'a', topicSpeakers: [] } });

    beforeEach(() => {
      window.history.replaceState(null, '', '#agenda/pm');
    });

    it('scrolls to the session that the URL names, rather than the current item, and focuses it', () => {
      renderAgenda(started());
      expect(scrollIntoView.mock.contexts).toEqual([row('Afternoon')]);
      expect(row('Afternoon')).toHaveFocus();
    });

    it('does so without the list, in a window without room for it', () => {
      restoreMatchMedia();
      renderAgenda(started());
      expect(scrollIntoView.mock.contexts).toEqual([row('Afternoon')]);
    });

    it('scrolls to the current item when the URL names a session that has gone', () => {
      window.history.replaceState(null, '', '#agenda/deleted');
      renderAgenda(started());
      expect(scrollIntoView.mock.contexts).toEqual([row('Proposal A')]);
    });

    it('scrolls to a form left open instead, when the tab is shown again', () => {
      const tab = (hidden: boolean) => (
        <TestMeetingProvider meeting={started()} user={chairUser}>
          <MeetingTab tab="agenda" hidden={hidden}>
            <AgendaPanel />
          </MeetingTab>
        </TestMeetingProvider>
      );
      const { rerender } = render(tab(false));
      fireEvent.click(screen.getByRole('button', { name: 'Add item' }));
      rerender(tab(true));
      scrollIntoView.mockClear();
      rerender(tab(false));
      expect(scrollIntoView.mock.contexts).toEqual([screen.getByRole('form', { name: 'Add agenda item' })]);
    });
  });
});
