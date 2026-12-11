/**
 * The chair dock's compact layout, for a phone, and the full one short of
 * room. The full dock at its full width is covered through MeetingBody, which
 * renders it (QueuePanel.test.tsx); these are rendered here directly, so each
 * test can set the props MeetingFooter derives from the meeting.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, screen, fireEvent, within } from '@testing-library/react';
import type { CurrentContext, CurrentSpeaker, MeetingState, QueueEntry, User } from '@tcq/shared';
import { asUserKey } from '@tcq/shared';
import { ChairDock } from './ChairDock.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { makeMeeting, RUNNING_CURRENT } from '../test/makeMeeting.js';

// jsdom has no layout, so every row fits in it. Tests of a row that doesn't
// say here how many steps it takes to fit; the measuring is covered in
// useStepsToFit.test.tsx, and in a real browser in e2e/queue.spec.ts.
const fit = vi.hoisted(() => ({ steps: 0 }));
vi.mock('../hooks/useStepsToFit.js', () => ({
  useStepsToFit: (maxSteps: number) => [() => {}, Math.min(fit.steps, maxSteps)],
}));

const chair: User = {
  provider: 'github',
  accountId: 'alice',
  handle: 'alice',
  name: 'Alice',
  organisation: 'ACME',
  avatarUrl: 'https://github.com/alice.png?size=80',
};
const bob: User = { ...chair, accountId: 'bob', handle: 'bob', name: 'Bob', organisation: '' };

function bobsEntry(id: string): QueueEntry {
  return { id, type: 'topic', topic: `Topic ${id}`, userId: asUserKey('github:bob') };
}

/** A turn of `userId`'s, begun by the agenda for a presenter or by calling them from the queue. */
function turnOf(userId: string, source: CurrentSpeaker['source']): CurrentSpeaker {
  return {
    id: `turn-${userId}`,
    userId: asUserKey(userId),
    type: 'topic',
    topic: 'A point',
    source,
    startTime: '2026-01-01T00:00:00.000Z',
  };
}

/** A meeting under way, with `entries` queued. */
function meetingWith(entries: QueueEntry[] = [], overrides: Partial<MeetingState> = {}): MeetingState {
  return makeMeeting(
    {
      current: RUNNING_CURRENT,
      queue: {
        entries: Object.fromEntries(entries.map((entry) => [entry.id, entry])),
        orderedIds: entries.map((entry) => entry.id),
        closed: false,
      },
      ...overrides,
    },
    {
      users: { 'github:alice': chair, 'github:bob': bob },
      chairIds: [asUserKey('github:alice')],
      agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: [] }],
    },
  );
}

interface DockOptions {
  advance?: { label: string; primary: boolean; onClick: () => void; disabled?: boolean } | null;
  onCreatePoll?: (() => void) | null;
  onNextSpeaker?: () => void;
  onOpenRestore?: () => void;
  socket?: TypedSocket | null;
  /** Whether Next Speaker is held back for a moment, as after someone else's change to the queue. */
  nextSpeakerDisabled?: boolean;
  /** Render the phone's dock, which most tests here are about. */
  compact?: boolean;
}

function renderDock(meeting: MeetingState, options: DockOptions = {}) {
  const props = {
    onNextSpeaker: options.onNextSpeaker ?? vi.fn(),
    advance:
      options.advance === undefined ? { label: 'Next Agenda Item', primary: false, onClick: vi.fn() } : options.advance,
    onCreatePoll: options.onCreatePoll === undefined ? vi.fn() : options.onCreatePoll,
    onOpenRestore: options.onOpenRestore ?? vi.fn(),
  };
  render(
    <TestMeetingProvider meeting={meeting} user={chair}>
      <PreferencesProvider>
        <SocketContext value={options.socket ?? null}>
          <ChairDock
            {...props}
            nextSpeakerDisabled={options.nextSpeakerDisabled ?? false}
            getQueueText={() => 'New Topic: Topic q1 (bob)'}
            compact={options.compact ?? true}
          />
        </SocketContext>
      </PreferencesProvider>
    </TestMeetingProvider>,
  );
  return props;
}

const dock = () => screen.getByRole('region', { name: 'Chair controls' });
const chairActions = () => within(dock()).getByRole('button', { name: /^Chair actions/ });

function openChairActions() {
  fireEvent.click(chairActions());
  return screen.getByRole('menu', { name: 'Chair actions' });
}

const itemNames = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('menuitem')
    .map((item) => item.textContent);

afterEach(() => {
  localStorage.removeItem('tcq-keyboard-shortcuts-enabled');
  fit.steps = 0;
});

describe('ChairDock — shortened to fit', () => {
  const buttonNames = () =>
    within(dock())
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label') ?? button.firstChild?.textContent);

  it('has a button for every action, and a Queue menu, while there is room', () => {
    renderDock(meetingWith([bobsEntry('q1')]), { compact: false });
    expect(buttonNames()).toEqual(['Next Speaker', 'Next Agenda Item', 'Create Poll', 'Queue: open']);
  });

  it('folds Create Poll and the queue’s actions into Chair actions, leaving the steps as buttons', () => {
    fit.steps = 1;
    const { onCreatePoll } = renderDock(meetingWith([bobsEntry('q1')]), { compact: false });
    expect(buttonNames()).toEqual(['Next Speaker', 'Next Agenda Item', 'Chair actions']);

    const menu = openChairActions();
    expect(itemNames(menu)).toEqual(['Create Poll', 'Close Queue', 'Copy Queue', 'Restore Queue']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Create Poll' }));
    expect(onCreatePoll).toHaveBeenCalledTimes(1);
  });

  it('works either menu by key, from its first item that can be used', () => {
    renderDock(meetingWith(), { compact: false });
    const queueButton = screen.getByRole('button', { name: 'Queue: open' });
    fireEvent.click(queueButton);
    expect(screen.getByRole('menuitem', { name: 'Close Queue' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Restore Queue' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(queueButton).toHaveFocus();
    cleanup();

    fit.steps = 1;
    renderDock(meetingWith(), { compact: false });
    openChairActions();
    expect(screen.getByRole('menuitem', { name: 'Create Poll' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Close Queue' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(chairActions()).toHaveFocus();
  });

  it('still says when the queue is closed', () => {
    fit.steps = 1;
    const meeting = meetingWith();
    renderDock({ ...meeting, queue: { ...meeting.queue, closed: true } }, { compact: false });
    expect(chairActions()).toHaveTextContent('Closed');
    expect(chairActions()).toHaveAccessibleName('Chair actions, queue closed');
  });
});

describe('ChairDock — compact', () => {
  it('is one button for the main action and one for the rest', () => {
    renderDock(meetingWith([bobsEntry('q1')]));
    const buttons = within(dock()).getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toHaveAccessibleName('Next Speaker');
    expect(buttons[1]).toHaveAccessibleName('Chair actions');
  });

  it('shows whom Next Speaker will call inside the button, as its description', () => {
    const { onNextSpeaker } = renderDock(meetingWith([bobsEntry('q1')]));
    const nextSpeaker = within(dock()).getByRole('button', { name: 'Next Speaker' });
    expect(nextSpeaker).toHaveTextContent(/^Next Speaker.*Bob$/);
    expect(nextSpeaker).toHaveAccessibleDescription('Up next: Bob');

    fireEvent.click(nextSpeaker);
    expect(onNextSpeaker).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['nobody is speaking', RUNNING_CURRENT],
    ['the presenter’s own turn is under way', { ...RUNNING_CURRENT, speaker: turnOf('github:alice', 'agenda') }],
  ])('says why Next Speaker has nothing to do while nobody is queued and %s', (_floor, current) => {
    const { onNextSpeaker } = renderDock(meetingWith([], { current }));
    const nextSpeaker = within(dock()).getByRole('button', { name: 'Next Speaker' });
    expect(nextSpeaker).toHaveAccessibleDescription('The queue is empty');

    expect(nextSpeaker).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(nextSpeaker);
    expect(onNextSpeaker).not.toHaveBeenCalled();
  });

  it.each([
    ['the presenter', ['github:alice'], 'Back to Alice'],
    ['the presenters', ['github:alice', 'github:bob'], 'Back to Alice, Bob'],
  ])(
    'hands the floor back to %s once nobody is queued after someone called from it',
    (_whom, presenterIds, description) => {
      const { onNextSpeaker } = renderDock(
        meetingWith([], {
          current: { ...RUNNING_CURRENT, speaker: turnOf('github:bob', 'queue') },
          agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: presenterIds.map(asUserKey) }],
        }),
      );
      const nextSpeaker = within(dock()).getByRole('button', { name: 'Next Speaker' });
      expect(nextSpeaker).toHaveAccessibleDescription(description);
      fireEvent.click(nextSpeaker);
      expect(onNextSpeaker).toHaveBeenCalledTimes(1);
    },
  );

  it.each<[string, CurrentContext, string[]]>([
    ['the item has no presenters', RUNNING_CURRENT, []],
    // Before the meeting starts, a Point of Order can still be called.
    ['no item is current', { topicSpeakers: [] }, ['github:alice']],
  ])(
    'says the queue is empty, still ending the turn of someone called from it, when %s',
    (_when, current, presenterIds) => {
      const { onNextSpeaker } = renderDock(
        meetingWith([], {
          current: { ...current, speaker: turnOf('github:bob', 'queue') },
          agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: presenterIds.map(asUserKey) }],
        }),
      );
      const nextSpeaker = within(dock()).getByRole('button', { name: 'Next Speaker' });
      expect(nextSpeaker).toHaveAccessibleDescription('The queue is empty');
      fireEvent.click(nextSpeaker);
      expect(onNextSpeaker).toHaveBeenCalledTimes(1);
    },
  );

  it('asks for the hand-back arrow to be drawn as text, not as an emoji', () => {
    renderDock(
      meetingWith([], {
        current: { ...RUNNING_CURRENT, speaker: turnOf('github:bob', 'queue') },
        agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: [asUserKey('github:alice')] }],
      }),
    );
    const nextSpeaker = within(dock()).getByRole('button', { name: 'Next Speaker' });
    // U+FE0E, the text presentation selector. Without it, macOS draws ↩ in
    // its emoji font, unlike the → beside a name.
    expect(nextSpeaker).toHaveTextContent('↩\uFE0E Back to Alice');
  });

  it('keeps the s shortcut, without showing its key', () => {
    renderDock(meetingWith([bobsEntry('q1')]));
    const nextSpeaker = within(dock()).getByRole('button', { name: 'Next Speaker' });
    expect(nextSpeaker).toHaveAttribute('aria-keyshortcuts', 's');
    expect(dock().querySelector('kbd')).toBeNull();
  });

  it('holds the agenda step, Create Poll, and the queue’s actions under Chair actions', () => {
    const { advance, onCreatePoll } = renderDock(meetingWith([bobsEntry('q1')]));
    const menu = openChairActions();
    expect(itemNames(menu)).toEqual(['Next Agenda Item', 'Create Poll', 'Close Queue', 'Copy Queue', 'Restore Queue']);
    expect(within(menu).getByRole('separator')).toBeInTheDocument();

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Next Agenda Item' }));
    expect(advance!.onClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(chairActions()).toHaveFocus();

    fireEvent.click(within(openChairActions()).getByRole('menuitem', { name: 'Create Poll' }));
    expect(onCreatePoll).toHaveBeenCalledTimes(1);
  });

  it('leaves out what the dock would leave out', () => {
    renderDock(meetingWith(), { advance: null, onCreatePoll: null });
    expect(itemNames(openChairActions())).toEqual(['Close Queue', 'Copy Queue', 'Restore Queue']);
  });

  it('makes Start Meeting the main action before the meeting starts, moving Next Speaker into the menu', () => {
    const onClick = vi.fn();
    renderDock(makeMeeting({}, { users: { 'github:alice': chair }, chairIds: [asUserKey('github:alice')] }), {
      advance: { label: 'Start Meeting', primary: true, onClick },
      onCreatePoll: null,
    });
    const start = within(dock()).getByRole('button', { name: 'Start Meeting' });
    expect(within(dock()).queryByRole('button', { name: 'Next Speaker' })).not.toBeInTheDocument();
    fireEvent.click(start);
    expect(onClick).toHaveBeenCalledTimes(1);

    const menu = openChairActions();
    expect(itemNames(menu)).toEqual(['Next Speaker', 'Close Queue', 'Copy Queue', 'Restore Queue']);
    const nextSpeaker = within(menu).getByRole('menuitem', { name: 'Next Speaker' });
    expect(nextSpeaker).toBeDisabled();
    expect(nextSpeaker).toHaveAttribute('title', 'The queue is empty');
  });

  it('holds the agenda step’s button in the full dock while it is disabled', () => {
    const onClick = vi.fn();
    renderDock(meetingWith([bobsEntry('q1')]), {
      advance: { label: 'Next Agenda Item', primary: false, onClick, disabled: true },
      compact: false,
    });
    const step = within(dock()).getByRole('button', { name: 'Next Agenda Item' });
    expect(step).toBeDisabled();
    fireEvent.click(step);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('says why the agenda step in the menu is disabled', () => {
    const onClick = vi.fn();
    renderDock(meetingWith([bobsEntry('q1')]), {
      advance: { label: 'Next Agenda Item', primary: false, onClick, disabled: true },
    });
    const step = within(openChairActions()).getByRole('menuitem', { name: 'Next Agenda Item' });
    expect(step).toBeDisabled();
    expect(step).toHaveAttribute('title', 'The queue just changed');
  });

  it('says why Next Speaker is held back for a moment after the queue changed', () => {
    renderDock(meetingWith([bobsEntry('q1')], { current: { topicSpeakers: [] } }), {
      advance: { label: 'Start Meeting', primary: true, onClick: vi.fn() },
      nextSpeakerDisabled: true,
    });

    const nextSpeaker = within(openChairActions()).getByRole('menuitem', { name: 'Next Speaker' });
    expect(nextSpeaker).toBeDisabled();
    expect(nextSpeaker).toHaveAttribute('title', 'The queue just changed');
  });

  it('shows "Closed" on the button while the queue is closed, and reopens it from the menu', () => {
    const emit = vi.fn();
    const meeting = meetingWith();
    renderDock(
      { ...meeting, queue: { ...meeting.queue, closed: true } },
      { socket: { emit } as unknown as TypedSocket },
    );
    const button = chairActions();
    expect(button).toHaveTextContent('Closed');
    expect(button).toHaveAccessibleName('Chair actions, queue closed');

    fireEvent.click(within(openChairActions()).getByRole('menuitem', { name: 'Open Queue' }));
    expect(emit).toHaveBeenCalledWith('queue:setClosed', { closed: false });
  });

  it('says nothing of the queue’s state while the meeting isn’t running', () => {
    renderDock(makeMeeting({}, { users: { 'github:alice': chair }, chairIds: [asUserKey('github:alice')] }), {
      advance: null,
      onCreatePoll: null,
    });
    expect(chairActions()).toHaveAccessibleName('Chair actions');
    expect(chairActions()).toHaveTextContent(/^$/);
  });

  it('copies the queue, confirming above the button', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderDock(meetingWith([bobsEntry('q1')]));

    const menu = openChairActions();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Copy Queue' }));
    });
    expect(writeText).toHaveBeenCalledWith('New Topic: Topic q1 (bob)');
    expect(screen.getByText('Copied').closest('[popover]')).toHaveAttribute('role', 'status');
  });

  it('opens the restore panel from the menu', () => {
    const { onOpenRestore } = renderDock(meetingWith());
    fireEvent.click(within(openChairActions()).getByRole('menuitem', { name: 'Restore Queue' }));
    expect(onOpenRestore).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
