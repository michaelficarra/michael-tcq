/**
 * The phone's sheet, with the editors of the Agenda and Log tabs in it. Queue
 * topics, and the reasons for points of order, have a suite of their own (see
 * `SheetedTopicEditor.test.tsx`), as the sheet also has to follow those from
 * place to place. That every form keeps what was typed until the server accepts
 * it is tested in `submittedForms.test.tsx`, and what needs a real browser, such
 * as taps outside the sheet, in `e2e/phone-layout.spec.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { LogEntry, MeetingState, User } from '@tcq/shared';
import { MeetingBody } from './MeetingBody.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { SocketContext } from '../contexts/SocketContext.js';
import { DEBOUNCE_MS } from '../hooks/useActionPause.js';
import { SWIPE_THRESHOLD_PX } from '../hooks/useSheetSwipe.js';
import type { Tab } from '../lib/meetingTabs.js';
import { makeMeeting, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { matchPhone } from '../test/matchPhone.js';
import { answeringSocket, type Answer } from '../test/mockSocket.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';

const chair: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: '',
  avatarUrl: '',
};

/** A meeting on the second of its 3 agenda items, the first of which has been discussed. */
const MEETING: MeetingState = makeMeeting({
  users: { 'github:alice': chair },
  chairIds: ['github:alice'],
  agenda: [
    { kind: 'item', id: 'item-1', name: 'Opening', presenterIds: [] },
    { kind: 'item', id: 'item-2', name: 'A *current* item', presenterIds: [] },
    { kind: 'session', id: 'session-1', name: 'Afternoon', capacity: 60 },
    { kind: 'item', id: 'item-3', name: 'Decimal', presenterIds: ['github:alice'], durationMs: 30 * 60_000 },
  ],
  current: { ...RUNNING_CURRENT, agendaItemId: 'item-2' },
  prologue: 'Welcome',
});

const LOG: LogEntry[] = [
  {
    type: 'agenda-item-started',
    id: 'started',
    timestamp: '2026-01-01T00:00:00.000Z',
    chairId: 'github:alice',
    itemName: 'Opening',
    itemId: 'item-1',
    itemPresenterIds: [],
  },
  {
    type: 'agenda-item-finished',
    id: 'finished',
    timestamp: '2026-01-01T00:10:00.000Z',
    chairId: 'github:alice',
    itemName: 'Opening',
    duration: 60_000,
    participantIds: [],
    conclusion: 'No changes',
  },
];

/** Render the meeting's tabs to its chair. `answers` holds the server's answer to each submission. */
function renderTabs(tab: Tab, meeting = MEETING) {
  const emit = vi.fn();
  const answers: Answer[] = [];
  const socket = answeringSocket(emit, (answer) => answers.push(answer));
  const tree = (meeting: MeetingState, tab: Tab) => (
    <TestMeetingProvider meeting={meeting} user={chair}>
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
  const { rerender } = render(tree(meeting, tab));
  return { emit, answers, show: (next: MeetingState, nextTab = tab) => rerender(tree(next, nextTab)) };
}

const sheet = () => screen.getByRole<HTMLDialogElement>('dialog');
const inSheet = (name: string) => within(sheet()).getByRole('button', { name });
const expectClosed = () => expect(document.querySelector('dialog[open]')).toBeNull();
/** A press with a finger. One made by a key, or by a script, has a `detail` of 0. */
const tap = (element: HTMLElement) => fireEvent.click(element, { detail: 1 });
const settle = () => act(() => vi.advanceTimersByTime(DEBOUNCE_MS));

const chooseAction = (menu: string, action: string) => {
  fireEvent.click(screen.getByRole('button', { name: menu }));
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
};

interface Editor {
  name: string;
  tab: Tab;
  /** The button that opens it, which the focus goes back to. */
  opener: string;
  /** The item to choose, if that button opens a menu. */
  action?: string;
  /** What the sheet is titled, and what it says beneath that. */
  title: string;
  note?: string;
  /** Its first field, what that starts with, and what the form sends once something else is typed there. */
  field: string;
  startsWith: string;
  sends: [event: string, payload: object];
}

const TYPED = 'What I typed';

/** The editors that are dismissed as a queue topic's is. */
const shortEditors: Editor[] = [
  {
    name: 'a new agenda item',
    tab: 'agenda',
    opener: 'Add item',
    title: 'New Agenda Item',
    field: 'Agenda Item Name',
    startsWith: '',
    sends: ['agenda:add', { name: TYPED }],
  },
  {
    name: 'an agenda item to go below another',
    tab: 'agenda',
    opener: 'Actions for A current item',
    action: 'Add item below',
    title: 'New Agenda Item',
    note: 'Below “A current item”',
    field: 'Agenda Item Name',
    startsWith: '',
    sends: ['agenda:add', { name: TYPED, afterId: 'item-2' }],
  },
  {
    name: 'an agenda item being edited',
    tab: 'agenda',
    opener: 'Actions for Decimal',
    action: 'Edit',
    title: 'Edit Agenda Item',
    field: 'Agenda item name',
    startsWith: 'Decimal',
    sends: ['agenda:edit', { id: 'item-3', name: TYPED }],
  },
  {
    name: 'a session being edited',
    tab: 'agenda',
    opener: 'Actions for session Afternoon',
    action: 'Edit',
    title: 'Edit Session',
    field: 'Session name',
    startsWith: 'Afternoon',
    sends: ['session:edit', { id: 'session-1', name: TYPED }],
  },
];

/** The editors of texts that can be long, which only Cancel discards. */
const longEditors: Editor[] = [
  {
    name: 'the prologue',
    tab: 'agenda',
    opener: 'Prologue actions',
    action: 'Edit',
    title: 'Prologue',
    field: 'Agenda prologue',
    startsWith: 'Welcome',
    sends: ['agenda:setPrologue', { prologue: TYPED }],
  },
  {
    name: 'a new epilogue',
    tab: 'agenda',
    opener: 'Add an agenda epilogue',
    title: 'Epilogue',
    field: 'Agenda epilogue',
    startsWith: '',
    sends: ['agenda:setEpilogue', { epilogue: TYPED }],
  },
  {
    name: 'a conclusion',
    tab: 'log',
    opener: 'Edit conclusion',
    title: 'Conclusion',
    note: '1 · Opening',
    field: 'Conclusion',
    startsWith: 'No changes',
    sends: ['conclusion:edit', { finishedId: 'finished', conclusion: TYPED }],
  },
];

const editors = [...shortEditors, ...longEditors];

describe('the sheet, on phones, for editors other than a topic’s', () => {
  let restorePhone: () => void;
  beforeEach(() => {
    restorePhone = matchPhone(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(LOG)),
    );
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    restorePhone();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const fieldOf = (editor: Editor) => within(sheet()).getByRole<HTMLTextAreaElement>('textbox', { name: editor.field });
  const typeIn = (editor: Editor, text = TYPED) => fireEvent.change(fieldOf(editor), { target: { value: text } });

  /** Press what opens `editor`, focusing it first, as a browser does. */
  async function press(editor: Editor) {
    const opener = await screen.findByRole('button', { name: editor.opener });
    opener.focus();
    if (editor.action) chooseAction(editor.opener, editor.action);
    else fireEvent.click(opener);
    return opener;
  }

  async function openEditor(editor: Editor) {
    const rendered = renderTabs(editor.tab);
    const opener = await press(editor);
    return { ...rendered, opener };
  }

  it.each(editors)('$name: opens in it, says what it is, and starts in the first field', async (editor) => {
    await openEditor(editor);
    expect(sheet()).toHaveAccessibleName(editor.title);
    expect(within(sheet()).getByRole('heading', { name: editor.title })).toBeInTheDocument();
    if (editor.note) expect(within(sheet()).getByText(editor.note)).toBeInTheDocument();
    else expect(sheet()).not.toHaveTextContent('Below');
    expect(fieldOf(editor)).toHaveFocus();
    expect(fieldOf(editor)).toHaveValue(editor.startsWith);
  });

  it.each(editors)('$name: is nowhere else on the page, which stays as it was', async (editor) => {
    const { opener } = await openEditor(editor);
    expect(document.querySelector('main form')).toBeNull();
    expect(opener).toBeInTheDocument();
  });

  it.each(editors)('$name: stays until what it sends is accepted, then closes', async (editor) => {
    const { emit, answers } = await openEditor(editor);
    typeIn(editor);
    fireEvent.submit(fieldOf(editor).form!);
    expect(emit).toHaveBeenCalledExactlyOnceWith(editor.sends[0], expect.objectContaining(editor.sends[1]));
    expect(fieldOf(editor)).toHaveValue(TYPED);
    act(() => answers[0](null, { ok: true }));
    expectClosed();
  });

  it.each(editors)('$name: starts afresh when it is opened again, even at once', async (editor) => {
    const { emit } = await openEditor(editor);
    typeIn(editor);
    fireEvent.click(inSheet('Cancel'));
    expectClosed();
    expect(emit).not.toHaveBeenCalled();
    await press(editor);
    expect(fieldOf(editor)).toHaveValue(editor.startsWith);
  });

  it.each(editors)('$name: is kept while another tab is shown, then comes back as it was', async (editor) => {
    const { show } = await openEditor(editor);
    typeIn(editor);
    show(MEETING, 'queue');
    expectClosed();
    act(() => vi.advanceTimersByTime(1000));
    show(MEETING);
    expect(fieldOf(editor)).toHaveValue(TYPED);
    expect(fieldOf(editor)).toHaveFocus();
  });

  // As a phone does when it is turned on its side.
  it.each(editors)('$name: moves to its place on the page, and back, as the window is resized', async (editor) => {
    const { show } = await openEditor(editor);
    typeIn(editor);
    const resize = (phone: boolean) => {
      restorePhone();
      restorePhone = matchPhone(phone);
      show({ ...MEETING });
    };
    resize(false);
    expectClosed();
    const inPlace = screen.getByRole('textbox', { name: editor.field });
    expect(inPlace.closest('main')).not.toBeNull();
    expect(inPlace).toHaveValue(TYPED);

    resize(true);
    expect(fieldOf(editor)).toHaveValue(TYPED);
    expect(document.querySelector('main form')).toBeNull();
  });

  it.each(editors)('$name: isn’t pressed, or closed, by the 2nd tap of a double tap', async (editor) => {
    const { emit } = await openEditor(editor);
    expect(sheet()).toHaveAttribute('closedby', 'closerequest');
    tap(inSheet('Cancel'));
    expect(sheet()).toBeInTheDocument();
    settle();
    expect(sheet()).toHaveAttribute('closedby', 'any');
    tap(inSheet('Cancel'));
    expectClosed();
    expect(emit).not.toHaveBeenCalled();
  });

  describe('dismissing it', () => {
    /** Drag the sheet's heading down far enough to count as a swipe. */
    function swipeDown() {
      const heading = within(sheet()).getByRole('heading');
      fireEvent.pointerDown(heading, { pointerId: 1, clientY: 600 });
      fireEvent.pointerMove(heading, { pointerId: 1, clientY: 600 + SWIPE_THRESHOLD_PX });
      fireEvent.pointerUp(heading, { pointerId: 1, clientY: 600 + SWIPE_THRESHOLD_PX });
    }
    /** Click outside the sheet. jsdom gives it no size, so any click on the dialog itself is. */
    const tapOutside = () => fireEvent.click(sheet(), { clientX: 10, clientY: 10 });
    /** Ask for it to be closed, as Esc does, and the back gesture: the browser closes it unless it is stopped. */
    function requestClose() {
      const dialog = sheet();
      act(() => {
        if (dialog.dispatchEvent(new Event('cancel', { cancelable: true }))) dialog.close();
      });
    }
    const WAYS: [string, () => void][] = [
      ['a swipe down', swipeDown],
      ['a tap outside', tapOutside],
      ['Esc or the back gesture', requestClose],
    ];

    for (const [how, dismiss] of WAYS) {
      it.each(shortEditors)(`$name: ${how} cancels it`, async (editor) => {
        const { emit } = await openEditor(editor);
        typeIn(editor);
        dismiss();
        expectClosed();
        expect(emit).not.toHaveBeenCalled();
      });

      it.each(longEditors)(`$name: ${how} closes it only while nothing has changed`, async (editor) => {
        await openEditor(editor);
        settle();
        typeIn(editor);
        dismiss();
        expect(fieldOf(editor)).toHaveValue(TYPED);

        // Put back as it was, there is nothing to lose.
        typeIn(editor, editor.startsWith);
        dismiss();
        expectClosed();
      });
    }

    it.each(longEditors)('$name: leaves the sheet to the browser’s own rule against closing', async (editor) => {
      await openEditor(editor);
      typeIn(editor);
      expect(sheet()).toHaveAttribute('closedby', 'none');
    });

    it.each(longEditors)('$name: Cancel discards even what has changed', async (editor) => {
      const { emit } = await openEditor(editor);
      typeIn(editor);
      tap(inSheet('Cancel'));
      expectClosed();
      expect(emit).not.toHaveBeenCalled();
    });
  });

  it('says why it was refused in a toast while its tab is hidden, and in the sheet once that is shown', async () => {
    const [editor] = shortEditors;
    const { answers, show } = await openEditor(editor);
    typeIn(editor);
    fireEvent.click(inSheet('Create'));
    show(MEETING, 'queue');
    act(() => answers[0](null, { ok: false, error: 'The agenda is full' }));
    const toasts = () => screen.queryAllByText('The agenda is full').filter((text) => !text.closest('dialog'));
    expectClosed();
    expect(toasts()).toHaveLength(1);

    show(MEETING, 'agenda');
    expect(within(sheet()).getByText('The agenda is full')).toBeInTheDocument();
    expect(fieldOf(editor)).toHaveValue(TYPED);
    // It isn't announced a second time for a look at another tab.
    show(MEETING, 'queue');
    expect(toasts()).toHaveLength(1);
  });

  it('doesn’t add an item twice when Create is pressed again as the sheet closes', async () => {
    const [editor] = shortEditors;
    const { emit, answers } = await openEditor(editor);
    typeIn(editor);
    const create = inSheet('Create');
    tap(create);
    act(() => answers[0](null, { ok: true }));
    expectClosed();
    // Still on the page, as the sheet slides away.
    expect(create).toBeInTheDocument();
    tap(create);
    fireEvent.click(create);
    expect(emit).toHaveBeenCalledOnce();
  });

  it('keeps a presenter who was being typed as the window is resized', async () => {
    const editor = shortEditors[2];
    const { emit, show } = await openEditor(editor);
    const presenters = () => screen.getByRole('combobox', { name: 'Presenters' });
    fireEvent.change(presenters(), { target: { value: 'bob' } });
    restorePhone();
    restorePhone = matchPhone(false);
    show({ ...MEETING });
    expect(presenters()).toHaveValue('bob');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(emit).toHaveBeenCalledExactlyOnceWith(
      'agenda:edit',
      expect.objectContaining({ presenters: [{ provider: 'github', accountId: 'alice' }, { handle: 'bob' }] }),
    );
  });

  it('has the form being typed in, of those open in place, once the window narrows', async () => {
    restorePhone();
    restorePhone = matchPhone(false);
    const [prologue] = longEditors;
    const { show } = await openEditor(prologue);
    const item = shortEditors[2];
    await press(item);
    expect(screen.getByRole('textbox', { name: item.field })).toHaveFocus();

    restorePhone();
    restorePhone = matchPhone(true);
    show({ ...MEETING });
    expect(fieldOf(item)).toHaveFocus();
    fireEvent.click(inSheet('Cancel'));
    expect(fieldOf(prologue)).toHaveFocus();
  });

  it('slides away once its form is finished, though another waits on a hidden tab', async () => {
    const { show } = await openEditor(shortEditors[0]);
    show(MEETING, 'log');
    const conclusion = longEditors[2];
    await press(conclusion);
    const closing = sheet();
    expect(closing).toHaveAccessibleName(conclusion.title);

    fireEvent.click(inSheet('Cancel'));
    expectClosed();
    // Still on the page, for the browser to slide it away, and to put the focus back where it was.
    expect(closing).toBeInTheDocument();
    expect(closing).toHaveAttribute('aria-label', conclusion.title);
    expect(within(closing).getByLabelText(conclusion.field)).toBeInTheDocument();

    show(MEETING, 'agenda');
    expect(fieldOf(shortEditors[0])).toBeInTheDocument();
  });

  it('isn’t covered by the dialog of an agenda that was read meanwhile, which opens once it closes', async () => {
    let answer!: (res: Response) => void;
    vi.stubGlobal(
      'fetch',
      vi.fn((endpoint: string) =>
        endpoint.endsWith('/read-agenda-file')
          ? new Promise<Response>((resolve) => (answer = resolve))
          : Promise.resolve(Response.json(LOG)),
      ),
    );
    renderTabs('agenda');
    const file = new File(['[]'], 'agenda.json', { type: 'application/json' });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Agenda file'), { target: { files: [file] } });
    });
    const [newItem] = shortEditors;
    await press(newItem);
    await act(async () => answer(Response.json({ entries: [{ type: 'topic', name: 'Late addition' }] })));

    expect(sheet()).toHaveAccessibleName(newItem.title);
    fireEvent.click(inSheet('Cancel'));
    expect(sheet()).toHaveAccessibleName('Import agenda');
  });

  it('closes if the item being edited is deleted by another chair', async () => {
    const { show } = await openEditor(shortEditors[2]);
    show({ ...MEETING, agenda: MEETING.agenda.filter(({ id }) => id !== 'item-3') });
    expectClosed();
  });

  it('is where a new item goes, after all, when another chair deletes the one that it was to follow', async () => {
    const editor = shortEditors[1];
    const { emit, show } = await openEditor(editor);
    typeIn(editor);
    show({ ...MEETING, agenda: MEETING.agenda.filter(({ id }) => id !== 'item-2') });
    expect(fieldOf(editor)).toHaveValue(TYPED);
    expect(within(sheet()).getByText('Below “Opening”')).toBeInTheDocument();
    fireEvent.submit(fieldOf(editor).form!);
    expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:add', expect.objectContaining({ afterId: 'item-1' }));
  });

  describe('when another chair changes the prologue meanwhile', () => {
    const [prologue] = longEditors;
    const theirs = { ...MEETING, prologue: 'Theirs' };
    const WARNING = /Another chair has updated the prologue while you were editing/;

    it('says so in the sheet, as nothing outside it can be read or pressed', async () => {
      const { show } = await openEditor(prologue);
      typeIn(prologue);
      show(theirs);
      expect(screen.getAllByText(WARNING)).toHaveLength(1);
      expect(within(sheet()).getByRole('alert')).toHaveTextContent(WARNING);
    });

    it('asks before overwriting theirs, over the sheet, which stays until it is saved', async () => {
      const { emit, answers, show } = await openEditor(prologue);
      typeIn(prologue);
      show(theirs);
      fireEvent.click(inSheet('Save'));
      expect(emit).not.toHaveBeenCalled();

      const confirm = screen.getByRole('dialog', { name: 'Overwrite Prologue' });
      const editing = screen.getByRole('dialog', { name: 'Prologue' });
      fireEvent.click(within(confirm).getByRole('button', { name: 'Save anyway' }));
      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:setPrologue', { prologue: TYPED });
      expect(editing).toHaveAttribute('open');
      act(() => answers[0](null, { ok: true }));
      expectClosed();
    });

    it('waits behind that question if the window narrows with it open', async () => {
      restorePhone();
      restorePhone = matchPhone(false);
      const { emit, show } = await openEditor(prologue);
      fireEvent.change(screen.getByRole('textbox', { name: prologue.field }), { target: { value: TYPED } });
      show(theirs);
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      restorePhone();
      restorePhone = matchPhone(true);
      show({ ...theirs });
      expect(sheet()).toHaveAccessibleName('Overwrite Prologue');

      fireEvent.click(inSheet('Cancel'));
      expect(sheet()).toHaveAccessibleName('Prologue');
      expect(fieldOf(prologue)).toHaveValue(TYPED);
      fireEvent.click(inSheet('Save'));
      fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }));
      expect(emit).toHaveBeenCalledExactlyOnceWith('agenda:setPrologue', { prologue: TYPED });
    });

    it('warns in a toast instead, once the window is too wide for the sheet, and back', async () => {
      const { show } = await openEditor(prologue);
      typeIn(prologue);
      show(theirs);
      restorePhone();
      restorePhone = matchPhone(false);
      show({ ...theirs });
      expectClosed();
      expect(screen.getByText(WARNING).closest('[role="status"]')).not.toBeNull();

      restorePhone();
      restorePhone = matchPhone(true);
      show({ ...theirs });
      expect(screen.getAllByText(WARNING)).toHaveLength(1);
      expect(within(sheet()).getByRole('alert')).toHaveTextContent(WARNING);
    });
  });
});
