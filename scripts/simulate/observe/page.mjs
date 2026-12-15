// What somebody can see on a page, read in 1 pass, as structure rather than as a
// picture. Looking changes nothing: it opens nothing, and moves nothing.
//
// `look` gives 2 things:
//
//  - `shows`, what the page says of the meeting, by part. `shows.mjs` works out
//    what each part should say.
//  - `own`, what only this page has: what is open, where the focus is, what has
//    been typed, and so on. It may change only by its owner's own doing, or for
//    a reason that the PRD gives (see `footprints.mjs`).

/* global addEventListener, document, getComputedStyle, innerWidth, location, MutationObserver, Node, ResizeObserver */

import { readLayout } from './layout.mjs';

/** Runs in the page. It can use nothing from outside itself. */
function read() {
  /** Whether `element` can be seen, or what it holds, if it's laid out with no box of its own. */
  const visible = (element) => {
    if (element.checkVisibility({ visibilityProperty: true })) return true;
    const { display, visibility } = getComputedStyle(element);
    return display === 'contents' && visibility === 'visible' && visible(element.parentElement);
  };

  /**
   * Whether a button is a row of avatars, such as a queue entry's +1s. It does no more than list those it stands for
   * when it's pressed, so it's read as what it shows, as a row that can't be pressed is, rather than as a control. But
   * "in presentation mode, which has nothing to act on, pressing the avatars does nothing", so there it's a control that
   * shouldn't be.
   */
  const listsPeople = (button) =>
    !isPresenting && button.parentElement?.matches('[role=group][aria-label]') && button.hasAttribute('aria-expanded');

  /** What an element says to somebody who has it read out, with hidden text, fields, and any buttons in it left out. */
  function say(element, withButtons = false) {
    if (!element) return undefined;
    const parts = [];
    const visit = (node) => {
      if (node.nodeType === Node.TEXT_NODE) parts.push(node.data);
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.getAttribute('aria-hidden') === 'true' || !visible(node)) return;
      const isButton = node.tagName === 'BUTTON' && !withButtons && !listsPeople(node);
      if (node !== element && (isButton || node.tagName === 'DIALOG')) return;
      // What is typed in a field isn't what it has inside it, and what comes up beside a control for a moment, such as
      // why it can't be used or that something has been copied, isn't part of what it's in.
      if (node !== element && node.matches('textarea, [popover=manual]')) return;
      if (node.tagName === 'IMG') parts.push(node.alt);
      else if (node.tagName === 'SPAN' && node.ariaLabel && !['group', 'button'].includes(node.role))
        parts.push(node.ariaLabel);
      else for (const child of node.childNodes) visit(child);
    };
    visit(element);
    // Some drag handles have a glyph for an icon. What keeps right-to-left text apart from what is around it can't be
    // seen, and is for `readLayout` to check.
    return parts
      .join(' ')
      .replace('⠿', '')
      .replace(/[\u2068\u2069]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  const named = (control) =>
    say(document.getElementById(control.getAttribute('aria-labelledby'))) || (control.ariaLabel ?? say(control));
  const isDisabled = (control) => control.disabled || control.ariaDisabled === 'true';
  const controls = (element) =>
    element?.checkVisibility() &&
    [...element.querySelectorAll('button, [role=button]')]
      .filter((button) => visible(button) && !button.closest('[role=menu]') && !listsPeople(button))
      .map((button) => `${named(button)}${isDisabled(button) ? ', disabled' : ''}`);
  // A tab that is being presented may have more out of sight, behind what the room sees.
  const region = (heading) => {
    const section = document.getElementById(heading)?.closest('section');
    return section && visible(section) ? say(section) : undefined;
  };
  const list = (selector, within = document) => [...within.querySelectorAll(selector)].filter(visible);

  const panel = document.querySelector('[role=tabpanel]:not([hidden])');
  const tab = panel?.ariaLabel;
  const nav = document.querySelector('nav[aria-label="Main navigation"]');
  const dock = document.querySelector('section[aria-label="Chair controls"]') ?? undefined;
  const entryTypes = document.querySelector('section[aria-label="Queue entry types"]');
  const poll = document.querySelector(':is(dialog[open], section)[aria-label="Active poll"]');
  // It stays for a while once it has closed, to say how it ended.
  const closedPoll = document.querySelector(':is(dialog[open], section)[aria-label="Closed poll"]');
  // A card on the Queue tab, and lines above the others. What is over the top of the queue only repeats the card.
  const pointsOfOrder = list('[data-points-of-order], section[aria-label^="Point"]')[0];
  const strip = document.querySelector('[data-speaker-strip]');
  const manage = document.querySelector('dialog[open][aria-label="Chairs"]');
  const beside = document.getElementById('agenda-beside-heading')?.closest('aside');

  const importing = document.querySelector('dialog[open][aria-label="Import agenda"]');

  const banner = document.querySelector('.tcq-stale-banner');

  const isPresenting = nav === null;
  // The word that the status starts with is in an element of its own.
  const status = list('[role=status]').find((one) => /^(Live|Disconnected|Connecting…)$/.test(one.textContent.trim()));

  const isDialog = (element) => element.tagName === 'DIALOG';

  /** The forms for something new on the agenda. */
  const FOR_NEW = ':is([aria-label="Add agenda item"], [aria-label="Add session"])';
  /** Whether a row of the agenda is the line that says since when the meeting has been paused. */
  const isPauseLine = (row) => row.querySelector(':scope > span > time') !== null;
  /**
   * Whether a row of the agenda is for something on it, rather than a form for
   * something new, which phones have elsewhere and hide the row of.
   */
  const isEntry = (row) =>
    !row.hidden && row.ariaLabel !== 'Over capacity' && !isPauseLine(row) && !row.querySelector(FOR_NEW);

  const shows = {
    banner: say(banner, true),
    title: say(nav?.querySelector('a[href="/"]')?.parentElement, true),
    'browser tab': {
      title: document.title,
      icon: document.querySelector('link[rel~="icon"]')?.getAttribute('href'),
    },
    status: say(status?.parentElement),
    dock: controls(dock) ?? undefined,
    // With nothing to say, it's there even so.
    'next speaker':
      say(document.getElementById(dock?.querySelector('[aria-describedby]')?.getAttribute('aria-describedby'))) ||
      undefined,
    // What stands in for the Queue tab's card on the others.
    'speaker line': strip ? { says: say(strip), name: strip.ariaLabel } : undefined,
    'entry types': controls(entryTypes) || undefined,
    notice: say(entryTypes?.querySelector('p')),
    menus: list('[role=menu]').map((menu) => {
      const row = menu.closest('ol[aria-label="Agenda items"] > li');
      const rows = [...(row?.parentElement.children ?? [])];
      return {
        // The app's own menu has no name of its own, and is known by its button's.
        name: menu.ariaLabel ?? 'Open menu',
        entryId: menu.closest('[data-queue-item]')?.dataset.queueItem,
        place: row ? rows.filter(isEntry).indexOf(row) : undefined,
        items: [...menu.querySelectorAll('[role^=menuitem]')].map(
          (item) => `${say(item)}${isDisabled(item) ? ', disabled' : ''}`,
        ),
      };
    }),
    'poll bar': say(document.querySelector('section[aria-label="Poll"] p')),
    poll: poll
      ? {
          as: isDialog(poll) ? 'a dialog' : 'a card',
          heading: say(poll.querySelector('h2')),
          voted: say(poll.querySelector('p:not([role=status])')),
          options: [...poll.querySelectorAll('[role=group] button')].map(
            (option) => `${option.ariaPressed === 'true' ? '✓ ' : ''}${option.ariaLabel}`,
          ),
        }
      : undefined,
    'closed poll': closedPoll
      ? {
          as: isDialog(closedPoll) ? 'a dialog' : 'a card',
          heading: say(closedPoll.querySelector('h2')),
          voted: say(closedPoll.querySelector('p:not([role=status])')),
          options: [...closedPoll.querySelectorAll('[role=listitem]')].map((option) => say(option)),
          link: say(closedPoll.querySelector('a')),
        }
      : undefined,
    'points of order': pointsOfOrder
      ? {
          heading: pointsOfOrder.ariaLabel ?? say(pointsOfOrder.querySelector('h2')),
          rows: [...pointsOfOrder.querySelectorAll('li')].map((row) => ({
            says: say(row),
            controls: controls(row),
            isEdited: row.querySelector('textarea') !== null,
          })),
        }
      : undefined,
    // Only for whoever has the page read out.
    'point of order status': say(document.querySelector('[data-point-of-order-status]')),
    manage: manage
      ? // Suggestions of whom to add are in a list as well.
        [...manage.querySelectorAll('ul:not([role=listbox]) > li')].map((row) => ({
          says: say(row),
          controls: controls(row),
        }))
      : undefined,
    'import agenda': importing
      ? {
          summary: say(importing.querySelector('p')),
          rows: [...importing.querySelectorAll('fieldset label')].map(
            (row) => `${row.querySelector('input').checked ? '✓ ' : ''}${say(row)}`,
          ),
          add: controls(importing).at(-1),
        }
      : undefined,
    'asks to delete': say(document.querySelector('dialog[open][aria-label="Delete queue entry"] p')),
    'asks to delete from the agenda': say(
      document.querySelector('dialog[open]:is([aria-label="Delete agenda item"], [aria-label="Delete session"]) p'),
    ),
    'saves a queue': say(
      list('dialog[open][aria-label$="saved queue"] p').find((one) => /^This becomes/.test(one.textContent)),
    ),
  };

  if (tab === 'Queue') {
    // What stands in for the cards stays in the page, though nobody sees it, while the meeting is presented.
    const [overlay] = list('[data-points-of-order-overlay]', panel);
    const [strip] = list('[data-now-strip]', panel);
    const rows = list('ol[aria-label="Queued speakers"] > li', panel);
    const heading = document.getElementById('queue-heading');
    const isPresented = rows.some((row) => row.hasAttribute('data-presented-row'));
    Object.assign(shows, {
      'agenda item': beside ? undefined : region('agenda-item-heading'),
      state: region('meeting-status-heading'),
      speaking: region('speaking-heading'),
      'turn controls': controls(document.getElementById('speaking-heading')?.closest('section')) || undefined,
      topic: region('topic-heading'),
      'up next': region('up-next-heading'),
      // Presentation mode has nothing beside it.
      'queue heading': say(isPresenting ? heading : heading?.parentElement),
      'queue is empty': list('p', panel).some((one) => one.textContent === 'The queue is empty.') || undefined,
      // What a group is headed isn't read out, so it's taken as it's written.
      groups: rows.filter((row) => row.dataset.queueGroup).map((row) => row.textContent.replace(/\s+/g, ' ').trim()),
      queue: rows
        .filter((row) => !row.dataset.queueGroup)
        .map((row) => ({
          id: row.dataset.queueItem,
          says: say(row),
          controls: controls(row),
          isPresented: isPresented || undefined,
          supported: row.querySelector('button[aria-pressed]')?.ariaPressed ?? undefined,
          isEdited: row.querySelector('textarea') !== null,
          // Picked up, to be put down somewhere else.
          isHeld: row.querySelector('[role=button][aria-pressed=true]') ? true : undefined,
        })),
      requests: list('[aria-labelledby="poll-requests-heading"] li', panel).map((row) => ({
        says: say(row),
        controls: controls(row),
      })),
      // Only a presented queue leaves any out.
      more: list('span', panel).find((one) => /^\+ \d+ more$/.test(one.textContent))?.textContent,
      // What stands in for the cards once they have scrolled away is hidden from whoever has the page read out, but
      // what it's made of isn't.
      'now strip': say(strip?.firstElementChild),
      'lines over the queue': overlay
        ? [...overlay.children].map((row) => ({ says: say(row), controls: controls(row) }))
        : undefined,
      'agenda beside': beside
        ? {
            waiting: say(list('p', beside).find((one) => /^Waiting for/.test(one.textContent))),
            rows: list('ol > li', beside).map((row) => say(row)),
          }
        : undefined,
    });
  }
  if (tab === 'Agenda') {
    const section = (name) => {
      const [element] = list(`section[aria-label="Agenda ${name}"]`, panel);
      return { says: say(element), isEdited: element?.querySelector('textarea') ? true : undefined };
    };
    // A form takes the place of whatever opened it, and an empty agenda has other ways to start.
    const [rows] = list('ol[aria-label="Agenda items"]', panel);
    const isPlain =
      [...(rows?.children ?? [])].some(isEntry) && list('input:not([type=file]), textarea', panel).length === 0;
    const [contents] = list('nav[aria-label="Contents"]', panel);
    Object.assign(shows, {
      'sessions list': contents ? list('a', contents).map((link) => say(link)) : undefined,
      // It has the connection's status at its other end.
      'bottom line': isPresenting
        ? say(list('span', panel).find((one) => !one.contains(status) && one.parentElement.contains(status)))
        : undefined,
      'agenda controls': isPlain
        ? [...panel.querySelectorAll('button')]
            .filter(
              (button) =>
                visible(button) &&
                !button.closest('ol[aria-label="Agenda items"], [role=menu], dialog') &&
                !listsPeople(button),
            )
            .map((button) => `${named(button)}${isDisabled(button) ? ', disabled' : ''}`)
        : undefined,
      chairs: say(list('section[aria-label="Meeting chairs"] [role=group]', panel)[0]),
      prologue: section('prologue'),
      epilogue: section('epilogue'),
      agenda: list('ol[aria-label="Agenda items"] > li', panel).map((row) => ({
        says: say(row),
        isNew: row.querySelector(FOR_NEW) !== null,
        isEdited: row.querySelector('input') !== null,
        controls: controls(row),
      })),
    });
  }
  if (tab === 'Log') {
    // The dialog that lists its contents has a heading too, which isn't one of the Log's own.
    const parts = list('h2, [data-contents-section]', panel).filter((part) => !part.closest('dialog'));
    shows.log = parts.map((part) => ({
      says: say(part),
      controls: controls(part),
      // What a conclusion used to say is there for whoever asks.
      isExpanded: part.querySelector('button[aria-expanded=true]') !== null,
      // Nor does what an item left in the queue.
      isQueueOpen: part.querySelector('details')?.open ?? false,
      isEdited: part.querySelector('form') !== null,
      left: part.querySelector('details pre')?.textContent,
    }));
    const around = list('p', panel).filter((one) => !one.closest('[data-contents-section]'));
    // A meeting that has concluded says so above the log, and otherwise the last line says when it started. What heads
    // each session is a line of its own as well.
    const lineAs = (pattern) => say(around.findLast((one) => pattern.test(one.textContent)));
    shows['log notice'] = lineAs(/^This meeting has concluded/);
    shows['log ends'] = lineAs(/^(Meeting started|The Log is empty)/);
  }

  const focus = document.activeElement;
  const describe = (element) => {
    if (!element || element === document.body) return undefined;
    // A group that is named only by its label, as a row of a dialog's summary is, says less than what holds it.
    const parts = '[data-queue-item], dialog, [role=menu], [role=tabpanel], nav, [role=group][aria-label], section';
    const isCardOf = (part) => part?.getAttribute('aria-labelledby') === 'speaking-heading';
    const isNamed = (part) =>
      isCardOf(part) || part === pointsOfOrder || Boolean(part.dataset.queueItem ?? (part.ariaLabel || part.id));
    let within = element.closest(parts);
    // Nor does a section that is named only by its heading, unless it's one of those below.
    while (within && !isNamed(within)) within = within.parentElement.closest(parts);
    const isCard = isCardOf(within);
    const nameOf = () => {
      if (isCard) return 'the card';
      // Wherever they are listed, and however many there are.
      if (within === pointsOfOrder) return 'the points of order';
      return within.dataset.queueItem ?? within.ariaLabel ?? within.id;
    };
    const where = within && within !== element && nameOf();
    // What names the list of what comes next depends on what is chosen in it.
    const isNext = element.matches('[aria-label="Confirm agenda advancement"] select');
    const what =
      (isNext ? 'what comes next' : element.ariaLabel) ??
      element.labels?.[0]?.textContent.trim() ??
      element.placeholder ??
      say(element)?.slice(0, 60);
    return `${element.role ?? element.tagName.toLowerCase()} “${what}”${where ? ` in ${where}` : ''}`;
  };

  // Its name may change while it has the focus, so whether it is the same as at
  // the last look is asked of the page itself.
  const remembered = Symbol.for('simulation.focus');
  const hadFocus = globalThis[remembered];
  const hasSameFocus = hadFocus === focus;
  globalThis[remembered] = focus;
  /** Whether what had the focus at the last look is still there to have it, with no dialog in front of it. */
  // Of several, the one in front is the one that has the focus, if any does.
  const modals = [...document.querySelectorAll('dialog:modal')];
  const modal = modals.find((one) => one.contains(focus)) ?? modals.at(-1);
  const couldKeepFocus =
    hadFocus?.isConnected === true &&
    hadFocus !== document.body &&
    visible(hadFocus) &&
    !hadFocus.matches(':disabled') &&
    // A dialog's title can have it only while the dialog opens on that.
    (hadFocus.tabIndex >= 0 || hadFocus.hasAttribute('tabindex')) &&
    (!modal || modal.contains(hadFocus));

  // Where something is scrolled to changes by itself as what is above its view
  // does. It has been scrolled if nothing that was in view is where it was.
  // "The order of the sections changes for everyone as the meeting concludes, and
  // changes back if a chair resumes it", so then, they all pass each other.
  const isOldestFirst = shows['log notice'] !== undefined;
  const roomIn = (scroller) => scroller.scrollHeight - scroller.clientHeight;
  const isAtEnd = (scroller, within = 1) => roomIn(scroller) - scroller.scrollTop <= within;
  // What gets shorter, or a window that gets taller, may leave it with nowhere further to go, or with less than a line.
  const isPushedUp = (scroller, last) => isAtEnd(scroller, 12) && (last.isForced || roomIn(scroller) < last.room);
  /** Add up how far the top edge of `scroller` has moved up the screen since the `last` look, and how far down. */
  const followEdge = (scroller, last) => {
    const edge = scroller.getBoundingClientRect().top;
    last.up += Math.max(0, last.edge - edge);
    last.down += Math.max(0, edge - last.edge);
    last.edge = edge;
  };
  const watch = (all) => {
    // It may have more room again by the next look, or more and then less.
    const note = ({ target }) => {
      const last = all.get(target);
      if (!last) return;
      if (isPushedUp(target, last)) last.isForced = true;
      else last.room = Math.max(last.room, roomIn(target));
    };
    addEventListener('scroll', note, { capture: true, passive: true });
    // Lines above a tab may go and come back by the next look, or come and go.
    new MutationObserver((changes) => {
      for (const [scroller, last] of all) {
        if (scroller.isConnected && changes.some(({ target }) => !scroller.contains(target)))
          followEdge(scroller, last);
      }
    }).observe(document.body, { childList: true, subtree: true });
    // So may a scroller have been shorter than it is at either.
    all.sizes = new ResizeObserver((changes) => {
      for (const { target } of changes) {
        const last = all.get(target);
        if (last) last.least = Math.min(last.least, target.clientHeight);
      }
    });
    return all;
  };
  /** What somebody has the focus on while they are writing, or moving something with the keyboard. */
  const BUSY = 'input, textarea, [aria-roledescription][aria-pressed=true]';
  const places = (globalThis[Symbol.for('simulation.places')] ??= watch(new Map()));
  const scrollers = '[data-tab-scroller], [role=group]:is([aria-label="Agenda items"], [aria-label="Agenda"])';
  // What heads the section of the Log whose conclusion is being written in the sheet, which covers the Log.
  const writtenAbout = document.getElementById(
    document.querySelector('dialog[open] [data-section-heading]')?.dataset.sectionHeading,
  );
  const scrolled = list(scrollers).map((scroller) => {
    const edge = scroller.getBoundingClientRect().top;
    const offsetOf = (element) => Math.round(element.getBoundingClientRect().top - edge);
    const endOf = (element) => Math.round(element.getBoundingClientRect().bottom - edge);
    // Where something is by now that was in view, which is noted with how that was measured.
    const movedTo = ([one, , measure = offsetOf]) => measure(one);
    const top = Math.round(scroller.scrollTop);
    const last = places.get(scroller);
    // The browser puts back what it had to move for that as soon as there is room again, however long that takes, unless
    // it has been scrolled since.
    // One that is at its end when it's first looked at may have been moved there before.
    const isForced = last
      ? isPushedUp(scroller, last) || (last.isForced === true && last.top === top)
      : top > 0 && isAtEnd(scroller);
    // "While the top of the list is in view, it stays in view, so that what is added there can be seen." Once it has been
    // scrolled away, whatever is added above should leave the rest where it is.
    const start = scroller.querySelector(
      ':is(ol[aria-label="Agenda items"], ol[aria-label="Queued speakers"], [data-contents-section])',
    );
    const isPastStart = start !== null && visible(start) && offsetOf(start) < 0;
    const isTurned = tab === 'Log' && last?.isOldestFirst !== isOldestFirst;
    // "While the top of the Log is in view, it stays in view", whichever section comes first by then.
    const staysAtStart = isTurned && last?.isPastStart === false && !isPastStart;
    let left =
      last && !staysAtStart && (last.top !== top || last.isPastStart) && !isAtEnd(scroller) && !last.isForced
        ? last.inView.filter(([one]) => one.isConnected && visible(one))
        : [];
    // What heads a group of rows is wherever the group is, so once every row is gone, as a queue is when another takes its
    // place, it says nothing.
    if (left.every(([one]) => one.matches('[data-list-divider]'))) left = [];
    // Whoever is writing in a row, or has picked it up to move it, has their eyes on that, so it stays where it is even if
    // it's the one that is moved, unless they have scrolled the field or the handle away. But "while the top of the list
    // is in view, it stays in view", so what comes before the row may then move it.
    const isBusy = last?.focusInView === focus && focus?.matches(BUSY);
    const busyWith = last?.isPastStart && isBusy && left.find(([one]) => one.matches('li') && one.contains(focus));
    if (busyWith) left = [busyWith];
    // As the sections turn round, somebody keeps the one "that they are reading, or whose conclusion they are writing".
    if (isTurned && left.length > 0 && last.about && last.about[0] === writtenAbout) left = [last.about];
    // What has itself been moved past the others says nothing about where they are.
    const passes = (one) => left.filter((other) => (one[1] - other[1]) * (movedTo(one) - movedTo(other)) < 0).length;
    // Of 2 that have only passed each other, either may have been moved.
    const moveOf = (one) => Math.abs(movedTo(one) - one[1]);
    const inOrder = () => left.toSorted((x, y) => passes(y) - passes(x) || moveOf(y) - moveOf(x));
    for (let most; !isTurned && (most = inOrder()[0]) && passes(most) > 0;) {
      left = left.filter((one) => one !== most);
    }
    // Lines above the tab come and go. Each time, what is in view may keep its place in the tab, or on the screen, or end
    // up anywhere between the two.
    if (last) followEdge(scroller, last);
    const beyond = (move) => {
      // At its very top, it has nowhere to go to make up for what has gone from above.
      if (top <= 0 && move < 0) return 0;
      const [low, high] = [-last.down, last.up];
      return move < low ? move - low : move > high ? move - high : 0;
    };
    const moves = left.map((one) => beyond(movedTo(one) - one[1])).sort((x, y) => Math.abs(x) - Math.abs(y));
    // What changes height between 2 things has to move at least 1 of them, and may move each a part of the way, as the
    // card at the top of the Queue tab does with what is above and below whoever is speaking.
    const isSplit = moves.some((move) => move < 0) && moves.some((move) => move > 0);
    // Nobody can see what is under the lines that stand in for the cards at the top of a tab. They are pinned over the tab
    // rather than in it, and the browser holds on to something below them.
    const isTab = scroller.matches('[data-tab-scroller]');
    const pinned = isTab ? list('[data-now-strip], [data-points-of-order-overlay]') : [];
    const shownFrom = Math.max(0, ...pinned.map((one) => Math.round(one.getBoundingClientRect().bottom - edge)));
    const isInView = (one) => offsetOf(one) + one.offsetHeight > shownFrom && offsetOf(one) < scroller.clientHeight;
    // The browser may hold on to what is only partly in view, at the top. In the Log, that can be what heads a section,
    // with its conclusion then added between that and the first topic. It can also be the card that says what is happening
    // now, which changes height under whatever is at the top of it, or the top of a list.
    const inView = list('li, h2, p, input, [data-now-card], section[data-contents-section] > :first-child', scroller)
      .concat(start && visible(start) && offsetOf(start) >= 0 ? [start] : [])
      // A contents list beside it scrolls by itself, and stays in view as the rest scrolls.
      .filter((one) => !one.closest('nav[aria-label="Contents"]'))
      .filter(isInView)
      .map((one) => [one, offsetOf(one)]);
    // The end of a section may be all of it that is in view, and what comes after it may then make room for a heading.
    const isEndInView = (one) => endOf(one) > shownFrom && endOf(one) < scroller.clientHeight;
    const ends = list('section[data-contents-section]', scroller).filter(isEndInView);
    inView.push(...ends.map((one) => [one, endOf(one), endOf]));
    const focusInView = focus && scroller.contains(focus) && isInView(focus) ? focus : undefined;
    const about = scroller.contains(writtenAbout) ? [writtenAbout, offsetOf(writtenAbout)] : undefined;
    const room = roomIn(scroller);
    const height = scroller.clientHeight;
    const least = Math.min(height, last?.least ?? height);
    places.set(scroller, {
      ...{ top, edge, up: 0, down: 0, room, least: height },
      ...{ isPastStart, inView, focusInView, about, isForced, isOldestFirst },
    });
    places.sizes.observe(scroller);
    return { name: scroller.ariaLabel ?? 'the tab', top, least, jumpedBy: isSplit ? 0 : (moves[0] ?? 0) };
  });
  // Where what the room sees of the agenda is scrolled to, less what fades out at the bottom.
  const [presented] = isPresenting ? list('[role=group][aria-label="Agenda"]') : [];
  const edges = presented?.getBoundingClientRect();
  // Which of the sections that a list of contents links to it marks, and where they are.
  const [contents] = panel ? list('nav[aria-label="Contents"]', panel) : [];
  const scroller = panel && list('[data-tab-scroller]', panel)[0];
  const sections = new Map();
  if (contents && scroller) {
    const { top: edge } = scroller.getBoundingClientRect();
    for (const element of panel.querySelectorAll('[data-contents-section]')) {
      const { top, bottom } = element.getBoundingClientRect();
      const id = element.dataset.contentsSection;
      sections.set(id, { id, top: sections.get(id)?.top ?? top - edge, bottom: bottom - edge });
    }
  }
  // Where the current item is in the agenda beside the queue, which fades out at the bottom.
  const [besideList] = beside ? list('[role=group]', beside) : [];
  const current = besideList?.querySelector('[aria-current=true]')?.getBoundingClientRect();
  const { top: listTop } = besideList?.getBoundingClientRect() ?? {};
  const menu = list('[role=menu]')[0];
  const menuRow = menu?.closest('ol[aria-label="Agenda items"] > li');

  return {
    shows,
    diary: globalThis[Symbol.for('simulation.diary')],
    // Each is only to be read once.
    notified: globalThis[Symbol.for('simulation.notifications')](),
    own: {
      hasSameFocus,
      couldKeepFocus,
      // It shows when it came from the keyboard, and in a field always.
      isFocusVisible: focus?.matches(':focus-visible') ?? false,
      isFocusInDialog: Boolean(focus?.closest('dialog')),
      // Rather than on a part of the page, which somebody is left at when there is nothing else to take it.
      isFocusOnControl: focus?.matches('a, button, input, select, textarea, [role=button], [role=menuitem]') ?? false,
      at: Date.now(),
      address: location.pathname + location.hash,
      tab,
      width: innerWidth,
      isPresenting,
      isPhone:
        document.querySelector('nav[aria-label="Meeting sections"]') !== null || (isPresenting && innerWidth < 640),
      /** Whether the topic of whoever is speaking is open for editing, in the card that says what it is. */
      isTurnEdited: list('[aria-labelledby=speaking-heading] textarea').length > 0,
      /** The same for the reason for their own point of order, which may have scrolled away. */
      isReasonEdited: list('textarea[aria-label^="Reason"]').length > 0,
      /** Whether the poll is in front of somebody, or has been hidden, if there is one, and how the results of one that has closed are. */
      poll: poll ? shows.poll.as : shows['poll bar'] === undefined ? undefined : 'hidden',
      closedPoll: shows['closed poll']?.as,
      /** What phones have for writing in, by its name, and what it says to whoever writes there. */
      sheet: list('dialog[open]')
        .filter((dialog) =>
          dialog.querySelector('textarea[maxlength]:is([aria-label^="Topic"], [aria-label^="Reason"])'),
        )
        .map((dialog) => ({ name: dialog.ariaLabel, says: say(dialog) }))[0],
      contents:
        sections.size > 0
          ? {
              marked: contents.querySelector('a[aria-current=location]')?.hash.slice(1),
              sections: [...sections.values()],
              height: scroller.clientHeight,
              isAtEnd: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1,
              followed: decodeURIComponent(location.hash.slice(1)),
            }
          : undefined,
      presented: edges && {
        height: edges.height - parseFloat(getComputedStyle(presented).paddingBottom),
        rows: list('ol[aria-label="Agenda items"] > li', presented)
          .map((row) => row.getBoundingClientRect())
          .map(({ top, bottom }) => ({ top: top - edges.top, bottom: bottom - edges.top })),
      },
      beside: current && {
        height: besideList.clientHeight,
        // The shortest that it has been since the last look.
        least: scrolled.find(({ name }) => name === besideList.ariaLabel).least,
        top: current.top - listTop,
        bottom: current.bottom - listTop,
      },
      isDockFolded: dock?.querySelector('button[aria-label^="Chair actions"]') ? true : false,
      // Whether the box for restoring a queue is open, which takes the place of saying that the queue is empty.
      isRestoring: tab === 'Queue' && panel.querySelector('textarea[placeholder^="New Topic: "]') !== null,
      dialogs: [...document.querySelectorAll('dialog[open]')].map(
        (dialog) => dialog.ariaLabel ?? say(dialog.querySelector('h2')),
      ),
      menus: list('[role=menu]').map((menu) => menu.ariaLabel),
      // What the 1st of them is for: an entry of the queue, by its ID, or of the agenda, by its place.
      menuEntry: menu?.closest('[data-queue-item]')?.dataset.queueItem,
      menuPlace: menuRow ? [...menuRow.parentElement.children].filter(isEntry).indexOf(menuRow) : undefined,
      focus: describe(focus),
      // What is selected in it, or where the caret is, if it's a field for text.
      selection: focus?.matches('input[type=text], textarea') ? [focus.selectionStart, focus.selectionEnd] : undefined,
      // Which of the agenda's entries are open for editing, by their places. While it's presented, there is another
      // list of them, with any form still in the one behind it.
      editedPlaces: [...document.querySelectorAll('ol[aria-label="Agenda items"]')].flatMap((agenda) =>
        [...agenda.children].filter(isEntry).flatMap((row, i) => (row.querySelector('input') ? [i] : [])),
      ),
      // Those in hidden tabs as well.
      fields: [
        ...[...document.querySelectorAll('input:not([type=file], [type=radio]), textarea, select')].map((field) => ({
          field,
          name: describe(field),
          value: field.type === 'checkbox' ? field.checked : field.value,
        })),
        // What is chosen in a list, by its name. What else the list says of it may change with the time.
        ...[...document.querySelectorAll('fieldset input[type=radio]:checked')].map((field) => ({
          field,
          name: `choice of “${field.closest('fieldset').querySelector('legend')?.textContent}” in ${field.closest('dialog')?.ariaLabel}`,
          value: say(
            ['span span > *', 'span span', 'span']
              .map((one) => field.closest('label').querySelector(one))
              .find(Boolean),
          ),
        })),
      ]
        // A dialog can still be fading out. What is ticked in an agenda that is being imported follows the meeting's
        // own agenda, so it's with what the page shows.
        .filter(({ field }) => !field.closest('dialog:is(:not([open]), [aria-label="Import agenda"])'))
        .map(({ name, value }) => ({ field: name, value })),
      // Other things open in the same way, such as a list of suggestions.
      messages: list('[popover=manual]:is([role=status], [role=alert]):popover-open:not(.tcq-reason-hint)')
        .filter((message) => message !== banner)
        // "On phones, where the editor is a dialog, the warning is in the dialog".
        .concat(list('dialog.tcq-sheet[open] [role=alert]').filter((one) => /^Another chair has/.test(one.textContent)))
        .map((message) => say(message)),
      scrolled,
      stored: { ...localStorage },
    },
  };
}

/** Runs in a page, for what it should still have once it has loaded again. */
export const readKept = () => ({
  tab: document.querySelector('[role=tablist][aria-label="Meeting views"] [role=tab][aria-selected=true]')?.textContent,
  address: location.pathname + location.hash,
  stored: { ...localStorage },
});

/** Runs in a page, for what has been typed in it and not yet sent. */
export const readTyped = () =>
  [...document.querySelectorAll('[role=tabpanel] :is(input:not([type=checkbox]), textarea)')]
    .filter(({ value }) => value !== '')
    .map(({ ariaLabel, labels, placeholder, value }) => ({
      field: ariaLabel ?? labels?.[0]?.textContent.trim() ?? placeholder,
      value,
    }));

/** Look at `page`, and at how it's laid out, while the options of the open poll, if there is one, say `options`. */
export const look = async (page, options = []) => ({
  ...(await page.evaluate(read)),
  broken: await page.evaluate(readLayout, options),
});
