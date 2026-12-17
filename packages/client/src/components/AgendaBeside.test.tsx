import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { AgendaEntry, MeetingState, User } from '@tcq/shared';
import { MS_PER_MINUTE } from '@tcq/shared';
import { AgendaBeside } from './AgendaBeside.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';
import { currentAgenda } from '../lib/currentAgenda.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';
import { makeMeeting, pausedAfter } from '../test/makeMeeting.js';

const person = (handle: string, name: string): User => ({
  provider: 'github',
  accountId: handle,
  handle,
  name,
  organisation: '',
  avatarUrl: `https://github.com/${handle}.png?size=80`,
});
const alice = person('alice', 'Alice');
const bob = person('bob', 'Bob');

function item(id: string, minutes?: number, presenter = 'github:alice'): AgendaEntry {
  return {
    kind: 'item',
    id,
    name: `Item ${id}`,
    presenterIds: [presenter as `github:${string}`] as never,
    ...(minutes === undefined ? {} : { durationMs: minutes * MS_PER_MINUTE }),
  } as AgendaEntry;
}

const AGENDA: AgendaEntry[] = [
  { kind: 'session', id: 'day-1', name: 'Day 1', capacity: 60 },
  item('a', 60),
  { kind: 'session', id: 'day-2', name: 'Day 2', capacity: 60 },
  item('b', 20),
  item('c', 30),
  item('d', 45, 'github:bob'),
  { kind: 'session', id: 'day-3', name: 'Day 3', capacity: 120 },
  item('e'),
];

/** A meeting partway through Day 2, with item c current. */
function runningMeeting(overrides: Partial<MeetingState> = {}): MeetingState {
  return makeMeeting({
    users: { 'github:alice': alice, 'github:bob': bob },
    agenda: AGENDA,
    current: {
      topicSpeakers: [],
      startedAt: '2026-01-01T09:00:00.000Z',
      agendaItemId: 'c',
      agendaItemStartTime: new Date().toISOString(),
    },
    ...overrides,
  });
}

function panelOf(meeting: MeetingState, onToggle: () => void = () => {}) {
  return (
    <TestMeetingProvider meeting={meeting} user={bob}>
      <PreferencesProvider>
        <AgendaBeside entries={currentAgenda(meeting)!} onToggle={onToggle} />
      </PreferencesProvider>
    </TestMeetingProvider>
  );
}

const list = () => screen.getByRole('list', { name: 'Agenda items' });
const rows = () => within(list()).getAllByRole('listitem');
const row = (text: string) => within(list()).getByText(text).closest('li')!;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AgendaBeside', () => {
  it('lists the agenda from the current session on, numbered as on the Agenda tab', () => {
    render(panelOf(runningMeeting()));
    expect(rows().map((li) => li.textContent)).toEqual([
      expect.stringContaining('Day 2'),
      expect.stringMatching(/^2Item b/),
      expect.stringContaining('Item c'),
      expect.stringMatching(/^4Item d/),
      expect.stringContaining('Day 3'),
      expect.stringMatching(/^5Item e/),
    ]);
  });

  it('gives each row a time, and only the current item its presenters and progress', () => {
    render(panelOf(runningMeeting()));
    expect(within(row('Item b')).getByLabelText('Duration: 20m')).toBeInTheDocument();
    expect(within(row('Item b')).queryByText('Alice')).not.toBeInTheDocument();

    const current = within(row('Item c')).getByRole('region', { name: 'Agenda item' });
    expect(current).toHaveTextContent('Now');
    expect(current).toHaveTextContent('Alice');
    expect(current).toHaveTextContent('of 30m');
    expect(within(current).queryByLabelText(/^Estimate/)).not.toBeInTheDocument();
    expect(row('Item c')).toHaveAttribute('aria-current', 'true');
  });

  it('says how much of each session’s capacity is free, or how far over it is', () => {
    render(panelOf(runningMeeting()));
    // 20m, 30m, and 45m in an hour.
    expect(row('Day 2')).toHaveTextContent('35m over 1h');
    // Its bar covers all 95 minutes, and marks where the hour ends.
    expect(parseFloat(within(row('Day 2')).getByTitle('Capacity · 1h').style.left)).toBeCloseTo((60 / 95) * 100);
    expect(row('Day 3')).toHaveTextContent('2h free of 2h');
    expect(within(row('Item d')).getByLabelText('Estimate: 45m, over the session’s capacity')).toBeInTheDocument();
  });

  it('counts the time the current item has run over its estimate in its session', () => {
    const meeting = runningMeeting();
    const current = {
      ...meeting.current,
      agendaItemStartTime: new Date(Date.now() - 42 * MS_PER_MINUTE).toISOString(),
    };
    render(panelOf({ ...meeting, current }));
    // Item c's 42m, in place of its estimate of 30m.
    expect(row('Day 2')).toHaveTextContent('47m over 1h');
    // The hour ends during the overrun, which takes a piece on either side.
    expect(screen.getAllByTitle('Item c · 12m over')).toHaveLength(2);
  });

  it('lists the agenda from the session a paused meeting will resume with, saying that it is yet to', () => {
    render(panelOf(runningMeeting({ current: pausedAfter('a') })));
    expect(screen.getByText(/waiting for the meeting to resume/i)).toBeInTheDocument();
    expect(rows()[0]).toHaveTextContent('Day 2');
    expect(screen.queryByText('Now')).not.toBeInTheDocument();
    expect(within(row('Item b')).getByLabelText('Estimate: 20m')).toBeInTheDocument();
  });

  it('shows what has finished in that session, if a chair has added to the one that ended', () => {
    const agenda = [...AGENDA.slice(0, 6), item('late', 10), ...AGENDA.slice(6)];
    render(panelOf(runningMeeting({ agenda, current: pausedAfter('d') })));
    expect(rows()[0]).toHaveTextContent('Day 2');
    expect(within(row('Item d')).getByLabelText(/^Duration: 45m/)).toBeInTheDocument();
    expect(within(row('Item late')).getByLabelText(/^Estimate: 10m/)).toBeInTheDocument();
  });

  it('lists the whole agenda before the meeting starts, saying that it is yet to', () => {
    render(panelOf(runningMeeting({ current: { topicSpeakers: [] } })));
    expect(screen.getByText(/waiting for the meeting to start/i)).toBeInTheDocument();
    expect(rows()).toHaveLength(AGENDA.length);
    expect(screen.queryByText('Now')).not.toBeInTheDocument();
  });

  it('is closed by its button, the only control in its header', () => {
    const onToggle = vi.fn();
    render(panelOf(runningMeeting(), onToggle));
    const panel = screen.getByRole('complementary', { name: 'Agenda' });
    const hide = within(panel).getByRole('button', { name: 'Hide the agenda' });
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(hide);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(within(panel).getAllByRole('button')).toEqual([hide]);
    expect(within(panel).queryByRole('link')).toBeNull();
  });

  describe('scrolling', () => {
    // jsdom lays nothing out, so the list's height and the current item's
    // place in it are given, and the scrolling itself is checked end to end.
    function layOut({ listHeight, currentTop }: { listHeight: number; currentTop: number }) {
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(listHeight);
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100);
      vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
        return this.getAttribute('aria-current') === 'true' ? currentTop : 0;
      });
    }
    const scroller = () => screen.getByRole('group', { name: 'Agenda items' });

    it('opens at its top while the current item is in view from there', () => {
      layOut({ listHeight: 600, currentTop: 200 });
      render(panelOf(runningMeeting()));
      expect(scroller().scrollTop).toBe(0);
    });

    it('opens scrolled to the current item when that is further down', () => {
      layOut({ listHeight: 600, currentTop: 900 });
      render(panelOf(runningMeeting()));
      expect(scroller().scrollTop).toBeGreaterThan(800);
      expect(scroller().scrollTop).toBeLessThanOrEqual(900);
    });

    it('returns to the top when the agenda moves on, and not when the agenda is edited', () => {
      layOut({ listHeight: 600, currentTop: 200 });
      const meeting = runningMeeting();
      const { rerender } = render(panelOf(meeting));

      scroller().scrollTop = 150;
      rerender(panelOf({ ...meeting, agenda: [...AGENDA, item('f')] }));
      expect(scroller().scrollTop).toBe(150);

      rerender(panelOf({ ...meeting, current: { ...meeting.current, agendaItemId: 'd' } }));
      expect(scroller().scrollTop).toBe(0);
    });

    it('keeps the current item in view as it is moved, unless it had been scrolled out of view', () => {
      layOut({ listHeight: 600, currentTop: 200 });
      const meeting = runningMeeting();
      const { rerender } = render(panelOf(meeting));
      /** Have a chair move the current item, to that far down the list. */
      const move = (currentTop: number) => {
        layOut({ listHeight: 600, currentTop });
        rerender(panelOf({ ...meeting, agenda: [...AGENDA] }));
      };

      move(900);
      expect(scroller().scrollTop).toBeGreaterThan(800);
      expect(scroller().scrollTop).toBeLessThanOrEqual(900);
      move(300);
      expect(scroller().scrollTop).toBe(0);

      scroller().scrollTop = 400;
      fireEvent.scroll(scroller());
      move(1500);
      expect(scroller().scrollTop).toBe(400);
    });

    it('scrolls only as far as keeps the current item in view as what is above it grows', () => {
      layOut({ listHeight: 600, currentTop: 460 });
      const meeting = runningMeeting();
      const { rerender } = render(panelOf(meeting));
      expect(scroller().scrollTop).toBe(0);

      // The item now ends at 575, and the list fades over its last 36.
      layOut({ listHeight: 600, currentTop: 475 });
      rerender(panelOf({ ...meeting, agenda: [...AGENDA, item('f')] }));
      expect(scroller().scrollTop).toBe(11);
    });

    it('stays where it is as the next speaker is called, whatever has become of the list', () => {
      layOut({ listHeight: 600, currentTop: 400 });
      const meeting = runningMeeting();
      const { rerender } = render(panelOf(meeting));

      layOut({ listHeight: 500, currentTop: 400 });
      rerender(panelOf({ ...meeting, current: { ...meeting.current } }));
      expect(scroller().scrollTop).toBe(0);
    });

    it('scrolls only as far as keeps the current item in view as the list gets shorter', () => {
      let resized = () => {};
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: () => void) {
            resized = callback;
          }
          observe() {}
          disconnect() {}
        },
      );
      layOut({ listHeight: 600, currentTop: 400 });
      render(panelOf(runningMeeting()));
      const resizeTo = (listHeight: number) => {
        layOut({ listHeight, currentTop: 400 });
        resized();
      };

      resizeTo(540);
      expect(scroller().scrollTop).toBe(0);
      // The item ends at 500, and the list fades over its last 36.
      resizeTo(500);
      expect(scroller().scrollTop).toBe(36);
      // Too short for the item, whose top then stays in view, below Back to top.
      resizeTo(80);
      expect(scroller().scrollTop).toBe(356);

      // Nor does it go back to an item that the viewer has scrolled away from.
      resizeTo(600);
      scroller().scrollTop = 450;
      fireEvent.scroll(scroller());
      resizeTo(300);
      expect(scroller().scrollTop).toBe(450);
    });

    it('offers a way back to the top once scrolled, which hands focus to the list', () => {
      render(panelOf(runningMeeting()));
      expect(screen.queryByRole('button', { name: 'Back to top' })).not.toBeInTheDocument();

      scroller().scrollTop = 120;
      fireEvent.scroll(scroller());
      const scrollTo = vi.fn();
      scroller().scrollTo = scrollTo;
      fireEvent.click(screen.getByRole('button', { name: 'Back to top' }));
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
      expect(scroller()).toHaveFocus();

      scroller().scrollTop = 0;
      fireEvent.scroll(scroller());
      expect(screen.queryByRole('button', { name: 'Back to top' })).not.toBeInTheDocument();
    });
  });
});
