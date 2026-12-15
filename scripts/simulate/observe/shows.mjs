// What each part of a page should say, worked out from the meeting as the page
// has been sent it, and from what the PRD says of each part. Like `room.mjs`, it
// uses nothing of TCQ's, so that a mistake there isn't made here too.
//
// The parts have the names that `page.mjs` gives them. A part that shouldn't be
// there is `undefined`.

import { MOMENT } from '../people/content.mjs';
import { itemsOf } from './menus.mjs';
import {
  ADDABLE,
  DEFAULT_TOPICS,
  ENTRY_TYPES,
  LIMITS,
  Matching,
  PLURALS,
  POINT_OF_ORDER,
  concluded,
  continuationPlaces,
  endsSession,
  isChair,
  itemsToCome,
  looksUnfinished,
  mayCorrect,
  mayMove,
  nameOf,
  nextItem,
  passed,
  paused,
  running,
  runsOf,
  sessionOf,
  suggestedEstimate,
  suggestedPlace,
  timeTaken,
  withContinuation,
  withNext,
} from '../room.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** How long a meeting is kept: "Meetings are automatically deleted 90 days after anyone last interacted with them." */
const KEPT_FOR_MS = 90 * DAY;

/** How many options each can choose in a poll: "'choose any that apply' in multi-select mode, and 'choose 1' in single-select mode". */
const choicesIn = ({ multiSelect }) => (multiSelect ? 'choose any that apply' : 'choose 1');

/**
 * The most points of order that are listed anywhere but on the Queue tab:
 * "There are at most 3 lines". While presenting, the card has no more there either.
 */
const MAX_POINTS = 3;

/** What heads `count` points of order, wherever they're shown. */
const pointsHeading = (count) => (count === 1 ? 'Point of Order' : `Points of Order · ${count}`);

/** How narrow a window has to be for there to be no room for organisations beside what people say. */
const NARROW = 640;

/** How wide a window has to be for the list of the agenda's sessions, and how many there have to be. */
const LISTS_SESSIONS = { width: 1024, sessions: 2 };

/** How long a page may take to notice what time it is, where that isn't a timer, or that it's another day. */
const TELLS_TIME_WITHIN_MS = 17_000;

/** How many people's avatars an entry's +1s show before the rest are only counted. */
const MAX_SUPPORTERS = 4;

/** The same for the chairs. */
const MAX_CHAIRS = 8;

// --- Text ---

/**
 * Whitespace isn't compared, as a page also sets words apart by where it puts
 * them. Nor are the characters that keep right-to-left text apart from what is
 * around it, which can't be seen. `readLayout` checks what they do.
 */
export const squash = (text) => text?.replace(/[\s\u2068\u2069]+/g, '');

/** Something that may read in any of several ways, as a timer may that is about to tick. */
export const anyOf = (...ways) => ({ ways: [...new Set(ways)] });

/** The same as a whole line. */
const anyLine = (...ways) => line(anyOf(...ways));

/** What everybody who sees a point of order is told of it once the meeting has concluded. */
const ONLY_CHAIRS = 'Only the chairs see this.';

/** A time that isn't checked, such as how long ago something was asked for. */
const WHENEVER = { ways: ['(a time)'], pattern: '.*?' };

/** A line made of `parts`: each is text, something that `anyOf` gives, another line, or nothing. */
export function line(...parts) {
  const present = parts.flat(Infinity).filter((part) => part !== undefined && part !== false && part !== '');
  const said = present.map((part) => part.ways?.join(' / ') ?? part).join(' ');
  const pattern = present.map(
    (part) => part.pattern ?? `(?:${(part.ways ?? [part]).map((way) => RegExp.escape(squash(way))).join('|')})`,
  );
  const whole = new RegExp(`^${pattern.join('')}$`, 'u');
  const matching = new Matching(said, (actual) => typeof actual === 'string' && whole.test(squash(actual)));
  return Object.assign(matching, { ways: [said], pattern: pattern.join('') });
}

/** A link, with its text, in which brackets are escaped, and its address, which has no parentheses. */
export const LINK = /\[((?:\\.|[^\]\\])*)\]\(https:[^()]*\)/g;

/** Emphasis with 1 asterisk on each side, as in `*this*`, but not as in `5 * 60 * 1000` or `function* f`. */
const EMPHASIS = /(?<![\w*\\])\*(?=[^\s*])([^*]*[^\s*])\*(?![\w*])/g;

/** The bare address of an issue or a pull request on GitHub, which is shown as `organisation/repository#1` for short. */
const ON_GITHUB = /https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/(?:issues|pull)\/(\d+)(?![\w/])/g;

/**
 * How markdown reads once it's formatted. This knows only the few forms that
 * `content.mjs` and `sampleContent.mjs` have, with the escapes that saving adds
 * to them. Its reader is in `zone`.
 */
export const formatted = (markdown, zone) =>
  markdown
    ?.replace(/^(#+|-) /gm, '')
    .replace(LINK, '$1')
    .replace(/<(https:[^\s>]*)>/g, '$1')
    .replace(ON_GITHUB, '$1/$2#$3')
    .replace(/\*\*|`/g, '')
    .replace(EMPHASIS, '$1')
    .replace(MOMENT.typed, MOMENT.shown[zone])
    .replace(/\\([!-/:-@[-`{-~])/g, '$1');

/** Formatters that read the clocks of each zone, by its name, as there are only a few. */
const clocks = new Map();

/** What the clocks in `zone` read at `at`, as though that were UTC, to the second. */
const reading = (at, zone) => {
  if (!clocks.has(zone)) {
    const options = {
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    };
    clocks.set(zone, new Intl.DateTimeFormat('en-US', { ...options, hourCycle: 'h23', timeZone: zone }));
  }
  const part = Object.fromEntries(
    clocks
      .get(zone)
      .formatToParts(at)
      .map(({ type, value }) => [type, Number(value)]),
  );
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second);
};

/**
 * What follows a time, in milliseconds or as the log gives it, in `zone` to say which time round it is: the PRD says
 * that, when the clocks go back, "A time in that hour is followed by" (first)
 * or (second), "wherever TCQ shows it". It's empty for any other time.
 *
 * Each instant that reads the same as `at` is that reading less the offset
 * that the clocks have then, so it's tried with each offset that they have
 * within a day of `at`, as no zone changes its clocks twice in 2 days.
 */
export const repeatMark = (time, zone) => {
  const at = new Date(time).getTime();
  const shown = reading(at, zone);
  const second = 1000;
  const offsets = new Set([-DAY, 0, DAY].map((by) => reading(at + by, zone) - Math.floor((at + by) / second) * second));
  const same = [...offsets]
    .map((offset) => shown - offset)
    .filter((instant) => reading(instant, zone) === shown)
    .sort((a, b) => a - b);
  if (same.length < 2) return '';
  return Math.floor(at / second) * second === same[0] ? ' (first)' : ' (second)';
};

/** What an entry of the queue is called in the names of its controls: what it says, or, until that has been written, its type. */
export const titleOf = ({ type, topic, pending }, zone) =>
  pending ? `${ENTRY_TYPES[type]} (still being written)` : formatted(topic, zone);

/** The most of a name that a list to choose from has, with what stands for the rest. */
const MAX_LISTED = 80;

/** A name, or a topic, as a list to choose from has it: a long one is cut short. */
export const listed = (text) => (text.length > MAX_LISTED ? `${text.slice(0, MAX_LISTED - 1)}…` : text);

const two = (number) => String(number).padStart(2, '0');

/** A timer's reading, as M:SS, or H:MM:SS from an hour. */
function clock(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60];
  return hours > 0 ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}

/** A length in whole minutes, such as `1h 30m`. */
function inMinutes(minutes) {
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return [hours > 0 && `${hours}h`, (rest > 0 || hours === 0) && `${rest}m`].filter(Boolean).join(' ');
}
const rounded = (ms) => Math.round(ms / MINUTE);

/** How long something took, in whole seconds below a minute, and in whole minutes from there. */
function lasting(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : inMinutes(Math.floor(seconds / 60));
}

// --- Parts ---

/**
 * What the button says that moves a meeting on from the current item: "**Next
 * Agenda item**", but for the last one of a session before another, or of the
 * meeting.
 */
export function stepOf(state) {
  if (endsSession(state)) return 'Conclude session';
  return nextItem(state) ? 'Next agenda item' : 'Conclude meeting';
}

/** How many of `entries` of a document are items, and how many are sessions, each `described` as they are. */
function countOf(entries, described = '') {
  const sessions = entries.filter(({ type }) => type === 'session').length;
  return Object.entries({ item: entries.length - sessions, session: sessions })
    .filter(([, count]) => count > 0)
    .map(([what, count]) => `${count} ${described}${what}${count === 1 ? '' : 's'}`)
    .join(' and ');
}

/** What is said in place of what somebody has yet to write, and whether they are there to write it. */
const writing = (what, { disconnected }) => [what, disconnected && 'Disconnected'];

/** A part of the log with nothing open in it, and nothing to press. */
const PLAIN = { controls: [], isExpanded: false, isQueueOpen: false, isEdited: false };

/** What heads the part of the log about items that come before any session. */
const BEFORE_SESSIONS = { name: 'Before the first session' };

/**
 * What a page should show: `log` is the meeting's, `lastActivity` when it last
 * changed, by the server's own record, `now` the time, `viewer` whose page it
 * is, `zone` where they are, and `connections` how many the meeting has.
 * The rest is up to the page: the `tab` on show, whether the agenda is open
 * `beside` the queue, whether the chairs' buttons may be `isPausing`, as they
 * do for a moment after the head of the queue changes, whether those on points
 * of order may be, as `arePointsPausing`, what the viewer `isWriting` there, the
 * `closedPoll` that it last had, whether a poll has only just opened, as
 * `isPollNew`, the `reading` that the viewer is choosing from, if they are
 * importing an agenda, what is `expanded` in each part of the log, by their places, and
 * the time that the sessions' totals are `asOf`, which follow the clock every 15
 * seconds.
 */
export class Shows {
  constructor(options) {
    Object.assign(this, options);
    const { state, viewer } = options;
    this.isChair = isChair(state, viewer);
    this.running = running(state);
    this.isPaused = paused(state);
    this.passed = passed(state);
    this.items = state.agenda.filter(({ kind }) => kind === 'item');
    this.current = this.items.find(({ id }) => id === state.current.agendaItemId);
    this.entries = state.queue.orderedIds.map((id) => state.queue.entries[id]);
  }

  formatted = (markdown) => formatted(markdown, this.zone);
  /** A time by the viewer's own clock. */
  timeOfDay = (at) =>
    new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: this.zone }) +
    repeatMark(at, this.zone);
  /** Which day it is for the viewer, counting from the same one for every time. */
  dayOf = (at) => Date.parse(new Date(at).toLocaleDateString('en-CA', { timeZone: this.zone })) / DAY;
  /** Which year it is for the viewer. */
  yearOf = (at) => new Date(at).toLocaleDateString('en-GB', { year: 'numeric', timeZone: this.zone });
  /** The year of `at`, for a date to give "when that isn't the current one". */
  #yearIfNotNow = (at) => (this.yearOf(at) === this.yearOf(this.now) ? undefined : 'numeric');
  /** A time with its date, as times in the Log have it once they need one. */
  dateAndTime = (at) =>
    new Date(at).toLocaleString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      year: this.#yearIfNotNow(at),
      hour: '2-digit',
      minute: '2-digit',
      timeZone: this.zone,
    }) + repeatMark(at, this.zone);
  /** A day in full, as the Log says when the meeting ran, and when it will be deleted. */
  longDate = (at) =>
    new Date(at).toLocaleDateString('en-GB', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: this.#yearIfNotNow(at),
      timeZone: this.zone,
    });
  /** A time, with the day too if that isn't the one that it is at `now`. */
  timeAndDay(at, now) {
    const days = this.dayOf(at) - this.dayOf(now);
    const day = new Date(at).toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: this.zone,
    });
    const said = { [-1]: ' yesterday', 0: '', 1: ' tomorrow' }[days] ?? ` on ${day}`;
    return `${this.timeOfDay(at)}${said}`;
  }
  /** When the meeting paused, by a page that may not know for some seconds that it's another day. */
  get pausedSince() {
    const { since } = this.state.current.paused;
    return anyOf(this.timeAndDay(since, this.now), this.timeAndDay(since, this.now - TELLS_TIME_WITHIN_MS));
  }
  /** A timer since `at`. It ticks on the second, so it may be 1 behind. */
  since = (at) => anyOf(clock(this.now - Date.parse(at)), clock(this.now - Date.parse(at) - 1000));
  name = (key) => nameOf(this.state, key);
  /** Somebody's badge: their name, any premium badge, and their organisation, if there `isRoom` for that. */
  badge = (key, { isRoom = true } = {}) => {
    const { isPremium, organisation } = this.state.users[key];
    return [this.name(key), isPremium && 'Premium', isRoom && organisation && `(${organisation})`];
  };
  get isNarrow() {
    return this.layout.width < NARROW;
  }
  topic = ({ topic, eom }) => [eom && 'EOM', this.formatted(topic)];
  /**
   * People by their avatars, with the viewer's own 1st, and those past the `most` that fit only counted. "Pressing any
   * of them, or the "and N more" beside them, lists everyone they stand for", but "in presentation mode, which has
   * nothing to act on, pressing the avatars does nothing", so only there does "and N more" name them, to screen
   * readers.
   */
  avatars = (keys, most, viewer = this.viewer, isPressable = !this.layout.isPresenting) => {
    const ordered = [...keys].sort((a, b) => (b === viewer) - (a === viewer)).map(this.name);
    const rest = ordered.slice(most);
    const more = rest.length > 0 && `and ${rest.length} more`;
    return line(ordered.slice(0, most), more && (isPressable ? more : `${more}: ${rest.join(', ')}`));
  };
  /** Those who have +1'd an entry. */
  supporters = ({ eom, supporters = [] }, viewer, isPressable) =>
    eom ? [this.avatars(supporters, MAX_SUPPORTERS, viewer, isPressable)] : [];
  /** What `one` says: an entry, or a turn, or that its author has yet to write it. */
  topicOf = (one) => (one.pending ? writing('Composing topic', one) : this.topic(one));
  number = (id) => this.items.findIndex((item) => item.id === id) + 1;

  /** The parts of the log, once `all` has given them, whose conclusion the viewer may change. */
  correctable = new Set();

  get all() {
    const { isPresenting } = this.layout;
    return {
      title: isPresenting ? undefined : line('TCQ', this.state.title),
      'speaker line': this.speakerLine,
      'asks to delete': this.deletion,
      'asks to delete from the agenda': this.agendaDeletion,
      'saves a queue': this.queueSaving,
      'import agenda': this.importing,
      'points of order': this.pointsOfOrder,
      'point of order status': this.pointAnnounced,
      'browser tab': this.browserTab,
      status: line('Live', `— ${this.connections} active participant connection${this.connections === 1 ? '' : 's'}`),
      ...(isPresenting ? {} : this.controls),
      banner: this.banner,
      menus: this.menus.map((menu) => ({ ...menu, items: itemsOf(menu, this) })),
      ...this.poll,
      ...(this.tab === 'Queue' && this.queueTab),
      ...(this.tab === 'Agenda' && (isPresenting ? this.presentedAgenda : this.agendaTab)),
      ...(this.tab === 'Log' && this.logTab),
      manage: this.manage,
    };
  }

  // --- The dialog for moving on ---

  /**
   * The meeting as it will be once the dialog has been confirmed, if the item
   * `id` has been chosen to come next, and is still to come.
   */
  planned(id) {
    return withNext(this.state, itemsToCome(this.state).some((item) => item.id === id) ? id : undefined);
  }

  /**
   * What **Change…** opens to choose what comes next from: "every item still to
   * come, each with its name and estimate, under the name of its session", and at
   * the end of a session, "End of session" before them all. "If it is the only
   * item to come, and the session isn't about to end, there is nothing to choose
   * from, so there is no **Change…**".
   */
  choices(planned) {
    const { state } = this;
    const toCome = itemsToCome(state);
    if (!endsSession(state) && toCome.length < 2) return undefined;
    const option = ({ name, durationMs }) =>
      line(listed(this.formatted(name)), durationMs && `· ${inMinutes(rounded(durationMs))}`);
    const END = 'End of session';
    const next = endsSession(planned) ? undefined : nextItem(planned);
    return {
      change: 'Change…',
      chosen: next ? option(next) : END,
      options: [
        ...(endsSession(state) ? [END] : []),
        ...toCome.map((item) => {
          const session = sessionOf(state, item.id);
          return line(session && `${this.formatted(session.name)}:`, option(item));
        }),
      ],
    };
  }

  /** What the dialog says of the poll that is running: "that this closes it and that the Log keeps its results", and its votes. */
  get pollClosing() {
    const { poll } = this.state;
    if (!poll) return undefined;
    const votes = poll.options
      .map(({ id, label }) => ({ label, count: poll.reactions.filter(({ optionId }) => optionId === id).length }))
      .filter(({ count }) => count > 0)
      .sort((a, b) => b.count - a.count);
    return line(
      `This closes the ${poll.topic ? `poll “${this.formatted(poll.topic)}”` : 'running poll'}.`,
      'The Log keeps its results.',
      votes.length === 0
        ? 'Nobody has voted.'
        : `Votes so far: ${votes.map(({ label, count }) => `${label} ${count}`).join(', ')}.`,
    );
  }

  /**
   * What the dialog that **Start meeting** opens says: it "names the item
   * starting and its presenters, and says that this starts the meeting for
   * everyone, and that the Log records the time."
   */
  get starting() {
    const next = this.itemToCome;
    if (!next) return undefined;
    return line(
      'Start meeting',
      ['Starting', this.formatted(next.name), next.presenterIds.map(this.name).join(', ')],
      'This starts the meeting for everyone, and the Log records the time.',
    );
  }

  /**
   * What the dialog says, given what was `kept` from the last time, or has been
   * chosen since: which item ends and which comes next, whether the meeting pauses
   * in between, what would be cleared or closed, and whether the item looks
   * unfinished, or has, `surely` or `maybe`, since the dialog opened.
   */
  advancement({ minutes, nextItemId, surely = false, maybe = false }) {
    const { state, current: item, now } = this;
    const planned = this.planned(nextItemId);
    const presenters = ({ presenterIds }) => presenterIds.map(this.name).join(', ');
    const [next, pauses, step] = [nextItem(planned), endsSession(planned), stepOf(planned)];
    const list = this.choices(planned);
    const count = this.entries.length;
    const hasPlace = continuationPlaces(planned).length > 0;
    // "Once the button is there, it stays until the dialog closes".
    const isDue = minutes !== undefined || surely || looksUnfinished(state, now - TELLS_TIME_WITHIN_MS);
    // The page may not have noticed yet how late it is.
    const mayContinue =
      hasPlace && !isDue && (maybe || looksUnfinished(state, now))
        ? new Matching('true, or not yet', (actual) => typeof actual === 'boolean')
        : hasPlace && isDue;
    return {
      says: line(
        step,
        ['Ending', this.formatted(item.name), presenters(item)],
        // "The dialog gives the whole name of the item starting, however long it is, then its presenters".
        next && (pauses ? ['Next', 'End of session'] : ['Starting', this.formatted(next.name), presenters(next)]),
        pauses && 'This pauses the meeting until you resume it.',
      ),
      list,
      closes: this.pollClosing,
      clears: count > 0 ? `This clears ${count} ${count === 1 ? 'entry' : 'entries'} from the queue.` : undefined,
      mayContinue,
      confirm: next && !pauses ? 'Advance' : step,
    };
  }

  /**
   * What the step that puts the rest of the item off starts with, given what was
   * `kept` from the last time: the sessions to choose from, with the time that
   * each would have left, and the one that is chosen, and for how long.
   */
  continuationStep({ sessionId, minutes, nextItemId }) {
    const { current: item, now } = this;
    // "If the chair has chosen a different item to come next, the list shows the sessions as they will be once it has
    // moved."
    const state = this.planned(nextItemId);
    const places = continuationPlaces(state);
    const kept = places.findIndex(({ session }) => session !== undefined && session.id === sessionId);
    const chosen = kept === -1 ? places.indexOf(suggestedPlace(state, places)) : kept;
    const after = withContinuation(state, places[chosen].afterId);
    const pauses = endsSession(after);
    const hasSessions = places[chosen].session !== undefined;
    const count = this.entries.length;
    const nameIn = (id) => this.formatted(state.agenda.find((entry) => entry.id === id).name);
    const recently = [0, 3_000, 6_000, 9_000, 12_000, 15_000, TELLS_TIME_WITHIN_MS].map((late) => now - late);
    // "The time counts the item as ending now".
    const taken = (entry, at) =>
      entry === item ? at - Date.parse(state.current.agendaItemStartTime) : (entry.durationMs ?? 0);
    const timeLeft = (session, at) => {
      const run = runsOf(state.agenda).get(session);
      const total = run.reduce((sum, entry) => sum + taken(entry, at), 0);
      return this.timeIn(session, { total, isPast: false });
    };
    return {
      says: line(
        'Add continuation',
        `This ends “${this.formatted(item.name)}” now. It continues`,
        hasSessions ? 'in the session you choose' : 'at the end of the agenda',
        count > 0 && `, with its ${count} queue ${count === 1 ? 'entry' : 'entries'}`,
        '.',
        pauses && 'This pauses the meeting until you resume it.',
      ),
      sessions: hasSessions
        ? places.map(({ session, afterId }) =>
            line(
              this.formatted(session.name),
              anyOf(...recently.map((at) => timeLeft(session, at))),
              afterId === session.id ? 'No items yet' : `After “${nameIn(afterId)}”`,
            ),
          )
        : [],
      chosen: hasSessions ? chosen : -1,
      estimate: minutes ?? anyLine(...recently.map((at) => String(suggestedEstimate(state, at)))),
      confirm: pauses ? 'Conclude session' : 'Advance',
    };
  }

  /**
   * The dialog that asks what to add from an agenda: how it "sums this up", a
   * checkbox for each entry, of which "Items give their name, presenters, and
   * estimate, and sessions their name and capacity", and the button that "says what
   * it adds".
   */
  get importing() {
    const { reading, state } = this;
    if (!reading) return undefined;
    const { entries } = reading;
    const known = reading.known(state.agenda);
    const ticked = reading.ticked(state.agenda);
    const chosen = reading.chosen(state.agenda);
    const old = entries.filter((_, at) => known[at]);
    const isSummedUp = {
      new: line(`${countOf(entries)}.`, 'Untick any that you don’t want to add.'),
      old: line('Nothing new.', 'Everything in it is on your agenda already.'),
      mixed: line(
        `${countOf(
          entries.filter((_, at) => !known[at]),
          'new ',
        )}.`,
        old.length === 1
          ? 'The other one is on your agenda already.'
          : `The other ${countOf(old).replace(/^1 /, '')} are on your agenda already.`,
      ),
    };
    const add = reading.sentWith ? 'Adding…' : `Add ${countOf(chosen)}`.trim();
    const isFull = state.agenda.length + chosen.length > LIMITS.agenda;
    return {
      summary: isSummedUp[old.length === 0 ? 'new' : old.length === entries.length ? 'old' : 'mixed'],
      rows: reading.rows(state.agenda).map((at) => {
        const { type, name, presenters = [], duration, capacity } = entries[at];
        const isSession = type === 'session';
        const minutes = isSession ? capacity : duration;
        const details = [
          !isSession && !known[at] && presenters.join(', '),
          minutes !== undefined && inMinutes(Math.round(minutes)),
        ];
        return line(
          ticked[at] && '✓',
          isSession && 'Session:',
          this.formatted(name),
          details.filter(Boolean).join(' · '),
          known[at] && ', on your agenda already',
        );
      }),
      add: reading.sentWith || isFull || chosen.length === 0 ? `${add}, disabled` : add,
    };
  }

  /** The rows of **Manage**, where only admins can remove themselves. */
  get manage() {
    const { chairIds, users } = this.state;
    return chairIds.map((key) => ({
      says: line(this.badge(key)),
      controls: this.isAdmin || key !== this.viewer ? [`Remove chair ${users[key].handle ?? this.name(key)}`] : [],
    }));
  }

  /** A control that pauses, when it would otherwise be there to press. */
  pausing = (name, isPausing = this.isPausing) =>
    isPausing
      ? new Matching(`${name}, perhaps disabled`, (actual) => actual === name || actual === `${name}, disabled`)
      : name;

  // --- The bottom of the page ---

  /** The item that the meeting will start or resume with, while it has yet to. */
  get itemToCome() {
    return this.running || concluded(this.state) ? undefined : nextItem(this.state);
  }

  /** The button that moves the meeting on from the current item. */
  get step() {
    return this.pausing(stepOf(this.state));
  }

  /** Whether there is somebody to call, or a turn to end. */
  get canCall() {
    const { speaker } = this.state.current;
    return this.entries.length > 0 || (speaker !== undefined && speaker.source !== 'agenda');
  }

  /**
   * The dock's buttons, which fold into its ⋯ menu where there is no room for
   * them, as on phones. "Before the meeting starts, once the agenda has an item,
   * **Start meeting** stands where **Next speaker** will be", and while it's
   * paused, **Resume meeting** does, or **Conclude meeting** if nothing is left on
   * the agenda. "Before the agenda has an item, and once the meeting has
   * concluded, there is no dock."
   */
  get dock() {
    const { state, layout } = this;
    if (this.isPaused) return [this.pausing(this.itemToCome ? 'Resume meeting' : 'Conclude meeting')];
    if (!this.running) return this.itemToCome ? ['Start meeting'] : undefined;
    const call = this.canCall ? this.pausing('Next speaker') : 'Next speaker, disabled';
    const isClosed = state.queue.closed;
    const actions = isClosed ? 'Chair actions, queue closed' : 'Chair actions';
    if (layout.isPhone) return [call, actions];
    const unfolded = [...(state.poll ? [] : ['Create poll']), `Queue: ${isClosed ? 'closed' : 'open'}`];
    return [call, this.step, ...(layout.isDockFolded ? [actions] : unfolded)];
  }

  /** What the dock says that its 1st button will do. */
  get preview() {
    const { entries, itemToCome: item } = this;
    if (!this.dock) return undefined;
    const prefix = this.isPaused ? 'Next up:' : 'First up:';
    if (item) return line(prefix, `${this.number(item.id)} ·`, this.formatted(item.name));
    if (this.isPaused) return undefined;
    if (entries.length > 0) return line('Up next:', this.name(entries[0].userId));
    const presenters = this.current?.presenterIds ?? [];
    if (this.canCall && presenters.length > 0) return line('Back to', presenters.map(this.name).join(', '));
    return 'The queue is empty.';
  }

  get controls() {
    const { state } = this;
    const { topic } = state.current;
    const isOpen = this.running && (this.isChair || !state.queue.closed);
    const until = this.isPaused ? 'resumes' : 'starts';
    const isOver = concluded(state);
    // "While theirs is up, the Point of Order button is disabled, saying so."
    const raise = this.points.some(({ userId }) => userId === this.viewer)
      ? `${ADDABLE[POINT_OF_ORDER]}, disabled`
      : ADDABLE[POINT_OF_ORDER];
    return {
      notice: isOpen
        ? undefined
        : line(
            this.running && 'The queue is closed.',
            this.running || isOver ? 'You can still' : `Until the meeting ${until}, you can only`,
            'raise a Point of Order.',
            isOver && 'Only the chairs will see it.',
          ),
      'entry types': isOpen
        ? [
            'New Topic',
            topic ? 'Reply' : 'Reply, disabled',
            'Clarifying Question',
            'Saved topics',
            ...(this.isChair ? [] : [`Request poll${state.poll ? ', disabled' : ''}`]),
            raise,
          ]
        : [raise],
      dock: this.isChair ? this.dock : undefined,
      'next speaker': this.isChair ? this.preview : undefined,
    };
  }

  /**
   * What every tab but Queue says of who is speaking: "the speaker's avatar and
   * name, their organisation (except on phones, where there is no room for it),
   * the topic they queued with, as plain text cut short to fit, or a typing
   * indicator […], and how long they have been speaking", with a link to the
   * Queue tab. "While nobody is speaking […], there is no line."
   */
  get speakerLine() {
    const { speaker } = this.state.current;
    if (this.tab === 'Queue' || this.layout.isPresenting || !speaker) return undefined;
    const says = [this.badge(speaker.userId, { isRoom: !this.isNarrow }), this.topicOf(speaker), this.sinceCalled];
    return { says: line(says, 'Queue'), name: this.speakingHeading(this.viewer) };
  }

  /**
   * What heads whatever says who is speaking, to whoever it is and to everybody
   * else. Nobody speaks to an EOM entry: it's a message, for a chair to read out.
   */
  speakingHeading(viewer) {
    const { speaker } = this.state.current;
    const isOwn = speaker !== undefined && speaker.userId === viewer;
    if (speaker?.eom) return isOwn ? 'Your message' : 'Message from';
    return isOwn ? 'You’re speaking' : 'Speaking';
  }

  /**
   * How long whoever is speaking has been, if they are. After an undo, "their timer
   * reads as if it had never stopped", though the log has another turn for them.
   */
  get sinceCalled() {
    const { speaker } = this.state.current;
    return speaker.eom ? undefined : this.since(speaker.startTime);
  }

  // --- Points of order ---

  get points() {
    return this.state.pointsOfOrder ?? [];
  }

  /**
   * The points of order, "oldest first, with the reason for each, who raised it,
   * its +1s, and how long ago it was raised": all of them on the Queue tab, and
   * elsewhere "the oldest […], with the viewer's own in place of the last if it
   * would be left out", and how many more there are.
   */
  get pointsOfOrder() {
    const { points, layout, tab } = this;
    // "While a concluded meeting is being presented […], no point of order is shown, even to a chair".
    if (points.length === 0 || (layout.isPresenting && concluded(this.state))) return undefined;
    const isCard = tab === 'Queue' || (layout.isPresenting && tab === 'Agenda');
    const isOwn = ({ userId }) => userId === this.viewer;
    let listed = points;
    if (!isCard || layout.isPresenting) {
      const own = points.find(isOwn);
      listed = points.slice(0, MAX_POINTS);
      if (own && !listed.includes(own)) listed = [...listed.slice(0, -1), own];
    }
    // While presenting, "once it lists more than 1", it "leaves out the organisations of those who raised them too."
    const isRoom = !(layout.isPresenting && listed.length > 1);
    const more = points.length - listed.length;
    const others = { says: `${more} more Point${more === 1 ? '' : 's'} of Order`, controls: [], isEdited: false };
    return {
      heading: pointsHeading(points.length),
      rows: [...listed.map((point) => this.point(point, isCard, { isRoom })), ...(more > 0 ? [others] : [])],
    };
  }

  /**
   * What the browser tab shows of the page, which tells the chairs of points of
   * order "even while the meeting is in a browser tab that they aren't looking
   * at: for as long as any is up, their tab's title starts with what heads the
   * card", "and its icon is a red flag". "Nothing changes while they present the
   * meeting."
   */
  get browserTab() {
    const isAlert = this.isChair && this.points.length > 0 && !this.layout.isPresenting;
    if (!isAlert) return { title: 'TCQ', icon: '/favicon.svg' };
    return { title: `${pointsHeading(this.points.length)} · TCQ`, icon: '/favicon-point-of-order.svg' };
  }

  /**
   * The same as it is at the top of the Queue tab once the card has scrolled
   * out of view: "lines like those on the other tabs", without their links.
   */
  get linesOverQueue() {
    const { points } = this;
    if (points.length === 0 || this.layout.isPresenting) return undefined;
    const own = points.find(({ userId }) => userId === this.viewer);
    let listed = points.slice(0, MAX_POINTS);
    if (own && !listed.includes(own)) listed = [...listed.slice(0, -1), own];
    const more = points.length - listed.length;
    const others = { says: `${more} more Point${more === 1 ? '' : 's'} of Order`, controls: [] };
    return [...listed.map((point) => this.point(point, false, { isLinked: false })), ...(more > 0 ? [others] : [])].map(
      ({ says, controls }) => ({ says, controls }),
    );
  }

  /**
   * What stands in for the card on phones: "the current speaker (without their
   * organisation) with their topic and timer […], and the current item with the
   * time it has used against its estimate. While no agenda item is current, it
   * says where the meeting stands, as the card does."
   */
  get nowStrip() {
    const { state, current } = this;
    const { speaker, agendaItemStartTime } = state.current;
    if (!this.layout.isPhone || this.layout.isPresenting) return undefined;
    if (!current) {
      if (this.isPaused) return 'This meeting is paused.';
      if (concluded(state)) return 'This meeting has concluded.';
      return this.itemToCome ? 'This meeting hasn’t started.' : 'No agenda yet.';
    }
    return line(
      speaker
        ? [this.badge(speaker.userId, { isRoom: false }), this.topicOf(speaker), this.sinceCalled]
        : 'Nobody is speaking.',
      `${this.number(current.id)} ·`,
      this.formatted(current.name),
      this.progress(current, agendaItemStartTime),
    );
  }

  /**
   * What a point of order says, on the card, where there may be `isRoom` for
   * organisations, or in a line, which may be `isLinked` to the card, and what
   * can be done with it.
   */
  point(one, isCard, { isLinked = true, isRoom = true } = {}) {
    const { layout } = this;
    const { userId, reason, pending, supporters = [] } = one;
    const isOwn = userId === this.viewer;
    // There is nothing else to do with it while its reason is being written, or changed, wherever that is.
    const isOpen =
      isOwn && (this.isWriting(one.id) || layout.isReasonEdited || layout.sheet?.name === ADDABLE[POINT_OF_ORDER]);
    const says = pending ? writing('Writing the reason', one) : this.formatted(reason);
    const whose = isOwn ? 'your' : `${this.name(userId)}’s`;
    const maySupport = !pending && !isOwn && !layout.isPresenting;
    // "On phones, the lines give the number of +1s rather than avatars, and leave out how long ago".
    const isCounted = !isCard && layout.isPhone;
    const counted = !maySupport && supporters.length > 0 && `+1s: ${supporters.length}`;
    const support = isOpen ? undefined : isCounted ? counted : this.avatars(supporters, MAX_SUPPORTERS);
    const name = this.badge(userId, { isRoom: isCard && isRoom && !this.isNarrow });
    const link = isLinked && !layout.isPresenting && `Queue, for ${this.name(userId)}’s Point of Order`;
    const soFar = isCounted && supporters.length > 0 ? ` (${supporters.length} so far)` : '';
    // "'Only the chairs see this' follows how long ago it was raised in the card, and the reason in the lines above the
    // other tabs, where there is room for both. Phones leave it out of the lines."
    const isOver = concluded(this.state);
    const toChairs = isCard ? isOver && ONLY_CHAIRS : isOver && !isCounted && anyOf(ONLY_CHAIRS, '');
    return {
      says: isCard
        ? line(says, name, !pending && support, WHENEVER, toChairs)
        : line(name, says, !pending && support, toChairs, !isCounted && WHENEVER, link),
      controls:
        layout.isPresenting || isOpen
          ? []
          : [
              maySupport && `+1 Point of Order: ${this.formatted(reason)}${soFar}`,
              isOwn && 'Edit your Point of Order',
              this.isChair ? `Done with ${whose} Point of Order` : isOwn && 'Withdraw your Point of Order',
            ]
              .filter(Boolean)
              .map((control) => this.pausing(control, this.arePointsPausing)),
      isEdited: this.isWriting(one.id) && !layout.isPhone && !layout.isPresenting,
    };
  }

  /** "Screen readers announce each one that somebody else raises, and its reason once that is written", until it's taken down. */
  get pointAnnounced() {
    const news = this.points
      .filter(({ userId }) => userId !== this.viewer)
      .map(({ userId, pending, reason }) =>
        pending
          ? `${this.name(userId)} has raised a Point of Order`
          : `Point of Order from ${this.name(userId)}: ${this.formatted(reason)}`,
      );
    return anyLine('', ...news);
  }

  /** What somebody who is about to delete an entry is asked, which names its author and topic. */
  deletes({ userId, topic, pending }) {
    if (userId === this.viewer) return `Delete your entry, “${this.formatted(topic)}”?`;
    const name = this.name(userId);
    if (pending) return `Delete the entry that ${name} is still writing?`;
    return `Delete ${name}’s entry, “${this.formatted(topic)}”?`;
  }

  /** The IDs of the entries that somebody who `asks` whether to delete one could mean. */
  asksAbout = (asks) =>
    asks === undefined
      ? []
      : this.entries
          .filter(({ userId }) => this.isChair || userId === this.viewer)
          .filter((entry) => squash(asks).startsWith(squash(this.deletes(entry))))
          .map(({ id }) => id);

  /** Which entry is to be deleted isn't said any other way, so the question may be about any that the viewer may delete. */
  get deletion() {
    return new Matching(
      'a question about an entry that they may delete',
      (asks) => asks === undefined || this.asksAbout(asks).length > 0,
    );
  }

  /** The same for the agenda, whose current item can't be deleted: "It names the item". */
  asksAboutOnAgenda(asks) {
    if (asks === undefined || !this.isChair) return [];
    const question = ({ kind, name }) => `Delete ${kind === 'session' ? 'the session ' : ''}“${this.formatted(name)}”?`;
    return this.state.agenda
      .filter(({ id }) => id !== this.state.current.agendaItemId)
      .filter((entry) => squash(asks).startsWith(squash(question(entry))))
      .map(({ id }) => id);
  }

  /** The IDs of the items that a dialog which `says` whose queue is in it could be for. */
  savesQueueFor(says) {
    if (says === undefined || !this.isChair) return [];
    return this.items
      .filter((item) => item !== this.current)
      .filter(({ name }) => squash(says) === squash(`This becomes the queue when “${this.formatted(name)}” starts.`))
      .map(({ id }) => id);
  }

  get queueSaving() {
    return new Matching(
      'that it’s for an item which they may save a queue with',
      (says) => says === undefined || this.savesQueueFor(says).length > 0,
    );
  }

  get agendaDeletion() {
    return new Matching(
      'a question about an entry of the agenda that they may delete',
      (asks) => asks === undefined || this.asksAboutOnAgenda(asks).length > 0,
    );
  }

  /** The poll's bar, which is there while it's hidden, and the poll itself, until it is. */
  get poll() {
    const { poll } = this.state;
    if (!poll) return { 'poll bar': undefined, poll: undefined, 'closed poll': this.pollResults };
    const voted = `${new Set(poll.reactions.map(({ userId }) => userId)).size} voted`;
    const votes = (id) => poll.reactions.filter(({ optionId }) => optionId === id);
    // "While the poll is hidden, a bar takes its place". Phones have no room in it for the topic.
    const topic = this.isCompact ? [] : this.formatted(poll.topic);
    const bar = line('Poll', topic, this.since(poll.startTime), '·', voted);
    return {
      'poll bar': this.layout.poll === 'a card' ? undefined : bar,
      poll: {
        // "On phones and in presentation mode, the poll is a dialog instead".
        as: this.layout.isPhone || this.layout.isPresenting ? 'a dialog' : 'a card',
        heading: line(this.formatted(poll.topic) || 'Poll'),
        // "For 2 seconds after the poll opens by itself […], its options can't be chosen", and it says so "in place of how
        // many options to choose".
        voted: line(
          this.since(poll.startTime),
          '·',
          voted,
          '·',
          this.isPollNew ? anyOf(choicesIn(poll), 'You can vote in a moment') : choicesIn(poll),
        ),
        options: poll.options.map(
          ({ id, label }) =>
            `${votes(id).some(({ userId }) => userId === this.viewer) ? '✓ ' : ''}${label}: ${votes(id).length}`,
        ),
      },
    };
  }

  /**
   * How the last poll ended: "It gives how long it was open, how many voted, and
   * the final count of every option, with the viewer's own choices still marked".
   */
  get pollResults() {
    const { closedPoll: poll, layout } = this;
    if (!poll) return undefined;
    const votes = (id) => poll.reactions.filter(({ optionId }) => optionId === id);
    const open = poll.closedAt - Date.parse(poll.startTime);
    return {
      as: layout.isPhone || layout.isPresenting ? 'a dialog' : 'a card',
      heading: line(this.formatted(poll.topic) || 'Poll'),
      voted: line(
        'Closed',
        'open for',
        anyOf(clock(open), clock(open - 1_000), clock(open + 1_000)),
        `· ${new Set(poll.reactions.map(({ userId }) => userId)).size} voted`,
      ),
      options: poll.options.map(({ id, emoji, label }) =>
        line(
          emoji,
          label,
          votes(id).some(({ userId }) => userId === this.viewer) && '(your choice)',
          `${votes(id).length} vote${votes(id).length === 1 ? '' : 's'}`,
        ),
      ),
      // "except in presentation mode"
      link: layout.isPresenting ? new Matching('nothing', (link) => !link) : 'Log',
    };
  }

  // --- The Queue tab ---

  get queueTab() {
    const { state, current } = this;
    const { speaker, topic, agendaItemStartTime } = state.current;
    const [head] = this.entries;
    const isIdle = !this.running;
    return {
      'agenda item':
        current &&
        (this.beside
          ? undefined
          : line(
              'Agenda item',
              `Item ${this.number(current.id)}`,
              this.formatted(current.name),
              // Phones have no room for them.
              this.isCompact ? [] : current.presenterIds.map(this.badge),
              this.progress(current, agendaItemStartTime),
            )),
      state: isIdle ? this.idle : undefined,
      speaking: speaker
        ? line(
            // "Presentation mode does neither", as the whole room reads it.
            this.speakingHeading(this.layout.isPresenting ? undefined : this.viewer),
            this.badge(speaker.userId),
            current?.presenterIds.includes(speaker.userId) && 'Presenter',
            speaker.type !== 'topic' && ENTRY_TYPES[speaker.type],
            this.supporters(speaker),
            this.sinceCalled,
            this.turnTopic(speaker),
          )
        : isIdle
          ? undefined
          : line('Speaking', 'Nobody is speaking. Enter the queue to get started.'),
      'turn controls': speaker || !isIdle ? this.turnControls : undefined,
      topic:
        topic && (speaker || !isIdle) && topic.speakerId !== speaker?.id
          ? line(
              'Topic',
              this.badge(topic.userId, { isRoom: false }),
              this.topic(topic),
              this.supporters(topic),
              this.since(topic.startTime),
            )
          : undefined,
      // A presented queue starts with the same entry.
      'up next':
        isIdle || this.layout.isPresenting
          ? undefined
          : head
            ? line('Up next', ENTRY_TYPES[head.type], this.badge(head.userId))
            : 'Up next Nobody is in the queue.',
      'queue is empty': !head && !isIdle && !this.layout.isRestoring ? true : undefined,
      'queue heading':
        head && !this.layout.isPresenting
          ? `Speaker queue ${this.entries.length} entr${this.entries.length === 1 ? 'y' : 'ies'}`
          : isIdle && !head
            ? undefined
            : 'Speaker queue',
      groups: this.groups,
      queue: this.layout.isPresenting ? this.presented : this.entries.map((entry, i) => this.queueRow(entry, i)),
      more:
        this.layout.isPresenting && this.presented.length < this.entries.length
          ? `+ ${this.entries.length - this.presented.length} more`
          : undefined,
      requests: (this.layout.isPresenting ? [] : (state.pollRequests ?? [])).map((request) => ({
        says: line(
          this.badge(request.requesterId),
          this.formatted(request.topic) || 'No topic',
          `${request.options.length} options: ${request.options.map(({ label }) => label).join(', ')}`,
          WHENEVER,
        ),
        // "**Chairs** see every pending request, with **Dismiss** and **Review** buttons", and "**Participants** see
        // only their own request, with **Withdraw** and **Edit** buttons".
        controls: (this.isChair ? ['Dismiss', 'Review'] : ['Withdraw', 'Edit']).map((name) => this.pausing(name)),
      })),
      'now strip': this.nowStrip,
      'lines over the queue': this.linesOverQueue,
      'agenda beside': this.beside ? this.agendaBeside : undefined,
    };
  }

  /**
   * What the card says that whoever is speaking queued to say. While the viewer
   * has it open for editing, as they may if it was called meanwhile, there is an
   * editor in its place, and what has happened is explained to its author.
   */
  turnTopic(speaker) {
    if (!this.layout.isTurnEdited) return this.topicOf(speaker);
    const called = `You’ve been called. Finish your ${ENTRY_TYPES[speaker.type]} here, or just start speaking.`;
    return ['Enter to save · Esc to cancel', speaker.userId === this.viewer && called];
  }

  /**
   * What can be pressed in that card. Whoever has yet to write what they queued to
   * say can do so from any window, "by choosing **Edit** beside the typing
   * indicator in the card".
   */
  get turnControls() {
    const { layout, viewer, state } = this;
    const { speaker } = state.current;
    if (layout.isTurnEdited) return ['Save', 'Cancel'];
    return speaker?.pending && speaker.userId === viewer && !layout.isPresenting ? ['Edit your topic'] : [];
  }

  /** Whether the page is laid out as on a phone. */
  get isCompact() {
    return this.layout.isPhone;
  }

  /**
   * The head of the queue as it's presented: as many entries as fit, on a line
   * each, with nothing to act on. What is above them is cut short where it would
   * "leave no room for the queue", and to show "who is next", so there is always 1.
   */
  get presented() {
    return this.entries.slice(0, Math.max(1, this.shown)).map((entry, i) => ({
      says: line(
        `${i + 1}`,
        `${ENTRY_TYPES[entry.type]}:`,
        this.badge(entry.userId, { isRoom: false }),
        this.topicOf(entry),
        // "On a phone, the +1s are only counted, which leaves room for the topic."
        !entry.pending &&
          (this.layout.isPhone
            ? entry.eom && entry.supporters?.length > 0 && `+1s: ${entry.supporters.length}`
            : this.supporters(entry)),
      ),
      controls: [],
      isEdited: false,
      isPresented: true,
    }));
  }

  /** The time spent on an item, of its estimate if it has one, and when that should end. */
  progress(item, startTime) {
    const started = Date.parse(startTime);
    if (!item.durationMs) return [this.since(startTime), 'elapsed'];
    const used = [this.since(startTime), `of ${inMinutes(rounded(item.durationMs))}`];
    const left = started + item.durationMs - this.now;
    const end = started + item.durationMs;
    const endsBy = (now) => `expected to end by ${this.timeAndDay(end, now)}`;
    // As the timer may be up to 1 s behind, and the second that it shows may be almost over, so may its idea of which
    // day it is.
    const expected = [endsBy(this.now), endsBy(this.now - 2_000)];
    if (this.isCompact) return used;
    // Nor does it know at once that the time is up.
    return [...used, left > -1000 && anyOf(...expected, ...(left < 0 ? [''] : []))];
  }

  /**
   * What the card says while no item is current. Presenting, it doesn't "tell that
   * person what they could do as a chair: it says who will start or resume the
   * meeting."
   */
  get idle() {
    const { state } = this;
    const chairs = this.isChair && !this.layout.isPresenting;
    if (this.isPaused) return this.pause(chairs);
    if (concluded(state)) {
      // A room is told only that.
      if (this.layout.isPresenting) return 'This meeting has concluded';
      return line('This meeting has concluded', chairs && 'Add an item to continue.', 'Read the Log');
    }
    const first = this.itemToCome;
    if (!first) {
      return line(
        anyOf('No agenda yet', 'This meeting has no agenda yet', 'This meeting hasn’t started'),
        chairs ? 'Add agenda items, then start the meeting. Go to the Agenda' : 'The chairs are preparing the agenda.',
      );
    }
    return line(
      'This meeting hasn’t started',
      chairs ? 'Start it when you’re ready.' : 'A chair will start it.',
      'First up',
      this.toCome(first),
    );
  }

  /** The item that the meeting will start or resume with, as the card says it. */
  toCome = ({ id, name, presenterIds, durationMs }) => [
    `Item ${this.number(id)}`,
    this.formatted(name),
    presenterIds.map(this.badge),
    durationMs && `Estimate: ${inMinutes(rounded(durationMs))}`,
  ];

  /** What the card says while the meeting is paused: which session ended, and when, what has to happen, and what is next. */
  pause(chairs) {
    const { state, itemToCome: next } = this;
    const { afterId } = state.current.paused;
    const ended = afterId !== null && sessionOf(state, afterId);
    const session = next && sessionOf(state, next.id);
    return line(
      'This meeting is paused',
      ended ? `“${this.formatted(ended.name)}” ended` : 'It paused',
      'at',
      this.pausedSince,
      '.',
      next && (chairs ? 'Resume when you’re ready.' : 'A chair will resume the meeting.'),
      !next && chairs && 'There’s nothing left on the agenda. Add an item, or conclude the meeting.',
      next && ['Next up', session && ['·', this.formatted(session.name)], this.toCome(next)],
    );
  }

  /** The header of each run of entries of 1 type, for which a presented queue has an icon beside each instead. */
  get groups() {
    if (this.layout.isPresenting) return [];
    const runs = [];
    for (const { type } of this.entries) {
      if (runs.at(-1)?.type === type) runs.at(-1).count++;
      else runs.push({ type, count: 1 });
    }
    return runs.map(({ type, count }) => `${PLURALS[type]} · ${count}`);
  }

  queueRow(entry, i) {
    const isOwn = entry.userId === this.viewer;
    const mayAct = isOwn || this.isChair;
    const text = titleOf(entry, this.zone);
    const maySupport = entry.eom && !entry.pending && !isOwn;
    return {
      id: entry.id,
      says: line(
        `${i + 1}`,
        `${ENTRY_TYPES[entry.type]}:`,
        this.topicOf(entry),
        this.badge(entry.userId),
        !entry.pending && this.supporters(entry),
      ),
      controls: [
        // "On phones, […] rows have no handles and can't be dragged".
        mayMove(this.state, this.viewer, entry.id) && !this.isCompact && `Drag to reorder: ${text}`,
        maySupport && `+1 entry: ${text}`,
        mayAct && `Actions for: ${text}`,
      ].filter(Boolean),
      supported: maySupport ? String((entry.supporters ?? []).includes(this.viewer)) : undefined,
      // "The editor opens only in the window that the entry was added in." Phones have it in front of the page instead.
      isEdited: this.isWriting(entry.id) && !this.isCompact,
    };
  }

  // --- The agenda ---

  /**
   * Each session with its run: the items from it to the next session, what they
   * add up to, and the 1st that doesn't fit, if any.
   */
  get sessions() {
    const { agenda } = this.state;
    return new Map(
      agenda.flatMap((session, index) => {
        if (session.kind !== 'session') return [];
        const next = agenda.findIndex(({ kind }, i) => i > index && kind === 'session');
        const run = agenda.slice(index + 1, next === -1 ? undefined : next);
        let total = 0;
        let over;
        for (const item of run) {
          total += timeTaken(this.state, item, this.asOf);
          if (over === undefined && Math.round(total / MINUTE - session.capacity) >= 1) over = item.id;
        }
        // One that the meeting is at the end of, as it is when it's paused, is over.
        const isPast = index + run.length < this.passed;
        return [[session.id, { run, total, over: isPast ? undefined : over, isPast }]];
      }),
    );
  }

  timeIn({ capacity }, { total, isPast }) {
    const used = rounded(total);
    if (isPast) return `${inMinutes(used)} used`;
    if (used > capacity) return `${inMinutes(used - capacity)} over ${inMinutes(capacity)}`;
    return `${inMinutes(capacity - used)} free of ${inMinutes(capacity)}`;
  }

  get agendaTab() {
    const { state } = this;
    const { agenda } = state;
    const { sessions } = this;
    const finished = new Set(this.sections.filter((section) => section.finished).map(({ itemId }) => itemId));
    let session;
    // While the meeting is paused, a line across the agenda "shows everyone where it stopped".
    const pauseAfter = (count) =>
      this.isPaused && count === this.passed ? [{ says: line('Paused since', this.pausedSince) }] : [];
    const rows = agenda.flatMap((entry, i) => {
      if (entry.kind === 'session') {
        session = sessions.get(entry.id);
        session.isOver = false;
        const says = line(this.formatted(entry.name), this.timeIn(entry, session));
        return [{ id: entry.id, isSession: true, says }, ...pauseAfter(i + 1)];
      }
      const isCurrent = entry.id === this.current?.id;
      const isPast = i < this.passed;
      const starts = session?.over === entry.id;
      if (starts) session.isOver = true;
      const row = {
        id: entry.id,
        says: line(
          `${this.number(entry.id)}`,
          isCurrent && 'Now',
          this.formatted(entry.name),
          isCurrent ? this.timeLeft(entry) : this.length(entry, isPast, session?.isOver),
          entry.presenterIds.map(this.badge),
          entry.savedQueue && `${entry.savedQueue.length} in queue`,
          isPast && entry.conclusion && ['Conclusion:', this.formatted(entry.conclusion)],
          !isCurrent && finished.has(entry.id) && 'Log →',
        ),
      };
      return [...(starts ? [{ says: line('over capacity') }] : []), row, ...pauseAfter(i + 1)];
    });
    rows.unshift(...pauseAfter(0));
    const section = (text) => ({ says: text ? line(this.formatted(text)) : undefined });
    const controlsOf = ({ id, isSession }) => {
      if (!this.isChair || id === undefined) return [];
      const name = this.formatted(agenda.find((entry) => entry.id === id).name);
      const handle = isSession ? `Drag to reorder session ${name}` : `Drag to reorder item ${this.number(id)}`;
      // Phones have no handles, as a drag would fight the page's scrolling.
      return [...(this.layout.isPhone ? [] : [handle]), `Actions for ${isSession ? 'session ' : ''}${name}`];
    };
    return {
      chairs: this.avatars(state.chairIds, MAX_CHAIRS),
      prologue: section(state.prologue),
      epilogue: section(state.epilogue),
      'sessions list': this.sessionsList,
      agenda: rows.map(({ says, id, isSession }) => ({
        says,
        controls: controlsOf({ id, isSession }),
      })),
      'agenda controls': [
        (this.isChair || this.isAdmin) && 'Manage chairs',
        ...(this.isChair
          ? [
              'Export',
              state.prologue ? 'Prologue actions' : 'Add an agenda prologue',
              'Add item',
              'More ways to add',
              state.epilogue ? 'Epilogue actions' : 'Add an agenda epilogue',
            ]
          : []),
      ].filter(Boolean),
    };
  }

  /**
   * The current item's time against its estimate, on the Agenda tab: "it says how
   * much of the estimate is left, rounded to the nearest minute", or "Once the
   * item has run over its estimate by enough to round to at least 1 minute, it
   * says by how much instead".
   */
  timeLeft({ durationMs }) {
    const { agendaItemStartTime } = this.state.current;
    if (!durationMs) return [this.since(agendaItemStartTime), 'elapsed'];
    const left = (now) => {
      const over = rounded(now - Date.parse(agendaItemStartTime) - durationMs);
      return over >= 1 ? `${inMinutes(over)} over` : `${inMinutes(Math.max(0, -over))} remaining`;
    };
    const used = `of ${inMinutes(rounded(durationMs))}`;
    return [this.since(agendaItemStartTime), used, anyOf(left(this.now), left(this.now - 2_000))];
  }

  /**
   * The links to the agenda's sessions beside it: "each as a link with its name as plain text and the numbers of the
   * items in its run […]. The session that the current item is in also says Now, with that item's number."
   */
  get sessionsList() {
    const { agenda } = this.state;
    const sessions = agenda.filter(({ kind }) => kind === 'session');
    if (this.layout.width < LISTS_SESSIONS.width || sessions.length < LISTS_SESSIONS.sessions) return undefined;
    const runs = this.sessions;
    return sessions.map(({ id, name }) => {
      const { run } = runs.get(id);
      const [first, last] = [run[0], run.at(-1)].map((item) => item && this.number(item.id));
      return line(
        this.formatted(name),
        run.length > 0 && (run.length === 1 ? `Item ${first}` : `Items ${first}–${last}`),
        run.includes(this.current) && `Now: item ${this.number(this.current.id)}`,
      );
    });
  }

  /** The agenda as a room sees it, with nothing to act on. */
  get presentedAgenda() {
    const { state, sessions } = this;
    const { agenda } = state;
    let session;
    const rows = agenda.map((entry, i) => {
      const name = this.formatted(entry.name);
      if (entry.kind === 'session') {
        session = { ...sessions.get(entry.id), isOver: false };
        return line(name, this.timeIn(entry, session));
      }
      if (session?.over === entry.id) session.isOver = true;
      const presenters = entry.presenterIds.map(this.name).join(', ');
      const number = `${this.number(entry.id)}`;
      if (entry.id === this.current?.id) return line(number, name, presenters, this.timeLeft(entry));
      const isPast = i < this.passed;
      return line(number, name, !isPast && presenters, this.length(entry, isPast, session?.isOver));
    });
    const section = (text) => ({ says: text ? line(this.formatted(text)) : undefined });
    return {
      chairs: this.avatars(state.chairIds, MAX_CHAIRS),
      prologue: section(state.prologue),
      epilogue: section(state.epilogue),
      agenda: rows.map((says) => ({ says, controls: [] })),
      'agenda controls': [],
      'bottom line': this.comingSession,
    };
  }

  /** "A line along the bottom names the next session and says how many items it has", or where the meeting stands. */
  get comingSession() {
    const { agenda } = this.state;
    if (concluded(this.state)) return line('This meeting has concluded');
    if (this.isPaused) return line('This meeting is paused');
    if (!this.running) return line(nextItem(this.state) ? 'This meeting hasn’t started' : 'No agenda yet');
    const toCome = agenda.slice(agenda.findIndex(({ id }) => id === this.current.id) + 1);
    const session = toCome.find(({ kind }) => kind === 'session');
    if (!session) return '';
    const { length } = this.sessions.get(session.id).run;
    return line(`Next: ${this.formatted(session.name)}, ${length} item${length === 1 ? '' : 's'}`);
  }

  /**
   * The agenda as it's listed beside the queue: from the current item's session,
   * if it has one, to the end, or the session of the item that the meeting will
   * resume with, or "with no items left to resume with, […] the last session".
   */
  get agendaBeside() {
    const { agenda, current } = this.state;
    const isSession = ({ kind }) => kind === 'session';
    const followed = this.current ?? (this.isPaused ? this.itemToCome : agenda[0]);
    const start = followed ? agenda.indexOf(sessionOf(this.state, followed.id)) : agenda.findLastIndex(isSession);
    const { sessions } = this;
    let session;
    const rows = agenda.flatMap((entry, i) => {
      if (entry.kind === 'session') session = { ...sessions.get(entry.id), isOver: false };
      if (session?.over === entry.id) session.isOver = true;
      if (i < start) return [];
      if (entry.kind === 'session') {
        return [line(this.formatted(entry.name), this.timeIn(entry, { ...session, isPast: false }))];
      }
      const name = this.formatted(entry.name);
      if (entry.id === this.current?.id) {
        const presenters = entry.presenterIds.map(this.badge);
        const progress = this.progress(entry, current.agendaItemStartTime);
        return [line('Agenda item', 'Now', `Item ${this.number(entry.id)}`, presenters, name, progress)];
      }
      return [line(`${this.number(entry.id)}`, name, this.length(entry, i < this.passed, session?.isOver))];
    });
    const waiting = this.isPaused ? 'resume' : 'start';
    return { waiting: this.running ? undefined : line(`Waiting for the meeting to ${waiting}…`), rows };
  }

  /** How long an item takes, or took, if that's known. */
  length({ durationMs }, isPast, isOver) {
    if (!durationMs) return undefined;
    return `${isPast ? 'Duration' : 'Estimate'}: ${inMinutes(rounded(durationMs))}${isOver ? ', over the session’s capacity' : ''}`;
  }

  // --- The log ---

  /**
   * The log as sections, oldest first: 1 for each time that an item was
   * discussed, and 1 for whatever happened between items.
   */
  get sections() {
    const sections = [];
    const isOpen = () => sections.at(-1)?.itemId !== undefined && !sections.at(-1).finished;
    const within = () => {
      if (isOpen()) return sections.at(-1);
      if (sections.length === 0 || sections.at(-1).finished) {
        sections.push({
          gap: sections.length === 0 ? 'Before the first agenda item' : 'Between agenda items',
          events: [],
        });
      }
      return sections.at(-1);
    };
    // Each time that an item ended, and whatever its conclusion has been since.
    const conclusions = new Map();
    for (const entry of this.log) {
      const { type, id, conclusion: text, chairId, timestamp: at } = entry;
      if (type === 'agenda-item-finished') conclusions.set(id, [{ text, chairId, at }]);
      else if (type === 'conclusion-edited') conclusions.get(entry.finishedId)?.push({ text, chairId, at });
      if (type === 'agenda-item-started') {
        const { itemId, itemName: name, itemPresenterIds: presenterIds, timestamp: startedAt } = entry;
        sections.push({ itemId, presenterIds, name, startedAt, events: [] });
      } else if (type === 'agenda-item-finished') {
        Object.assign(sections.at(-1), { finished: entry, conclusions: conclusions.get(id) });
      } else if (entry.type === 'topic-discussed')
        within().events.push({ at: entry.speakers[0].startTime, turns: entry.speakers });
      else if (entry.type === 'poll-ran') {
        within().events.push({ at: entry.timestamp, poll: entry });
      } else if (entry.type === 'next-speaker-undone')
        within().events.push({ at: entry.timestamp, undoneBy: entry.chairId });
    }
    const { topicSpeakers } = this.state.current;
    if (isOpen()) {
      sections.at(-1).isLive = true;
      if (topicSpeakers.length > 0) {
        sections.at(-1).events.push({ at: topicSpeakers[0].startTime, turns: topicSpeakers, isLive: true });
      }
    }
    // What started at the same moment stays in the order that it was logged.
    for (const { events } of sections) events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    return sections;
  }

  turn(speaker, isIntroduction) {
    // "everyone else goes on seeing the typing indicator, in the card and in the Log tab", and so do they there.
    const isComposing = speaker.duration === undefined && this.state.current.speaker?.pending;
    const composing = isComposing && writing('Composing topic', this.state.current.speaker);
    // As it is for whoever was called before they had written anything.
    const said = speaker.topic === DEFAULT_TOPICS[speaker.type] ? 'not written down' : this.topic(speaker);
    return [
      isIntroduction
        ? 'Introduction'
        : [`${speaker.type === 'topic' ? 'Topic' : ENTRY_TYPES[speaker.type]}:`, composing || said],
      this.badge(speaker.userId),
      this.supporters(speaker, null),
      speaker.duration === undefined ? this.since(speaker.startTime) : lasting(speaker.duration),
    ];
  }

  event({ turns, poll, undoneBy }) {
    if (undoneBy) return ['Next speaker undone by', this.badge(undoneBy)];
    if (poll) {
      return [
        poll.topic ? ['Poll:', this.formatted(poll.topic)] : 'Poll',
        `${poll.totalVoters} voted · ${choicesIn(poll)}`,
        poll.requesterId && ['requested by', this.badge(poll.requesterId)],
        poll.results.map(({ emoji, label, count }) => `${emoji} ${label} ${count} vote${count === 1 ? '' : 's'}`),
      ];
    }
    return turns.map((speaker, i) => this.turn(speaker, i === 0 && speaker.topic.startsWith('Introducing: ')));
  }

  /** What the page says once the server has been deployed since it was loaded. */
  get banner() {
    if (!this.isOutdated) return undefined;
    const says = /^A new version of TCQ is available\. Reloading in \d+ ?s\b/;
    return new Matching('that there is a new version, and when it will reload', (text) => says.test(text ?? ''));
  }

  get logTab() {
    if (this.log.length === 0) {
      return { log: [], 'log ends': 'The Log is empty. It fills in as the meeting goes on.' };
    }
    const { agenda } = this.state;
    const sessionOf = (itemId) => {
      const index = agenda.findIndex(({ id }) => id === itemId);
      if (index === -1) return undefined;
      return agenda.slice(0, index).findLast(({ kind }) => kind === 'session') ?? BEFORE_SESSIONS;
    };
    const hasSessions = agenda.some(({ kind }) => kind === 'session');
    let place;
    const placed = this.sections.map((section) => ({
      ...section,
      place: (place = sessionOf(section.itemId) ?? place),
    }));
    // Anything from before there was a place to put it goes with what followed.
    const firstPlace = placed.find((section) => section.place)?.place;
    const parts = [];
    let heading;
    // "While the meeting goes on, the sections are listed in reverse chronological order […] Once it has concluded,
    // they are listed in chronological order."
    const isOver = concluded(this.state);
    // "Once the headings' times fall on more than 1 day, in the viewer's time zone, each gives the date too".
    const times = this.sections.flatMap(({ startedAt, finished }) => [startedAt, finished?.timestamp]);
    const withDates = new Set(times.filter(Boolean).map(this.dayOf)).size > 1;
    for (const section of isOver ? placed : placed.toReversed()) {
      const under = section.place ?? firstPlace;
      // 2 sessions may have the same name.
      if (hasSessions && under !== heading) parts.push({ says: line(this.formatted(under?.name)), ...PLAIN });
      heading = under;
      parts.push(this.section(section, this.expanded[parts.length], withDates));
    }
    const started = this.log.find(({ type }) => type === 'meeting-started');
    const last = this.log.findLast(({ type }) => type === 'agenda-item-finished');
    return {
      log: parts,
      'log notice': isOver
        ? line('This meeting has concluded.', started && last && this.ranFrom(started, last), this.deletedOn)
        : undefined,
      'log ends':
        started && !isOver
          ? new Matching(`Meeting started at ${this.timeOfDay(started.timestamp)} on …`, (actual) =>
              actual?.startsWith(`Meeting started at ${this.timeOfDay(started.timestamp)} on `),
            )
          : undefined,
    };
  }

  /** When the meeting ran, by the entries of the log that say when it `started` and when its `last` item finished. */
  ranFrom(started, last) {
    const [from, to] = [started, last].map(({ timestamp }) => Date.parse(timestamp));
    return this.dayOf(from) === this.dayOf(to)
      ? `It ran on ${this.longDate(from)}, from ${this.timeOfDay(from)} to ${this.timeOfDay(to)}.`
      : `It ran from ${this.timeOfDay(from)} on ${this.longDate(from)}, to ${this.timeOfDay(to)} on ${this.longDate(to)}.`;
  }

  /**
   * The day on which the meeting will be deleted: "worked out from the last change
   * to the meeting, so a change made after it has concluded, such as correcting a
   * conclusion, moves the date for everyone at once".
   */
  get deletedOn() {
    const last = this.lastActivity ?? this.state.operational.lastActivityTime;
    return `It will be deleted on ${this.longDate(Date.parse(last) + KEPT_FOR_MS)}.`;
  }

  /**
   * What is said of a conclusion, given every one that the item has had: the
   * latest, "Who changed it last", and, once it `isExpanded`, "What it said
   * before". `controls` are the buttons for showing it and, for whoever `mayEdit`
   * it, for changing it. The item `ended` when its first version was written.
   */
  conclusion(versions, isExpanded, mayEdit, ended = versions[0].at) {
    // Each earlier version gives "the time, and the date too if it was written on a different day from the one the item
    // ended on".
    const when = (at) => (this.dayOf(at) === this.dayOf(ended) ? this.timeOfDay(at) : this.dateAndTime(at));
    const latest = versions.at(-1);
    const earlier = versions.slice(0, -1).filter(({ text }) => text);
    const change = latest.text ? (earlier.length > 0 ? 'Corrected by' : 'Added by') : 'Conclusion removed by';
    const what = earlier.length === 1 ? 'original' : 'earlier versions';
    return {
      says: [
        latest.text && ['Conclusion:', this.formatted(latest.text)],
        versions.length > 1 && [change, this.name(latest.chairId)],
        isExpanded &&
          earlier.map(({ text, chairId, at }) => [this.formatted(text), `${this.name(chairId)}, ${when(at)}`]),
      ],
      controls: this.layout.isPresenting
        ? []
        : [
            earlier.length > 0 && `${isExpanded ? 'Hide' : 'Show'} ${what}`,
            mayEdit && (latest.text ? 'Edit conclusion' : 'Add conclusion'),
          ].filter(Boolean),
    };
  }

  /**
   * A section of the Log, with what of it is `expanded`, and its times `withDate`
   * if the Log spans days. "An item that ended on a later day than it started has
   * the date of each."
   */
  section({ gap, itemId, presenterIds, name, startedAt, finished, conclusions, isLive, events }, expanded, withDate) {
    const { isExpanded = false, isQueueOpen = false } = expanded ?? {};
    const number = this.number(itemId);
    // This timer ticks every 15 s, on the second.
    const soFar = Array.from({ length: 17 }, (_, late) => lasting(this.now - Date.parse(startedAt) - late * 1000));
    const start = withDate ? this.dateAndTime(startedAt) : this.timeOfDay(startedAt);
    const endOf = (at) => (this.dayOf(at) === this.dayOf(startedAt) ? this.timeOfDay(at) : this.dateAndTime(at));
    // One with no end may have lost it: what happened to the log itself is the engine's to report.
    const times =
      gap || !(isLive || finished)
        ? WHENEVER
        : isLive
          ? [`${start}–now ·`, anyOf(...soFar)]
          : `${start}–${endOf(finished.timestamp)} · ${lasting(finished.duration)}`;
    const mayEdit = mayCorrect(this.state, this.viewer, { itemId, itemPresenterIds: presenterIds });
    const conclusion = conclusions && this.conclusion(conclusions, isExpanded, mayEdit, finished?.timestamp);
    const left = finished?.remainingQueue;
    // "Restore queue is disabled, saying why, while no agenda item is current."
    const restore = this.running ? 'Restore queue' : 'Restore queue, disabled';
    const hasButtons = isQueueOpen && left && this.isChair && !this.layout.isPresenting;
    const part = {
      ...PLAIN,
      isExpanded,
      isQueueOpen: isQueueOpen && left !== undefined,
      controls: [...(conclusion?.controls ?? []), ...(hasButtons ? ['Copy queue', restore] : [])],
      says: line(
        gap ?? [number > 0 && `Item ${number}`, this.formatted(name)],
        isLive && 'Now',
        times,
        conclusion?.says,
        events.map((event) => this.event(event)),
        left && ['Remaining queue', isQueueOpen && left],
      ),
      left,
    };
    if (conclusions && mayEdit) this.correctable.add(part);
    return part;
  }
}
