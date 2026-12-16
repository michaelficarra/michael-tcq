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
import { ChairDock, type ChairAdvance } from './ChairDock.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { makeMeeting, pausedAfter, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { expectExplained, expectUnavailable } from '../test/availability.js';
import { QUEUE_JUST_CHANGED, type Unavailable } from '../lib/unavailable.js';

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

/** What is current while no agenda item is: before the meeting starts, and after it ends. */
const NOT_STARTED: CurrentContext = { topicSpeakers: [] };
const CONCLUDED: CurrentContext = { topicSpeakers: [], startedAt: RUNNING_CURRENT.startedAt };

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
  advance?: ChairAdvance | null;
  onCreatePoll?: (() => void) | null;
  onNextSpeaker?: () => void;
  onOpenRestore?: () => void;
  socket?: TypedSocket | null;
  /** Why Next speaker is held back for a moment, as after someone else's change to the queue. */
  nextSpeakerUnavailable?: Unavailable;
  /** Render the phone's dock, which most tests here are about. */
  compact?: boolean;
}

function renderDock(meeting: MeetingState, options: DockOptions = {}) {
  const props = {
    onNextSpeaker: options.onNextSpeaker ?? vi.fn(),
    advance: options.advance === undefined ? { label: 'Next agenda item', onClick: vi.fn() } : options.advance,
    onCreatePoll: options.onCreatePoll === undefined ? vi.fn() : options.onCreatePoll,
    onOpenRestore: options.onOpenRestore ?? vi.fn(),
  };
  render(
    <TestMeetingProvider meeting={meeting} user={chair}>
      <PreferencesProvider>
        <SocketContext value={options.socket ?? null}>
          <ChairDock
            {...props}
            nextSpeakerUnavailable={options.nextSpeakerUnavailable}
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

/** The dock's buttons, by the name each gives itself or else the text it starts with. */
const buttonNames = () =>
  within(dock())
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label') ?? button.firstChild?.textContent);

const itemNames = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole('menuitem')
    .map((item) => item.textContent);

afterEach(() => {
  localStorage.removeItem('tcq-keyboard-shortcuts-enabled');
  fit.steps = 0;
});

describe('ChairDock — shortened to fit', () => {
  it('has a button for every action, and a Queue menu, while there is room', () => {
    renderDock(meetingWith([bobsEntry('q1')]), { compact: false });
    expect(buttonNames()).toEqual(['Next speaker', 'Next agenda item', 'Create poll', 'Queue: open']);
  });

  it('folds Create poll and the queue’s actions into Chair actions, leaving the steps as buttons', () => {
    fit.steps = 1;
    const { onCreatePoll } = renderDock(meetingWith([bobsEntry('q1')]), { compact: false });
    expect(buttonNames()).toEqual(['Next speaker', 'Next agenda item', 'Chair actions']);

    const menu = openChairActions();
    expect(itemNames(menu)).toEqual(['Create poll', 'Close queue', 'Copy queue', 'Restore queue…']);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Create poll' }));
    expect(onCreatePoll).toHaveBeenCalledTimes(1);
  });

  it('works either menu by key, from its first item, those that can’t be used included', () => {
    renderDock(meetingWith(), { compact: false });
    const queueButton = screen.getByRole('button', { name: 'Queue: open' });
    fireEvent.click(queueButton);
    expect(screen.getByRole('menuitem', { name: 'Close queue' })).toHaveFocus();
    // Nobody is queued, so there is nothing to copy.
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Copy queue' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Restore queue…' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(queueButton).toHaveFocus();
    cleanup();

    fit.steps = 1;
    renderDock(meetingWith(), { compact: false });
    openChairActions();
    expect(screen.getByRole('menuitem', { name: 'Create poll' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Close queue' })).toHaveFocus();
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
    expect(buttons[0]).toHaveAccessibleName('Next speaker');
    expect(buttons[1]).toHaveAccessibleName('Chair actions');
  });

  it('shows whom Next speaker will call inside the button, as its description', () => {
    const { onNextSpeaker } = renderDock(meetingWith([bobsEntry('q1')]));
    const nextSpeaker = within(dock()).getByRole('button', { name: 'Next speaker' });
    expect(nextSpeaker).toHaveTextContent(/^Next speaker.*Bob$/);
    expect(nextSpeaker).toHaveAccessibleDescription('Up next: Bob');

    fireEvent.click(nextSpeaker);
    expect(onNextSpeaker).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['nobody is speaking', RUNNING_CURRENT],
    ['the presenter’s own turn is under way', { ...RUNNING_CURRENT, speaker: turnOf('github:alice', 'agenda') }],
  ])('says why Next speaker has nothing to do while nobody is queued and %s', (_floor, current) => {
    const { onNextSpeaker } = renderDock(meetingWith([], { current }));
    const nextSpeaker = within(dock()).getByRole('button', { name: 'Next speaker' });
    expect(nextSpeaker).toHaveAccessibleDescription('The queue is empty.');

    expectUnavailable(nextSpeaker);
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
      const nextSpeaker = within(dock()).getByRole('button', { name: 'Next speaker' });
      expect(nextSpeaker).toHaveAccessibleDescription(description);
      fireEvent.click(nextSpeaker);
      expect(onNextSpeaker).toHaveBeenCalledTimes(1);
    },
  );

  it('says the queue is empty, still ending the turn of someone called from it, when the item has no presenters', () => {
    const { onNextSpeaker } = renderDock(
      meetingWith([], { current: { ...RUNNING_CURRENT, speaker: turnOf('github:bob', 'queue') } }),
    );
    const nextSpeaker = within(dock()).getByRole('button', { name: 'Next speaker' });
    expect(nextSpeaker).toHaveAccessibleDescription('The queue is empty.');
    fireEvent.click(nextSpeaker);
    expect(onNextSpeaker).toHaveBeenCalledTimes(1);
  });

  it('asks for the hand-back arrow to be drawn as text, not as an emoji', () => {
    renderDock(
      meetingWith([], {
        current: { ...RUNNING_CURRENT, speaker: turnOf('github:bob', 'queue') },
        agenda: [{ kind: 'item', id: 'item-1', name: 'First', presenterIds: [asUserKey('github:alice')] }],
      }),
    );
    const nextSpeaker = within(dock()).getByRole('button', { name: 'Next speaker' });
    // U+FE0E, the text presentation selector. Without it, macOS draws ↩ in
    // its emoji font, unlike the → beside a name.
    expect(nextSpeaker).toHaveTextContent('↩\uFE0E Back to Alice');
  });

  it('keeps the s shortcut, without showing its key', () => {
    renderDock(meetingWith([bobsEntry('q1')]));
    const nextSpeaker = within(dock()).getByRole('button', { name: 'Next speaker' });
    expect(nextSpeaker).toHaveAttribute('aria-keyshortcuts', 's');
    expect(dock().querySelector('kbd')).toBeNull();
  });

  it('holds the agenda step, Create poll, and the queue’s actions under Chair actions', () => {
    const { advance, onCreatePoll } = renderDock(meetingWith([bobsEntry('q1')]));
    const menu = openChairActions();
    expect(itemNames(menu)).toEqual(['Next agenda item', 'Create poll', 'Close queue', 'Copy queue', 'Restore queue…']);
    expect(within(menu).getByRole('separator')).toBeInTheDocument();

    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Next agenda item' }));
    expect(advance!.onClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(chairActions()).toHaveFocus();

    fireEvent.click(within(openChairActions()).getByRole('menuitem', { name: 'Create poll' }));
    expect(onCreatePoll).toHaveBeenCalledTimes(1);
  });

  it('leaves out what the dock would leave out', () => {
    renderDock(meetingWith(), { advance: null, onCreatePoll: null });
    expect(itemNames(openChairActions())).toEqual(['Close queue', 'Copy queue', 'Restore queue…']);
  });

  it('holds the agenda step’s button in the full dock while it is disabled', () => {
    const onClick = vi.fn();
    renderDock(meetingWith([bobsEntry('q1')]), {
      advance: { label: 'Next agenda item', onClick, unavailable: QUEUE_JUST_CHANGED },
      compact: false,
    });
    const step = within(dock()).getByRole('button', { name: 'Next agenda item' });
    expectUnavailable(step);
    fireEvent.click(step);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('says why the agenda step in the menu is disabled', () => {
    const onClick = vi.fn();
    renderDock(meetingWith([bobsEntry('q1')]), {
      advance: { label: 'Next agenda item', onClick, unavailable: QUEUE_JUST_CHANGED },
    });
    const step = within(openChairActions()).getByRole('menuitem', { name: 'Next agenda item' });
    expectUnavailable(step, QUEUE_JUST_CHANGED);
    fireEvent.click(step);
    expect(onClick).not.toHaveBeenCalled();
    expectExplained(QUEUE_JUST_CHANGED);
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

    fireEvent.click(within(openChairActions()).getByRole('menuitem', { name: 'Open queue' }));
    expect(emit).toHaveBeenCalledWith('queue:setClosed', { closed: false });
  });

  it('copies the queue, confirming above the button', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderDock(meetingWith([bobsEntry('q1')]));

    const menu = openChairActions();
    await act(async () => {
      fireEvent.click(within(menu).getByRole('menuitem', { name: 'Copy queue' }));
    });
    expect(writeText).toHaveBeenCalledWith('New Topic: Topic q1 (bob)');
    expect(screen.getByText('Copied').closest('[popover]')).toHaveAttribute('role', 'status');
  });

  it('opens the restore panel from the menu', () => {
    const { onOpenRestore } = renderDock(meetingWith());
    fireEvent.click(within(openChairActions()).getByRole('menuitem', { name: 'Restore queue…' }));
    expect(onOpenRestore).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

describe.each([
  ['full', false],
  ['compact', true],
])('ChairDock — while no agenda item is current (%s)', (_layout, compact) => {
  const start = () => ({ label: 'Start meeting', onClick: vi.fn() });
  const idle = (current: CurrentContext, entries: QueueEntry[] = [], options: DockOptions = {}) =>
    renderDock(meetingWith(entries, { current }), { compact, advance: null, onCreatePoll: null, ...options });

  it('leads with Start meeting alone before the meeting starts, naming the item it starts on', () => {
    const advance = start();
    idle(NOT_STARTED, [], { advance });
    expect(within(dock()).getAllByRole('button')).toHaveLength(1);

    const button = within(dock()).getByRole('button', { name: 'Start meeting' });
    expect(button).toHaveAccessibleDescription('First up: 1 · First');
    expect(button).not.toHaveAttribute('aria-keyshortcuts');
    fireEvent.click(button);
    expect(advance.onClick).toHaveBeenCalledTimes(1);
  });

  it('leads with Resume meeting alone while the meeting is paused, naming the item that comes next', () => {
    const advance = { label: 'Resume meeting', onClick: vi.fn() };
    const agenda: MeetingState['agenda'] = [
      { kind: 'item', id: 'item-1', name: 'First', presenterIds: [] },
      { kind: 'item', id: 'item-2', name: 'Second', presenterIds: [] },
    ];
    renderDock(meetingWith([], { agenda, current: pausedAfter('item-1') }), { compact, advance, onCreatePoll: null });
    expect(within(dock()).getAllByRole('button')).toHaveLength(1);

    const button = within(dock()).getByRole('button', { name: 'Resume meeting' });
    expect(button).toHaveAccessibleDescription('Next up: 2 · Second');
    fireEvent.click(button);
    expect(advance.onClick).toHaveBeenCalledTimes(1);
  });

  it('names the first item past any session, as plain text', () => {
    renderDock(
      meetingWith([], {
        current: NOT_STARTED,
        agenda: [
          { kind: 'session', id: 's1', name: 'Morning', capacity: 60 },
          { kind: 'item', id: 'item-1', name: '`Math.sumPrecise` for *Stage 4*', presenterIds: [] },
        ],
      }),
      { compact, advance: start(), onCreatePoll: null },
    );
    expect(within(dock()).getByRole('button', { name: 'Start meeting' })).toHaveAccessibleDescription(
      'First up: 1 · Math.sumPrecise for Stage 4',
    );
  });

  it.each([
    ['before the agenda has an item', NOT_STARTED],
    ['once the meeting has concluded', CONCLUDED],
  ])('isn’t there %s', (_when, current) => {
    idle(current);
    expect(screen.queryByRole('region', { name: 'Chair controls' })).not.toBeInTheDocument();
  });
});
