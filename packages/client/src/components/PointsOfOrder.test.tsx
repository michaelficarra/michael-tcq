/**
 * Points of order, wherever the meeting shows them: the card on the Queue tab,
 * the lines above the other tabs, and the same lines over the queue once the
 * card has scrolled away. What needs a real browser, such as the last of those
 * taking over as the tab scrolls, is in `e2e/points-of-order.spec.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { MeetingState, PointOfOrder, User } from '@tcq/shared';
import { MAX_POINTS_OF_ORDER, MAX_QUEUE_TOPIC_LENGTH, MAX_SUPPORTERS, asUserKey, userKey } from '@tcq/shared';
import { MeetingBody } from './MeetingBody.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { SocketContext, type TypedSocket } from '../contexts/SocketContext.js';
import { DEBOUNCE_MS } from '../hooks/useActionPause.js';
import { POINTS_OF_ORDER_CHANGED } from '../hooks/usePointOfOrderGuard.js';
import type { Tab } from '../lib/meetingTabs.js';
import { expectAvailable, expectUnavailable } from '../test/availability.js';
import { makeMeeting, RUNNING_CURRENT } from '../test/makeMeeting.js';
import { matchPhone } from '../test/matchPhone.js';
import { answeringSocket } from '../test/mockSocket.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';

const person = (handle: string, name: string): User => ({
  provider: 'github',
  accountId: handle,
  handle,
  name,
  organisation: '',
  avatarUrl: '',
});
/** The meeting's chair, who is also speaking. */
const chair = person('carol', 'Carol');
const alice = person('alice', 'Alice');
const bob = person('bob', 'Bob');

const point = (id: string, by: User, reason: string, extra: Partial<PointOfOrder> = {}): PointOfOrder => ({
  id,
  userId: userKey(by),
  reason,
  // Well clear of a whole number of minutes, as the clock they are timed by runs behind this one.
  raisedAt: new Date(Date.now() - 2.5 * 60_000).toISOString(),
  ...extra,
});
/** Alice's, which everyone can read. */
const NO_SOUND = point('p1', alice, 'No sound');
/** Alice's, as they write it. */
const UNWRITTEN = point('p1', alice, 'Point of Order', { pending: true });
const NO_VIDEO = point('p2', bob, 'No video');

/** A meeting under way with these points of order up, and somebody speaking. */
function meetingWith(points: PointOfOrder[], overrides: Partial<MeetingState> = {}): MeetingState {
  const turn = {
    userId: userKey(chair),
    type: 'topic' as const,
    topic: 'What is under discussion',
    startTime: '2026-01-01T00:00:00.000Z',
  };
  return makeMeeting({
    users: Object.fromEntries([chair, alice, bob].map((user) => [userKey(user), user])),
    chairIds: [userKey(chair)],
    agenda: [{ kind: 'item', id: 'item-1', name: 'An item', presenterIds: [] }],
    current: { ...RUNNING_CURRENT, speaker: { ...turn, id: 's1', source: 'queue' }, topicSpeakers: [turn] },
    ...(points.length > 0 ? { pointsOfOrder: points } : {}),
    ...overrides,
  });
}

interface View {
  user?: User;
  tab?: Tab;
  presenting?: boolean;
  addedHere?: readonly string[];
  connected?: boolean;
}

/** Render the meeting's tabs, and return a function that shows them another state of it, or another tab. */
function open(points: PointOfOrder[], view: View & { overrides?: Partial<MeetingState> } = {}) {
  const emit = vi.fn();
  const onRaisePointOfOrder = vi.fn();
  const socket: TypedSocket = answeringSocket(emit);
  let shown = { points, ...view };
  const tree = () => {
    const { user = bob, tab = 'queue', presenting = false, addedHere, connected, overrides } = shown;
    return (
      <TestMeetingProvider
        meeting={meetingWith(shown.points, overrides)}
        user={user}
        addedHere={addedHere}
        connected={connected}
      >
        <PreferencesProvider>
          <SocketContext value={socket}>
            <MeetingBody
              activeTab={tab}
              onTabChange={() => {}}
              presenting={presenting}
              nextSpeaker={{ advance: () => {}, unavailable: undefined, undo: () => {}, offersUndo: false }}
              onAddEntry={() => {}}
              onRaisePointOfOrder={onRaisePointOfOrder}
              onSavedTopic={() => {}}
            />
          </SocketContext>
        </PreferencesProvider>
      </TestMeetingProvider>
    );
  };
  const { rerender } = render(tree());
  const show = (next: Partial<typeof shown>) => {
    shown = { ...shown, ...next };
    rerender(tree());
  };
  return { emit, onRaisePointOfOrder, show };
}

/** What shows the points of order, on whichever tab is open. */
const region = () => screen.getByRole('region', { name: /^Points? of Order/ });
const rows = () => within(region()).getAllByRole('listitem');
const button = (name: string | RegExp) => within(region()).getByRole('button', { name });
/** The words on the buttons in a row, or in all of them. */
const buttonsIn = (row: HTMLElement = region()) =>
  within(row)
    .queryAllByRole('button')
    .map((b) => b.textContent);
const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Reason for your Point of Order' });
const queryField = () => screen.queryByRole('textbox', { name: 'Reason for your Point of Order' });
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
const follows = (earlier: Element, later: Element) =>
  Boolean(earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING);

const OTHER_TABS = ['agenda', 'log', 'help'] as const;
const EVERY_TAB = ['queue', ...OTHER_TABS] as const;

/** Set by the tests of phones. */
let restorePhone: () => void = () => {};
beforeEach(() => {
  // With the clock that `point` reads, as the tests of pauses move it.
  vi.useFakeTimers();
});
afterEach(() => {
  restorePhone();
  restorePhone = () => {};
  vi.useRealTimers();
});

describe('where points of order are', () => {
  it('heads the Queue tab with a card, above who is speaking', () => {
    open([NO_SOUND]);
    expect(region()).toHaveAccessibleName('Point of Order');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent('No sound');
    expect(rows()[0]).toHaveTextContent('Alice');
    expect(rows()[0]).toHaveTextContent('2m ago');
    expect(follows(region(), screen.getByRole('region', { name: 'Speaking' }))).toBe(true);
  });

  it.each(OTHER_TABS)('has a line above who is speaking on the %s tab, which leads to the Queue tab', (tab) => {
    open([NO_SOUND], { tab });
    expect(screen.getAllByRole('region', { name: /^Points? of Order/ })).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent('No sound');
    expect(rows()[0]).toHaveTextContent('Alice');
    expect(follows(region(), screen.getByRole('region', { name: 'Speaking' }))).toBe(true);

    const link = within(rows()[0]).getByRole('link', { name: /^Queue/ });
    expect(link).toHaveAttribute('href', '#queue');
    const onClick = vi.fn((e: Event) => e.preventDefault());
    link.addEventListener('click', onClick);
    fireEvent.click(within(rows()[0]).getByText('No sound'));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it.each(EVERY_TAB)('has nothing on the %s tab while there are none', (tab) => {
    open([], { tab });
    expect(screen.queryByRole('region', { name: /^Points? of Order/ })).not.toBeInTheDocument();
  });

  it.each(EVERY_TAB)('is there on the %s tab before the meeting starts, with nobody speaking', (tab) => {
    open([NO_SOUND], { tab, overrides: { current: { topicSpeakers: [] } } });
    expect(rows()).toHaveLength(1);
    expect(screen.queryByRole('region', { name: 'Speaking' })).not.toBeInTheDocument();
  });

  it('lists them all in the card, oldest first, and counts them', () => {
    const points = Array.from({ length: 5 }, (_, i) => point(`p${i}`, person(`p${i}`, `P${i}`), `Reason ${i}`));
    open(points);
    expect(region()).toHaveAccessibleName('Points of Order · 5');
    expect(rows().map((row) => row.textContent)).toEqual(points.map((_, i) => expect.stringContaining(`Reason ${i}`)));
  });

  describe('with more than 3 up, above the other tabs', () => {
    const others = Array.from({ length: 5 }, (_, i) => point(`o${i}`, person(`o${i}`, `O${i}`), `Reason ${i}`));
    const reasons = () => rows().flatMap((row) => /Reason \d|No sound/.exec(row.textContent)?.[0] ?? []);

    it('has the 3 oldest, then says how many more there are', () => {
      open(others, { tab: 'agenda' });
      expect(reasons()).toEqual(['Reason 0', 'Reason 1', 'Reason 2']);
      expect(within(region()).getByRole('link', { name: '2 more Points of Order' })).toHaveAttribute('href', '#queue');
    });

    it('has the viewer’s own in place of the last of those, if it would be left out', () => {
      open([...others, NO_SOUND], { tab: 'agenda', user: alice });
      expect(reasons()).toEqual(['Reason 0', 'Reason 1', 'No sound']);
      expect(within(region()).getByRole('link', { name: '3 more Points of Order' })).toBeInTheDocument();
    });
  });

  it('shows typing dots while a reason is being written', () => {
    open([UNWRITTEN]);
    expect(within(rows()[0]).getByRole('status', { name: 'Writing the reason' })).toBeInTheDocument();
    expect(rows()[0]).not.toHaveTextContent('Point of Order');
    expect(rows()[0]).toHaveTextContent('Alice');
  });
});

describe('what can be done about a point of order', () => {
  describe.each(['queue', 'agenda'] as const)('on the %s tab', (tab) => {
    it('gives its raiser Edit and Withdraw', () => {
      const { emit } = open([NO_SOUND, NO_VIDEO], { tab, user: alice });
      expect(buttonsIn(rows()[0])).toEqual(['Edit', 'Withdraw']);
      expect(buttonsIn(rows()[1])).toEqual(['👍+1']);
      fireEvent.click(button('Withdraw your Point of Order'));
      expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:remove', { id: 'p1' });
    });

    it('gives a chair Done on every one, in place of Withdraw on their own', () => {
      const { emit } = open([NO_SOUND, point('p3', chair, 'No notes')], { tab, user: chair });
      expect(buttonsIn(rows()[0])).toEqual(['👍+1', 'Done']);
      expect(buttonsIn(rows()[1])).toEqual(['Edit', 'Done']);
      fireEvent.click(button('Done with Alice’s Point of Order'));
      expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:remove', { id: 'p1' });
    });

    it('lets a chair be done with one before its reason is written, and nobody +1 it', () => {
      open([UNWRITTEN], { tab, user: chair });
      expect(buttonsIn()).toEqual(['Done']);
    });

    it('lets anyone else +1 it, and withdraw that', () => {
      const { emit, show } = open([NO_SOUND], { tab });
      expect(button('+1 Point of Order: No sound')).toHaveAttribute('aria-pressed', 'false');
      fireEvent.click(button('+1 Point of Order: No sound'));
      expect(emit).toHaveBeenLastCalledWith('pointOfOrder:support', { id: 'p1', supported: true });

      show({ points: [{ ...NO_SOUND, supporters: [userKey(chair), userKey(bob)] }] });
      expect(button('+1 Point of Order: No sound')).toHaveAttribute('aria-pressed', 'true');
      expect(within(region()).getByRole('group', { name: '+1s' })).toBeInTheDocument();
      fireEvent.click(button('+1 Point of Order: No sound'));
      expect(emit).toHaveBeenLastCalledWith('pointOfOrder:support', { id: 'p1', supported: false });
    });
  });

  it('shows its raiser the +1s, with no button to add one', () => {
    open([{ ...NO_SOUND, supporters: [userKey(bob)] }], { user: alice });
    const stack = within(region()).getByRole('group', { name: '+1s' });
    // The avatars are a button too, which lists who gave them.
    expect(within(stack).getByRole('button')).toHaveAccessibleName('Bob');
    expect(buttonsIn().filter((name) => name !== '')).toEqual(['Edit', 'Withdraw']);
    expect(within(region()).queryByRole('button', { name: /^\+1 Point of Order/ })).toBeNull();
  });

  it('says why none can be +1’d once the meeting has as many as it can hold', () => {
    const supporters = Array.from({ length: MAX_SUPPORTERS }, (_, i) => asUserKey(`github:s${i}`));
    open([{ ...NO_SOUND, supporters }, NO_VIDEO], { user: chair });
    expectUnavailable(button('+1 Point of Order: No video'), 'A meeting can hold at most 1,000 +1s at a time.');
  });
});

describe('a point of order whose reason is still being written', () => {
  const dots = () => within(rows()[0]).getByRole('status', { name: 'Writing the reason' });

  it.each(EVERY_TAB)('says on the %s tab while its raiser is disconnected', (tab) => {
    // The line can have the heading in it, which is what a reason is until it's written.
    const unwritten = { ...UNWRITTEN, reason: 'Not yet written' };
    const { show } = open([unwritten], { tab });
    expect(dots()).toBeInTheDocument();
    expect(rows()[0]).not.toHaveTextContent('Disconnected');
    expect(rows()[0]).not.toHaveTextContent('Not yet written');

    show({ points: [{ ...unwritten, disconnected: true }] });
    expect(rows()[0]).toHaveTextContent('Disconnected');
    // A connection can come and go too often to announce.
    expect(dots()).not.toHaveTextContent('Disconnected');
    show({ points: [UNWRITTEN] });
    expect(rows()[0]).not.toHaveTextContent('Disconnected');
  });

  it('says so while the meeting is presented too', () => {
    open([{ ...UNWRITTEN, disconnected: true }], { presenting: true });
    expect(rows()[0]).toHaveTextContent('Disconnected');
  });
});

describe('raising a point of order', () => {
  const raiseButton = () => screen.getByRole('button', { name: 'Point of Order' });

  it.each(EVERY_TAB)('is in reach below the %s tab', (tab) => {
    const { onRaisePointOfOrder } = open([], { tab });
    fireEvent.click(raiseButton(), { detail: 1 });
    // The second click of a double click.
    fireEvent.click(raiseButton(), { detail: 2 });
    expect(onRaisePointOfOrder).toHaveBeenCalledOnce();
  });

  it('says why not while the viewer has one up already, or the meeting has as many as it can hold', () => {
    const { show } = open([NO_SOUND], { user: alice });
    expectUnavailable(raiseButton(), 'You already have a Point of Order up. Edit that one instead.');
    show({ user: bob });
    expectAvailable(raiseButton());
    show({ points: Array.from({ length: MAX_POINTS_OF_ORDER }, (_, i) => point(`p${i}`, chair, 'A problem')) });
    expectUnavailable(raiseButton(), 'A meeting can have at most 50 Points of Order at a time.');
  });

  describe.each(['queue', 'agenda'] as const)('writing the reason on the %s tab', (tab) => {
    it('opens by itself in the window that raised it, with the default selected to type over', () => {
      const { emit, show } = open([], { tab, user: alice });
      show({ points: [UNWRITTEN] });
      expect(field()).toHaveValue('Point of Order');
      expect(field()).toHaveFocus();
      expect([field().selectionStart, field().selectionEnd]).toEqual([0, 'Point of Order'.length]);
      expect(field()).toHaveAttribute('maxLength', String(MAX_QUEUE_TOPIC_LENGTH));
      expect(buttonsIn()).toEqual(['Save', 'Cancel']);

      type('No sound');
      fireEvent.submit(field().form!);
      expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:edit', { id: 'p1', reason: 'No sound' });
      expect(queryField()).not.toBeInTheDocument();
    });

    it('will do as it is', () => {
      const { emit } = open([UNWRITTEN], { tab, user: alice });
      fireEvent.submit(field().form!);
      expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:edit', { id: 'p1', reason: 'Point of Order' });
    });

    it('withdraws it if its raiser gives up before saving', () => {
      const { emit, show } = open([UNWRITTEN], { tab, user: alice });
      fireEvent.keyDown(field(), { key: 'Escape' });
      expect(queryField()).not.toBeInTheDocument();
      expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:abandon', { id: 'p1' });
      show({ points: [] });
      expect(screen.queryByRole('region', { name: /^Points? of Order/ })).not.toBeInTheDocument();
    });

    it('opens again on what was saved, and leaves that alone if its raiser gives up', () => {
      const { emit } = open([NO_SOUND], { tab, user: alice });
      fireEvent.click(button('Edit your Point of Order'));
      expect(field()).toHaveValue('No sound');
      expect(field()).toHaveFocus();
      type('No sound at all');
      fireEvent.click(button('Cancel'));
      expect(queryField()).not.toBeInTheDocument();
      expect(rows()[0]).toHaveTextContent('No sound');
      expect(emit).not.toHaveBeenCalled();
    });
  });

  it('doesn’t open by itself in its raiser’s other windows, where they can open it', () => {
    const { emit } = open([UNWRITTEN], { user: alice, addedHere: [] });
    expect(queryField()).not.toBeInTheDocument();
    expect(buttonsIn()).toEqual(['Edit', 'Withdraw']);
    fireEvent.click(button('Edit your Point of Order'));
    expect(field()).toHaveValue('Point of Order');
    // It works as it does in the window that raised it.
    fireEvent.click(button('Cancel'));
    expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:abandon', { id: 'p1' });
  });

  it('carries on as its raiser changes tab', () => {
    const { emit, show } = open([UNWRITTEN], { user: alice });
    type('No so');
    field().setSelectionRange(2, 2);
    for (const tab of ['agenda', 'log', 'queue'] as const) {
      show({ tab });
      expect(screen.getAllByRole('textbox', { name: 'Reason for your Point of Order' })).toHaveLength(1);
      expect(field()).toHaveValue('No so');
      expect(field()).toHaveFocus();
      expect(field().selectionStart).toBe(2);
    }
    // Moving isn't giving up.
    expect(emit).not.toHaveBeenCalled();
  });

  it('carries on once the meeting is no longer presented', () => {
    const { show } = open([UNWRITTEN], { tab: 'agenda', user: alice });
    type('No so');
    show({ presenting: true });
    expect(queryField()).not.toBeInTheDocument();
    show({ presenting: false });
    expect(field()).toHaveValue('No so');
  });

  it('closes if a chair deals with it first, and opens afresh on the next one', () => {
    const { show } = open([NO_SOUND], { user: alice });
    fireEvent.click(button('Edit your Point of Order'));
    type('No sound at all');
    show({ points: [] });
    expect(queryField()).not.toBeInTheDocument();

    // Such as one raised with a saved topic.
    const next = point('p9', alice, 'No notes');
    show({ points: [next] });
    expect(queryField()).not.toBeInTheDocument();
    show({ points: [{ ...UNWRITTEN, id: 'p10' }] });
    expect(field()).toHaveValue('Point of Order');
  });

  it('closes once it is written in another window, unless something has been typed here', () => {
    const { show } = open([UNWRITTEN], { user: alice });
    show({ points: [NO_SOUND] });
    expect(queryField()).not.toBeInTheDocument();

    show({ points: [{ ...UNWRITTEN, id: 'p9' }] });
    type('No sound at all');
    show({ points: [{ ...NO_SOUND, id: 'p9' }] });
    expect(field()).toHaveValue('No sound at all');
  });

  it('stays open through a lost connection, to be saved once it is back', () => {
    const { emit, show } = open([UNWRITTEN], { user: alice });
    type('No sound');
    show({ connected: false });
    expectUnavailable(button('Save'), 'You’re disconnected. You can save this once the connection is back.');
    expect(field()).toHaveValue('No sound');
    expect(emit).not.toHaveBeenCalled();

    show({ connected: true });
    fireEvent.click(button('Save'));
    expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:edit', { id: 'p1', reason: 'No sound' });
  });
});

describe('changes made by somebody else', () => {
  const addItem = () => screen.getByRole('button', { name: 'Add item' });
  const main = () => screen.getByRole('main');
  const locked = () => main().hasAttribute('data-interaction-locked');

  it('hold everything that moved, but not the footer, which didn’t', () => {
    const { show } = open([], { tab: 'agenda', user: chair });
    expect(locked()).toBe(false);
    show({ points: [NO_SOUND] });
    expect(locked()).toBe(true);
    fireEvent.click(addItem());
    expect(screen.queryByLabelText('Agenda item name')).not.toBeInTheDocument();
    expectUnavailable(button('Done with Alice’s Point of Order'), POINTS_OF_ORDER_CHANGED);
    expectAvailable(screen.getByRole('button', { name: 'Point of Order' }));

    act(() => vi.advanceTimersByTime(2000));
    expect(locked()).toBe(false);
    expectAvailable(button('Done with Alice’s Point of Order'));

    show({ points: [] });
    expect(locked()).toBe(true);
  });

  it('don’t hold the line’s way to the Queue tab, the thing to press when one arrives', () => {
    const { show } = open([], { tab: 'agenda' });
    show({ points: [NO_SOUND] });
    const onClick = vi.fn((e: Event) => e.preventDefault());
    within(region())
      .getByRole('link', { name: /^Queue/ })
      .addEventListener('click', onClick);
    fireEvent.click(within(rows()[0]).getByText('No sound'));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('are told apart from the viewer’s own', () => {
    const { show } = open([], { user: alice });
    show({ points: [UNWRITTEN] });
    expect(locked()).toBe(false);
    fireEvent.click(button('Cancel'));
    show({ points: [] });
    expect(locked()).toBe(false);

    show({ points: [NO_SOUND] });
    expect(locked()).toBe(false);
    fireEvent.click(button('Withdraw your Point of Order'));
    show({ points: [] });
    expect(locked()).toBe(false);

    // A chair did this one.
    show({ points: [NO_SOUND] });
    show({ points: [] });
    expect(locked()).toBe(true);
  });

  it('don’t count while a reason is only being written or +1’d', () => {
    const { show } = open([UNWRITTEN]);
    show({ points: [NO_SOUND] });
    show({ points: [{ ...NO_SOUND, supporters: [userKey(chair)] }] });
    expect(locked()).toBe(false);
  });

  it('count once they have written a reason that takes up more or less room', () => {
    // As tall as its text is long, as jsdom lays nothing out.
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.textContent.includes('Nobody at home can hear') ? 60 : 40;
    });
    const LONG = { ...NO_SOUND, reason: 'Nobody at home can hear what is being said in the room' };
    const pause = () => act(() => vi.advanceTimersByTime(2000));
    try {
      const { show } = open([UNWRITTEN]);
      show({ points: [LONG] });
      expect(locked()).toBe(true);
      expectUnavailable(button(/^\+1/), POINTS_OF_ORDER_CHANGED);
      pause();
      expect(locked()).toBe(false);

      show({ points: [NO_SOUND] });
      expect(locked()).toBe(true);
      pause();

      // Its raiser needs no protection from it.
      show({ user: alice });
      show({ points: [LONG] });
      expect(locked()).toBe(false);
    } finally {
      height.mockRestore();
    }
  });

  it('can’t put a second one under a double click on Done', () => {
    const { emit, show } = open([NO_SOUND, NO_VIDEO], { user: chair });
    fireEvent.click(button('Done with Alice’s Point of Order'));
    show({ points: [NO_VIDEO] });
    fireEvent.click(button('Done with Bob’s Point of Order'));
    expect(emit).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(DEBOUNCE_MS));
    fireEvent.click(button('Done with Bob’s Point of Order'));
    expect(emit).toHaveBeenCalledTimes(2);
  });
});

describe('what screen readers are told', () => {
  const announcement = () => document.querySelector('[data-point-of-order-status]')!;

  it('is who raised one, then its reason, until it goes', () => {
    const { show } = open([]);
    expect(announcement()).toHaveAttribute('role', 'status');
    expect(announcement()).toBeEmptyDOMElement();
    show({ points: [UNWRITTEN] });
    expect(announcement()).toHaveTextContent('Alice has raised a Point of Order');
    show({ points: [NO_SOUND] });
    expect(announcement()).toHaveTextContent('Point of Order from Alice: No sound');
    // Neither a +1 nor a change of tab is news.
    show({ points: [{ ...NO_SOUND, supporters: [userKey(chair)] }], tab: 'agenda' });
    expect(announcement()).toHaveTextContent('Point of Order from Alice: No sound');
    show({ points: [] });
    expect(announcement()).toBeEmptyDOMElement();
  });

  it('leaves out those there already, the viewer’s own, and one that is still up after a newer one goes', () => {
    const { show } = open([NO_SOUND]);
    expect(announcement()).toBeEmptyDOMElement();
    show({ points: [NO_SOUND, NO_VIDEO] });
    expect(announcement()).toBeEmptyDOMElement();
    const third = point('p3', chair, 'No notes');
    show({ points: [NO_SOUND, NO_VIDEO, third] });
    expect(announcement()).toHaveTextContent('Point of Order from Carol: No notes');
    show({ points: [NO_SOUND, NO_VIDEO] });
    expect(announcement()).toBeEmptyDOMElement();
  });
});

// The server then sends one only to the chairs and whoever raised it.
describe('what a chair can’t miss', () => {
  /** The browser tab's icon, as index.html links it. */
  let icon: HTMLLinkElement;
  beforeEach(() => {
    document.title = 'TCQ';
    icon = Object.assign(document.createElement('link'), { rel: 'icon', href: '/favicon.svg' });
    document.head.append(icon);
  });
  afterEach(() => {
    icon.remove();
    document.title = '';
  });
  const glow = () => document.querySelector('[data-point-of-order-glow]');

  it.each(EVERY_TAB)('is said by the browser tab, and the window glows, on the %s tab', (tab) => {
    const { show } = open([NO_SOUND], { tab, user: chair });
    expect(document.title).toBe('Point of Order · TCQ');
    expect(icon.getAttribute('href')).toBe('/favicon-point-of-order.svg');
    expect(glow()).toBeInTheDocument();

    show({ points: [NO_SOUND, NO_VIDEO] });
    expect(document.title).toBe('Points of Order · 2 · TCQ');
  });

  it('lasts while one is being written, and ends as the last goes', () => {
    const { show } = open([UNWRITTEN], { user: chair });
    expect(document.title).toBe('Point of Order · TCQ');
    expect(glow()).toBeInTheDocument();

    show({ points: [] });
    expect(document.title).toBe('TCQ');
    expect(icon.getAttribute('href')).toBe('/favicon.svg');
    expect(glow()).not.toBeInTheDocument();
  });

  it('is only for the chairs', () => {
    open([NO_SOUND], { user: bob });
    expect(document.title).toBe('TCQ');
    expect(icon.getAttribute('href')).toBe('/favicon.svg');
    expect(glow()).not.toBeInTheDocument();
  });

  it('isn’t there while the meeting is presented, as the room would see it', () => {
    const { show } = open([NO_SOUND], { user: chair, presenting: true });
    expect(document.title).toBe('TCQ');
    expect(glow()).not.toBeInTheDocument();

    show({ presenting: false });
    expect(document.title).toBe('Point of Order · TCQ');
  });
});

describe('once the meeting has concluded', () => {
  const overrides = { current: { topicSpeakers: [], startedAt: '2026-01-01T00:00:00.000Z' } };
  const NOTE = 'Only the chairs see this.';

  it.each(EVERY_TAB)('says who sees it, to its raiser and to the chairs, on the %s tab', (tab) => {
    const { show } = open([NO_SOUND], { tab, overrides, user: alice });
    expect(rows()[0]).toHaveTextContent(NOTE);
    expect(buttonsIn()).toEqual(['Edit', 'Withdraw']);
    show({ user: chair });
    expect(rows()[0]).toHaveTextContent(NOTE);

    // Everyone does once the meeting resumes.
    show({ overrides: {} });
    expect(rows()[0]).toHaveTextContent('No sound');
    expect(rows()[0]).not.toHaveTextContent(NOTE);
  });

  it.each(EVERY_TAB)('isn’t put on a screen that the meeting is presented on, with the %s tab open', (tab) => {
    const { show } = open([NO_SOUND], { tab, overrides, user: chair, presenting: true });
    expect(screen.queryByText('No sound')).not.toBeInTheDocument();
    show({ presenting: false });
    expect(rows()[0]).toHaveTextContent('No sound');
  });

  it('says in a phone’s sheet that the chairs can see it, rather than the meeting', () => {
    restorePhone = matchPhone(true);
    open([UNWRITTEN], { overrides, user: alice });
    expect(field()).toHaveAccessibleDescription('The chairs can see that you’ve raised one.');
  });
});

describe('while the meeting is presented', () => {
  it.each(['queue', 'agenda'] as const)('heads the %s tab with the card, with nothing to press', (tab) => {
    open([{ ...NO_SOUND, supporters: [userKey(bob)] }], { tab, presenting: true, user: chair });
    expect(rows()[0]).toHaveTextContent('No sound');
    expect(within(region()).getByRole('group', { name: '+1s' })).toBeInTheDocument();
    expect(buttonsIn()).toEqual([]);
  });

  it.each(['queue', 'log'] as const)('shows the +1s on one that the viewer was editing, on the %s tab', (tab) => {
    const { show } = open([{ ...NO_SOUND, supporters: [userKey(bob)] }], { user: alice });
    fireEvent.click(button('Edit your Point of Order'));
    expect(field()).toBeInTheDocument();
    show({ tab, presenting: true });
    expect(within(region()).getByRole('group', { name: '+1s' })).toBeInTheDocument();
  });

  it.each(['queue', 'log'] as const)('draws the viewer’s own +1 first, on the %s tab', (tab) => {
    open([{ ...NO_SOUND, supporters: [userKey(bob), userKey(chair)] }], { tab, presenting: true, user: chair });
    const [first, second] = within(within(region()).getByRole('group', { name: '+1s' })).getAllByRole('img');
    expect(first).toHaveAccessibleName(/^Carol/);
    expect(second).toHaveAccessibleName(/^Bob/);
  });

  it.each(['log', 'help'] as const)('has a line above the %s tab, with nothing to press', (tab) => {
    open([NO_SOUND], { tab, presenting: true, user: chair });
    expect(rows()[0]).toHaveTextContent('No sound');
    expect(buttonsIn()).toEqual([]);
    expect(within(region()).queryByRole('link')).not.toBeInTheDocument();
  });

  it('has room for 3, and says how many more there are', () => {
    const points = Array.from({ length: 5 }, (_, i) => point(`p${i}`, person(`p${i}`, `P${i}`), `Reason ${i}`));
    open(points, { presenting: true });
    expect(region()).toHaveAccessibleName('Points of Order · 5');
    expect(region()).toHaveTextContent('Reason 2');
    expect(region()).not.toHaveTextContent('Reason 3');
    expect(region()).toHaveTextContent('2 more Points of Order');
  });

  it('leaves the organisations out once it lists 2, which have 1 line each', () => {
    const raisers = ['dave', 'erin'].map((name) => ({
      ...person(name, name),
      organisation: `${name}’s firm`,
    }));
    const points = raisers.map((raiser, i) => point(`p${i}`, raiser, `Reason ${i}`));
    const overrides = { users: Object.fromEntries([chair, ...raisers].map((user) => [userKey(user), user])) };
    const { show } = open(points.slice(0, 1), { presenting: true, overrides });
    expect(region()).toHaveTextContent('dave’s firm');
    show({ points, presenting: true, overrides });
    expect(rows()).toHaveLength(2);
    expect(region()).toHaveTextContent('dave');
    expect(region()).not.toHaveTextContent('firm');
  });
});

describe('on phones', () => {
  beforeEach(() => {
    restorePhone = matchPhone(true);
  });
  const sheet = () => screen.getByRole('dialog');

  it.each(EVERY_TAB)('writes the reason in a sheet, over the %s tab', (tab) => {
    const { emit } = open([UNWRITTEN], { tab, user: alice });
    expect(sheet()).toHaveAccessibleName('Point of Order');
    expect(within(sheet()).getByRole('heading', { name: 'Point of Order' })).toBeInTheDocument();
    expect(field()).toHaveAccessibleDescription('The meeting can see that you’ve raised one.');
    expect(sheet()).toContainElement(field());
    type('No sound');
    act(() => vi.advanceTimersByTime(DEBOUNCE_MS));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Save' }));
    expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:edit', { id: 'p1', reason: 'No sound' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('withdraws it from the sheet, and says so of one that everyone can read', () => {
    const { emit, show } = open([UNWRITTEN], { user: alice });
    act(() => vi.advanceTimersByTime(DEBOUNCE_MS));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'Cancel' }));
    expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:abandon', { id: 'p1' });

    show({ points: [{ ...NO_SOUND, id: 'p9' }] });
    fireEvent.click(button('Edit your Point of Order'));
    expect(field()).toHaveValue('No sound');
    expect(field()).toHaveAccessibleDescription('Editing your Point of Order');
  });

  it('counts the +1s above the other tabs, in place of the faces', () => {
    const { emit } = open([{ ...NO_SOUND, supporters: [userKey(chair), userKey(alice)] }], { tab: 'agenda' });
    expect(within(region()).queryByRole('group', { name: '+1s' })).not.toBeInTheDocument();
    const plusOne = button('+1 Point of Order: No sound (2 so far)');
    expect(plusOne).toHaveTextContent('👍 2');
    fireEvent.click(plusOne);
    expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:support', { id: 'p1', supported: true });
  });
});

describe('once the card has scrolled away', () => {
  /** Each observer's callback, and the element it watches. */
  let watched: { target: Element; report: (outOfView: boolean) => void }[];
  beforeEach(() => {
    watched = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        callback: IntersectionObserverCallback;
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
        }
        target?: Element;
        observe(target: Element) {
          this.target = target;
          const report = (outOfView: boolean) =>
            this.callback(
              [
                {
                  isIntersecting: !outOfView,
                  boundingClientRect: { bottom: outOfView ? -100 : 300 } as DOMRectReadOnly,
                  rootBounds: { top: 0 } as DOMRectReadOnly,
                } as IntersectionObserverEntry,
              ],
              this as unknown as IntersectionObserver,
            );
          watched.push({ target, report });
        }
        disconnect() {
          watched = watched.filter(({ target }) => target !== this.target);
        }
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const card = () => document.querySelector('[data-points-of-order]');
  const scrollCard = (outOfView: boolean) =>
    act(() => {
      for (const { target, report } of [...watched]) if (target === card()) report(outOfView);
    });
  const overlay = () => document.querySelector<HTMLElement>('[data-points-of-order-overlay]');

  it('has its lines over the top of the queue, which repeat it, so assistive technology skips them', () => {
    open([NO_SOUND, NO_VIDEO], { user: chair });
    expect(overlay()).toBeNull();
    scrollCard(true);
    expect(overlay()).toHaveTextContent('No sound');
    expect(overlay()).toHaveTextContent('No video');
    expect(overlay()!.closest('[aria-hidden="true"]')).not.toBeNull();
    for (const control of overlay()!.querySelectorAll('button, a')) expect(control).toHaveAttribute('tabindex', '-1');
    expect(overlay()!.querySelector('a')).toBeNull();
    scrollCard(false);
    expect(overlay()).toBeNull();
  });

  it('is watched from when the first one arrives', () => {
    const { show } = open([], { user: chair });
    show({ points: [NO_SOUND] });
    scrollCard(true);
    expect(overlay()).toHaveTextContent('No sound');
  });

  it('acts on one from there, and goes back to the card to edit it', () => {
    const { emit } = open([NO_SOUND], { user: alice });
    const scroller = card()!.closest<HTMLElement>('[data-tab-scroller]')!;
    scroller.scrollTop = 500;
    scrollCard(true);
    const overlaid = (text: string) => within(overlay()!).getByText(text);
    fireEvent.click(overlaid('Edit'));
    expect(scroller.scrollTop).toBe(0);
    expect(card()).toContainElement(field());
    // With the field open, it can't be withdrawn from here too.
    expect(overlay()!.querySelector('button')).toBeNull();
    fireEvent.keyDown(field(), { key: 'Escape' });

    fireEvent.click(overlaid('Withdraw'));
    expect(emit).toHaveBeenCalledExactlyOnceWith('pointOfOrder:remove', { id: 'p1' });

    scroller.scrollTop = 500;
    fireEvent.click(overlaid('No sound'));
    expect(scroller.scrollTop).toBe(0);
  });

  it('leaves room below the lines for whatever is scrolled into view', () => {
    const { show } = open([], { user: chair });
    const scroller = () => document.querySelector<HTMLElement>('#panel-queue [data-tab-scroller]')!;
    expect(scroller().style.scrollPaddingTop).toBe('');
    show({ points: [NO_SOUND, NO_VIDEO] });
    expect(scroller().style.scrollPaddingTop).toBe('96px');
  });
});
