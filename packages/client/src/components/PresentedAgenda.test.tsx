import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import type { AgendaEntry, MeetingState, User } from '@tcq/shared';
import { MS_PER_MINUTE } from '@tcq/shared';
import { PresentedAgenda } from './PresentedAgenda.js';
import { countReads } from '../test/countReads.js';
import { makeMeeting, pausedAfter, type MakeMeetingOverrides } from '../test/makeMeeting.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';

vi.mock('../contexts/AuthContext.js', () => ({
  useAuth: () => ({ user: null, isAdmin: false, loading: false, mockAuth: true }),
}));

const person = (handle: string, name: string): User => ({
  provider: 'github',
  accountId: handle,
  handle,
  name,
  organisation: 'ACME',
  avatarUrl: '',
});
const USERS = { 'github:alice': person('alice', 'Alice'), 'github:bob': person('bob', 'Bob') };

const NOW = Date.parse('2026-05-01T09:00:00.000Z');
const minutes = (n: number) => n * MS_PER_MINUTE;

/** 2 sessions. The first has room for its first 3 items, but not its 4th. */
const AGENDA: MeetingState['agenda'] = [
  { kind: 'session', id: 'morning', name: 'Morning', capacity: 60 },
  { kind: 'item', id: 'opening', name: 'Opening', presenterIds: ['github:alice'], durationMs: minutes(10) },
  {
    kind: 'item',
    id: 'join',
    name: 'Iterator `join`',
    presenterIds: ['github:alice', 'github:bob'],
    durationMs: minutes(30),
  },
  { kind: 'item', id: 'amount', name: 'Amount', presenterIds: ['github:bob'], durationMs: minutes(15) },
  { kind: 'item', id: 'decimal', name: 'Decimal', presenterIds: [], durationMs: minutes(20) },
  { kind: 'session', id: 'afternoon', name: 'Afternoon', capacity: 120 },
  { kind: 'item', id: 'structs', name: 'Structs', presenterIds: ['github:bob'], durationMs: minutes(45) },
  { kind: 'item', id: 'summary', name: 'Summary', presenterIds: [] },
];

const on = (agendaItemId: string): MeetingState['current'] => ({
  topicSpeakers: [],
  startedAt: new Date(NOW - minutes(60)).toISOString(),
  agendaItemId,
  agendaItemStartTime: new Date(NOW - minutes(8)).toISOString(),
});
const CONCLUDED: MeetingState['current'] = { topicSpeakers: [], startedAt: new Date(NOW).toISOString() };

const scene = (overrides: MakeMeetingOverrides = {}) => (
  <TestMeetingProvider
    meeting={makeMeeting({
      users: USERS,
      chairIds: ['github:alice'],
      agenda: AGENDA,
      current: on('join'),
      ...overrides,
    })}
    user={USERS['github:alice']}
  >
    <PresentedAgenda />
  </TestMeetingProvider>
);

const rows = () => within(screen.getByRole('list', { name: 'Agenda items' })).getAllByRole('listitem');
const rowOf = (name: string) => rows().find((row) => row.textContent.includes(name))!;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  vi.setSystemTime(NOW);
});
afterEach(() => void vi.useRealTimers());

describe('PresentedAgenda', () => {
  it('lists the whole agenda in order, with its items numbered as on the Agenda tab', () => {
    render(scene());
    expect(rows().map((row) => row.textContent.match(/Morning|Afternoon|\d+(?=[A-Z])/)?.[0])).toEqual([
      'Morning',
      '1',
      '2',
      '3',
      '4',
      'Afternoon',
      '5',
      '6',
    ]);
  });

  it('gives the current item its presenters, and its time against its estimate', () => {
    render(scene());
    const current = rowOf('Iterator join');
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(current).toHaveTextContent('Alice, Bob');
    expect(current).toHaveTextContent('8:00 of 30m');
    expect(current).toHaveTextContent('22m remaining');
    expect(rows().filter((row) => row.hasAttribute('aria-current'))).toHaveLength(1);
  });

  it('gives a current item without an estimate only the time it has run', () => {
    render(scene({ current: on('summary') }));
    expect(rowOf('Summary')).toHaveTextContent(/^6Summary8:00 elapsed$/);
  });

  it('keeps a finished item to its name and the time it took', () => {
    const agenda = AGENDA.map((entry) => (entry.id === 'opening' ? { ...entry, conclusion: 'All welcome.' } : entry));
    render(scene({ agenda }));
    expect(rowOf('Opening')).toHaveTextContent(/^1Opening10m$/);
    expect(within(rowOf('Opening')).getByLabelText('Duration: 10m')).toBeInTheDocument();
  });

  it('gives a later item its presenters and its estimate, if it has them', () => {
    render(scene());
    expect(rowOf('Structs')).toHaveTextContent(/^5StructsBob45m$/);
    expect(rowOf('Summary')).toHaveTextContent(/^6Summary$/);
  });

  it('marks what is past a session’s capacity, unless the session is over', () => {
    const { rerender } = render(scene());
    expect(rowOf('Morning')).toHaveTextContent('15m over 1h');
    expect(within(rowOf('Decimal')).getByLabelText('Estimate: 20m, over the session’s capacity')).toBeInTheDocument();
    expect(within(rowOf('Amount')).getByLabelText('Estimate: 15m')).toBeInTheDocument();

    rerender(scene({ current: on('structs') }));
    expect(rowOf('Morning')).toHaveTextContent('1h 15m used');
    expect(within(rowOf('Decimal')).getByLabelText('Duration: 20m')).toBeInTheDocument();
  });

  it('counts what the current item has run over its estimate in its session’s time, as the Agenda tab does', () => {
    const agendaItemStartTime = new Date(NOW - minutes(45)).toISOString();
    render(scene({ current: { ...on('join'), agendaItemStartTime } }));
    expect(rowOf('Morning')).toHaveTextContent('30m over 1h');
    // It leaves no room for an item that its estimate did.
    expect(within(rowOf('Amount')).getByLabelText('Estimate: 15m, over the session’s capacity')).toBeInTheDocument();
    // The item itself is still measured against its estimate.
    expect(rowOf('Iterator join')).toHaveTextContent('45:00 of 30m');
    expect(rowOf('Iterator join')).toHaveTextContent('15m over');
  });

  it('draws no other row again as the meeting goes on around them', () => {
    const item = countReads(AGENDA[6], 'name');
    // Not the next session, which the bottom line names too.
    const session = countReads<AgendaEntry>({ kind: 'session', id: 'evening', name: 'Evening', capacity: 60 }, 'name');
    const agenda = [...AGENDA.slice(0, 6), item.counted, ...AGENDA.slice(7), session.counted];
    const { rerender } = render(scene({ agenda }));
    const before = [session.reads(), item.reads()];

    rerender(scene({ agenda, title: 'A new title' }));
    rerender(scene({ agenda, current: on('amount') }));
    act(() => vi.advanceTimersByTime(minutes(30)));
    expect([session.reads(), item.reads()]).toEqual(before);
  });

  it('shows the chairs, the prologue, and the epilogue, with nothing to act on', () => {
    render(scene({ prologue: 'Wi-Fi: **guest**', epilogue: 'Thanks for coming' }));
    expect(screen.getByRole('group', { name: 'Chairs' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Agenda prologue' })).toHaveTextContent('Wi-Fi: guest');
    expect(screen.getByRole('region', { name: 'Agenda epilogue' })).toHaveTextContent('Thanks for coming');
    // Manage, by the chairs, is hidden by CSS instead (see `.presentation-hidden`).
    expect(screen.getAllByRole('button')).toEqual([screen.getByRole('button', { name: 'Manage chairs' })]);
  });

  describe('along the bottom', () => {
    it('names the next session, with how many items it has, for as long as there is one', () => {
      const { rerender } = render(scene());
      expect(screen.getByText(/^Next:/)).toHaveTextContent('Next: Afternoon, 2 items');

      rerender(scene({ agenda: AGENDA.slice(0, -1) }));
      expect(screen.getByText(/^Next:/)).toHaveTextContent('Next: Afternoon, 1 item');

      rerender(scene({ current: on('structs') }));
      expect(screen.queryByText(/^Next:/)).not.toBeInTheDocument();
    });

    it('says where the meeting stands while no item is current', () => {
      const { rerender } = render(scene({ current: { topicSpeakers: [] } }));
      expect(screen.getByText('This meeting hasn’t started')).toBeInTheDocument();
      expect(rows().some((row) => row.hasAttribute('aria-current'))).toBe(false);

      rerender(scene({ current: pausedAfter('decimal') }));
      expect(screen.getByText('This meeting is paused')).toBeInTheDocument();
      expect(rows().some((row) => row.hasAttribute('aria-current'))).toBe(false);
      expect(rowOf('Morning')).toHaveTextContent('1h 15m used');
      expect(within(rowOf('Decimal')).getByLabelText('Duration: 20m')).toBeInTheDocument();
      expect(within(rowOf('Structs')).getByLabelText('Estimate: 45m')).toBeInTheDocument();

      rerender(scene({ current: CONCLUDED }));
      expect(screen.getByText('This meeting has concluded')).toBeInTheDocument();
      expect(within(rowOf('Structs')).getByLabelText('Duration: 45m')).toBeInTheDocument();
    });

    it('has the connection status, as the nav that otherwise does is hidden', () => {
      render(scene());
      expect(screen.getByRole('status')).toHaveTextContent('Live');
    });
  });

  it('says when the agenda is empty', () => {
    render(scene({ agenda: [], current: { topicSpeakers: [] } }));
    expect(screen.getByText('No agenda items yet.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Agenda items' })).not.toBeInTheDocument();
  });

  describe('following the meeting', () => {
    // Every row, session headers included, is 100px tall, in a list that shows 350px at a time.
    const ROW = 100;
    const scroller = () => screen.getByRole('group', { name: 'Agenda' });

    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(3.5 * ROW);
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(AGENDA.length * ROW);
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(ROW);
      vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
        return this.parentElement ? [...this.parentElement.children].indexOf(this) * ROW : 0;
      });
    });
    afterEach(() => void vi.restoreAllMocks());

    /** Scroll the list as someone in the room would. */
    function scrollByHand(top: number) {
      scroller().scrollTop = top;
      scroller().dispatchEvent(new Event('scroll', { bubbles: true }));
    }

    it('keeps the previous, current, and next items in view as the agenda moves on', () => {
      const { rerender } = render(scene({ current: on('opening') }));
      expect(scroller().scrollTop).toBe(0);
      // From the header, the next item wouldn't fit, so from the item before.
      rerender(scene({ current: on('amount') }));
      expect(scroller().scrollTop).toBe(2 * ROW);
      // The next item is past the next session's header, so not even the item before fits.
      rerender(scene({ current: on('decimal') }));
      expect(scroller().scrollTop).toBe(4 * ROW);
    });

    it('returns from where somebody scrolled to only once the agenda moves on', () => {
      const { rerender } = render(scene({ current: on('amount') }));
      scrollByHand(0);
      rerender(scene({ current: on('amount'), agenda: AGENDA.slice(0, -1) }));
      expect(scroller().scrollTop).toBe(0);

      rerender(scene({ current: on('decimal') }));
      expect(scroller().scrollTop).toBe(4 * ROW);
    });

    it('follows the current item when an edit to the agenda moves it', () => {
      const { rerender } = render(scene({ current: on('amount') }));
      const extra: MeetingState['agenda'][number] = { kind: 'item', id: 'extra', name: 'Extra', presenterIds: [] };
      rerender(scene({ current: on('amount'), agenda: [AGENDA[0], extra, ...AGENDA.slice(1)] }));
      expect(scroller().scrollTop).toBe(3 * ROW);
    });

    it('follows the item that a paused meeting will resume with', () => {
      const { rerender } = render(scene({ current: on('decimal') }));
      rerender(scene({ current: pausedAfter('decimal') }));
      // The coming session shows from its header, with its first 2 items.
      expect(scroller().scrollTop).toBe(5 * ROW);
    });

    it('opens at the top before the meeting starts, and stays with the last item once it concludes', () => {
      const { rerender } = render(scene({ current: { topicSpeakers: [] } }));
      expect(scroller().scrollTop).toBe(0);
      rerender(scene({ current: CONCLUDED }));
      // The last session shows from its header.
      expect(scroller().scrollTop).toBe(5 * ROW);
      expect(rows().some((row) => row.hasAttribute('aria-current'))).toBe(false);
    });
  });
});
