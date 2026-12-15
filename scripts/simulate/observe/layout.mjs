// Rules that hold for the layout of every page, whatever it shows: nothing
// scrolls sideways, nothing lies over a control, no scrolling area has another
// inside it, and no text is cut off without saying so. What opens from a control
// opens beside it, a menu then stays where it is, and what comes and goes as a
// tab is scrolled is there when it should be. Right-to-left text runs in its own
// direction, and leaves what is around it in order.
//
// Headless Chromium hides scrollbars, so what scrolls is measured.

/* global addEventListener, document, getComputedStyle, innerHeight, innerWidth, MutationObserver, NodeFilter */

/**
 * Runs in the page, and gives each rule that is broken, with where. It can use nothing from outside itself but
 * `pollOptions`, which are what the options of the open poll say.
 */
export function readLayout(pollOptions = []) {
  /** How far out something may be, in pixels: sizes are rounded, and letters can lean out of their boxes. */
  const TOLERANCE = 2;
  /** The farthest from its button that a menu is, in pixels, with the gap that is left between them. */
  const MENU_GAP = 12;
  /** The same for a list of suggestions, whose field may have lines of what has been chosen above it. */
  const SUGGESTIONS_GAP = 80;
  /** What is docked along the bottom of the page, of which the last is only on phones. */
  const DOCKED = ['Chair controls', 'Queue entry types', 'Poll', 'Active poll', 'Closed poll', 'Meeting sections']
    .map((name) => `[aria-label="${name}"]:not(dialog)`)
    .join();
  const broken = [];
  const add = (rule, element, details) => {
    const text = (element.ariaLabel ?? element.textContent).replace(/\s+/g, ' ').trim().slice(0, 60);
    broken.push({ rule, where: `${element.role ?? element.tagName.toLowerCase()} “${text}”`, details });
  };

  const styles = new Map();
  const styleOf = (element) => {
    if (!styles.has(element)) styles.set(element, getComputedStyle(element));
    return styles.get(element);
  };
  const isShown = (element) => element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  /** What is on a layer of its own, above the page, isn't inside what its element is. */
  const isOnTop = (element) => element.matches('dialog[open], :popover-open');
  /** What contains `element` on the screen, nearest first. */
  const around = (element) => {
    const found = [];
    for (let one = element; one && !isOnTop(one);) {
      one = one.parentElement;
      if (one) found.push(one);
    }
    return found;
  };
  // Whatever is on its way somewhere isn't where it will be.
  const moving = document
    .getAnimations()
    .filter(({ playState }) => playState === 'running')
    .flatMap(({ effect }) => effect?.target ?? []);
  const isMoving = (element) => moving.some((one) => one.contains(element));

  const all = [...document.body.querySelectorAll('*')].filter((element) => isShown(element) && !isMoving(element));
  const scrolls = (element) =>
    /auto|scroll/.test(styleOf(element).overflowY) && element.scrollHeight > element.clientHeight + TOLERANCE;

  // --- Nothing scrolls sideways ---

  const root = document.documentElement;
  /** The innermost thing in `area` that reaches the farthest past its side, `right`. */
  const widest = (area, right) => {
    const reach = (element) => element.getBoundingClientRect().right;
    const past = all.filter((element) => area.contains(element) && reach(element) > right + TOLERANCE);
    const most = Math.max(...past.map(reach));
    const culprit = past.filter((element) => reach(element) > most - TOLERANCE).at(-1);
    return culprit ? `, because of ${culprit.tagName.toLowerCase()} “${culprit.textContent.trim().slice(0, 60)}”` : '';
  };
  if (root.scrollWidth > innerWidth + TOLERANCE)
    add('scrolls sideways', root, `${root.scrollWidth} > ${innerWidth}${widest(root, innerWidth)}`);
  for (const element of all) {
    // Code keeps its lines whole, and a field scrolls to what is being typed.
    if (element.matches('pre, input, textarea') || !/auto|scroll/.test(styleOf(element).overflowX)) continue;
    const { scrollWidth, clientWidth } = element;
    if (scrollWidth <= clientWidth + TOLERANCE) continue;
    const right = element.getBoundingClientRect().left + element.clientLeft + clientWidth;
    add('scrolls sideways', element, `${scrollWidth} > ${clientWidth}${widest(element, right)}`);
  }

  // --- No scrolling area has another inside it ---

  // "Only in a window too short for even 2 options does the whole poll scroll", as well as its options and its heading.
  const [options] = all.filter((one) => one.matches(':is([aria-label="Poll reactions"], [aria-label="Poll results"])'));
  const optionsArea = options && around(options).find((one) => /auto|scroll/.test(styleOf(one).overflowY));
  const isPollCramped = optionsArea?.clientHeight < 3 * options?.firstElementChild?.offsetHeight;
  for (const element of all) {
    if (element.matches('textarea') || !scrolls(element) || isOnTop(element)) continue;
    const outer = around(element).find(scrolls);
    if (!outer || (isPollCramped && outer.contains(options))) continue;
    // Something that stays put while the rest scrolls is beside it, rather than inside it, and so is what it holds,
    // such as the list in a card of contents.
    const holders = [element, ...around(element).slice(0, around(element).indexOf(outer))];
    if (holders.some((one) => styleOf(one).position === 'sticky')) continue;
    add('scrolls inside something that scrolls', element, outer.tagName.toLowerCase());
  }

  // --- Nothing lies over a control ---

  // A poll "covers part of the tab, whose content can be scrolled clear of it,
  // but never the lines above the tab that give points of order and say who is
  // speaking". The same card stays for a while once the poll has closed.
  const card = document.querySelector('section:is([aria-label="Active poll"], [aria-label="Closed poll"])');
  const lines = document.querySelectorAll('[data-speaker-strip], section[aria-label^="Point"]');
  for (const line of card && !isMoving(card) ? lines : []) {
    if (!isShown(line)) continue;
    const [{ top }, { bottom }] = [card.getBoundingClientRect(), line.getBoundingClientRect()];
    if (top < bottom - TOLERANCE) add('is covered by the poll', line, `${top} < ${bottom}`);
  }

  // "Anyone can put the running poll away with Hide", and a closed one with its ✕, to get at whatever is under it.
  const putsAway = [...(card?.querySelectorAll('button') ?? [])].find((one) =>
    /^(Hide|Close)$/.test(one.ariaLabel ?? one.textContent.trim()),
  );
  const middleOf = ({ x, y, width, height }) => [x + width / 2, y + height / 2];
  const canPutAway =
    putsAway !== undefined &&
    putsAway.contains(document.elementFromPoint(...middleOf(putsAway.getBoundingClientRect()))) &&
    !putsAway.matches(':disabled');
  const modal = [...document.querySelectorAll('dialog:modal')].at(-1);
  const held = [...document.querySelectorAll('li [role=button][aria-pressed=true]')].map((one) => one.closest('li'));
  for (const control of all.filter((element) => element.matches('button, a[href], input, select, textarea'))) {
    if (modal && !modal.contains(control)) continue;
    const { x, y, width, height } = control.getBoundingClientRect();
    if (width <= 1 || height <= 1) continue;
    const [left, top] = [x + width / 2, y + height / 2];
    const isWithin = (box) =>
      left >= box.left && left <= box.right && top >= box.top + TOLERANCE && top <= box.bottom - TOLERANCE;
    const isScrolledAway = around(control).some(
      (one) => styleOf(one).overflowY !== 'visible' && !isWithin(one.getBoundingClientRect()),
    );
    if (left < 0 || top < 0 || left > innerWidth || top > innerHeight || isScrolledAway) continue;
    const there = document.elementFromPoint(left, top);
    if (!there || control.contains(there) || there.contains(control)) continue;
    if ([...(control.labels ?? [])].some((label) => label.contains(there))) continue;
    // Somebody has picked this row up, and is moving it over the others.
    if (held.some((row) => row?.contains(there))) continue;
    // Meanwhile, "a header whose group the drop would leave empty fades out", and the rows move to where it was.
    const header = there.closest('[data-queue-item^="header:"]');
    if (held.length > 0 && header && !isShown(header)) continue;
    // Why a control can't be used is said beside it, over whatever is there, and "goes away when the user presses
    // anything else".
    if (there.closest('.tcq-reason-hint')) continue;
    // Messages are "stacked over the page content but clear of the controls docked along the bottom of the screen".
    if (there.closest('[popover=manual]:is([role=status], [role=alert])') && control.closest(DOCKED)) {
      add('is covered by a message', control, `“${there.textContent.trim().slice(0, 40)}”`);
      continue;
    }
    if (card?.contains(there)) {
      if (canPutAway) continue;
      const scroller = control.closest('[data-tab-scroller]');
      const left = scroller ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop : 0;
      const over = control.getBoundingClientRect().bottom - card.getBoundingClientRect().top;
      if (left + TOLERANCE < over) add('is covered by the poll', control, `by ${over} px, with ${left} px to scroll`);
      continue;
    }
    // A list of suggestions is placed beside the field that it's for, and never over it.
    const list = there.closest('[role=listbox]');
    if (list?.id && control.getAttribute('aria-controls') === list.id) {
      add(
        'is covered by its own suggestions',
        control,
        `by ${Math.round(control.getBoundingClientRect().bottom - list.getBoundingClientRect().top)} px`,
      );
      continue;
    }
    // A menu, a list of suggestions, or a message lies over the page for a
    // while, and what sticks to an edge has the rest scroll beneath it.
    const above = [there, ...around(there)];
    if (above.some((one) => isOnTop(one) || /sticky|fixed/.test(styleOf(one).position))) continue;
    // So does a button that floats over something that scrolls.
    const scroller = around(control).find(scrolls);
    if (scroller && !scroller.contains(there) && scroller.parentElement.contains(there)) continue;
    add('is covered', control, `by ${there.tagName.toLowerCase()} “${there.textContent.trim().slice(0, 40)}”`);
  }

  // --- What opens from a control is beside it ---

  // Where each menu and its button were as it opened. "A menu never moves while it is open, even if others change the page
  // in a way that moves its button, as whoever opened it may be about to press something in it."
  const places = (globalThis[Symbol.for('simulation.menus')] ??= (() => {
    const found = new WeakMap();
    const note = ({ target, newState }) => {
      if (target.role !== 'menu') return;
      if (newState === 'closed') found.delete(target);
      // One whose row has been moved opens again, without having closed for whoever is using it.
      else if (!found.has(target)) {
        const button = document.querySelector(`[aria-controls="${target.id}"]`);
        if (button) found.set(target, { at: button.getBoundingClientRect(), its: target.getBoundingClientRect() });
      }
    };
    addEventListener('toggle', note, { capture: true });
    return found;
  })());
  for (const control of all.filter((element) => element.hasAttribute('aria-controls'))) {
    const opened = document.getElementById(control.getAttribute('aria-controls'));
    if (!opened?.matches(':is([role=menu], [role=listbox]):popover-open') || isMoving(opened)) continue;
    const [at, its] = [control, opened].map((element) => element.getBoundingClientRect());
    const from = places.get(opened) ?? { at, its };
    // It may have been open before anybody first looked at this page.
    if (opened.role === 'menu') places.set(opened, from);
    const isAt = (was, is) => Math.abs(was.top - is.top) <= TOLERANCE && Math.abs(was.left - is.left) <= TOLERANCE;
    if (!isAt(from.its, its))
      add(
        'has moved since it opened',
        opened,
        `by ${[its.left - from.its.left, its.top - from.its.top].map(Math.round).join(' and ')} px`,
      );
    // It may have lost an item since, as when it's for an agenda item that has started, which leaves a gap below one that
    // is above its button. So what counts is where both were as it opened.
    const { at: button, its: menu } = from;
    const apart = Math.max(
      menu.top - button.bottom,
      button.top - menu.bottom,
      menu.left - button.right,
      button.left - menu.right,
    );
    const most = opened.role === 'menu' ? MENU_GAP : SUGGESTIONS_GAP;
    if (apart > most) add('is away from what opened it', opened, `by ${Math.round(apart)} px`);
    // A menu may line up with the icon of a larger button. Suggestions over their own field are for the rule above.
    else if (apart < -button.height / 2 && opened.role === 'menu')
      add('lies over what opened it', opened, `by ${Math.round(-apart)} px`);
  }

  // --- What comes and goes as a tab is scrolled ---

  const tabBar = document.querySelector('nav[aria-label="Meeting sections"]');
  const tabScroller = all.filter((element) => element.matches('[data-tab-scroller]')).at(-1);
  // Which of the tabs, if any, had the keyboard's focus as that reached it, or as the bar last came or went. One that was
  // pressed has the focus too, which browsers take for the keyboard's as soon as any key is.
  const keyboard = (globalThis[Symbol.for('simulation.tabs')] ??= (() => {
    const found = { at: undefined };
    const note = () => {
      found.at = document.querySelector('nav[aria-label="Meeting sections"] :focus-visible') ?? undefined;
    };
    addEventListener('focusin', note);
    new MutationObserver(note).observe(document, { subtree: true, attributeFilter: ['data-stowed'] });
    return found;
  })());
  const stowed = tabBar?.closest('[data-stowed]');
  if (stowed && !isMoving(tabBar)) {
    // "The tab bar slides back as soon as […] the tab's content becomes short enough to fit, or keyboard focus moves to
    // the bar […]. While it is in view, it stays for as long as it holds keyboard focus […]. Any other key press leaves
    // the bar away, even if the tab that the user last pressed still has the focus".
    if (keyboard.at && tabBar.querySelector(':focus-visible') === keyboard.at)
      add('is out of sight with the focus in it', tabBar, '');
    if (tabScroller && tabScroller.scrollTop <= 0) add('is out of sight with nothing scrolled', tabBar, '');
  }

  // "Once the card has scrolled out of view, a strip at the top of the Queue tab stands in for it", on phones, and
  // "lines like those on the other tabs stand in for" the points of order's.
  const pinned = document.querySelector('[data-now-strip], [data-points-of-order-overlay]')?.parentElement;
  const queueScroller = document
    .querySelector('[data-now-card], [data-points-of-order]')
    ?.closest('[role=tabpanel] [data-tab-scroller]');
  const STAND_INS = [
    ...(tabBar ? [['[data-now-card]', '[data-now-strip]']] : []),
    ['[data-points-of-order]', '[data-points-of-order-overlay]'],
  ];
  if (queueScroller && isShown(queueScroller)) {
    const { top: edge } = queueScroller.getBoundingClientRect();
    const lowest = pinned?.getBoundingClientRect().bottom ?? edge;
    for (const [selector, standIn] of STAND_INS) {
      const card = queueScroller.querySelector(selector);
      const other = document.querySelector(standIn);
      const { bottom = Infinity } = card?.getBoundingClientRect() ?? {};
      if (other && bottom > lowest + TOLERANCE)
        add('stands in for a card that is in view', other, `${Math.round(bottom - lowest)} px of it`);
      if (!(other && isShown(other)) && bottom <= edge - TOLERANCE)
        add('has scrolled away with nothing to stand in for it', card, `by ${Math.round(edge - bottom)} px`);
    }
  }

  // --- No text is cut off without saying so ---

  /**
   * Whether `outer` is the line of a presented card that names the current item, which is cut short while points of order
   * are up: "Presenters who don't fit beside the name are then left out", as they would be below it.
   */
  const leavesOutPresenters = (outer) =>
    Boolean(outer.closest('section')?.querySelector('#agenda-item-heading') && outer.querySelector(':scope > p'));

  const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  while (texts.nextNode()) {
    const { currentNode: text } = texts;
    const element = text.parentElement;
    // A field has the text that it started with inside it, whatever it shows now.
    if (element.closest('textarea, select')) continue;
    if (text.data.trim() === '' || !isShown(element) || isMoving(element) || element.closest('[aria-hidden=true]'))
      continue;
    range.selectNodeContents(text);
    const box = range.getBoundingClientRect();
    for (const outer of [element, ...around(element)]) {
      const style = styleOf(outer);
      if (/auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) break;
      if (!/hidden|clip/.test(`${style.overflowX} ${style.overflowY}`)) continue;
      const { left, right, top, bottom } = outer.getBoundingClientRect();
      // Text for screen readers alone is in a box of 1 pixel, and what has been put away is in one without height.
      if (right - left <= 1 || bottom - top <= 1) break;
      // An ellipsis says that there's more.
      if (style.textOverflow === 'ellipsis' || style.webkitLineClamp !== 'none') break;
      const over = Math.max(left - box.left, box.right - right, top - box.top, box.bottom - bottom);
      // Being left out isn't being cut in half.
      if (box.top >= bottom - TOLERANCE && leavesOutPresenters(outer)) break;
      if (over > TOLERANCE) {
        add('is cut off', element, `by ${Math.round(over)} px, by ${outer.tagName.toLowerCase()}`);
        break;
      }
    }
  }

  // --- Right-to-left text leaves what is around it in order ---

  // "Whatever they write in a right-to-left one, such as Arabic or Hebrew, reads in its own direction, along with any
  // digits, punctuation, and English words in it, and leaves everything around it in order." So something has to come
  // between it and the rest of its line: an element that has a direction of its own, or, in a string, the characters that
  // stand for one.
  const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
  const KEPT_APART = /\u2068[^\u2069]*\u2069/g;
  const runsOver = (text) => RIGHT_TO_LEFT.test(text.replace(KEPT_APART, ''));
  /** Whether `text` starts from the right, as its first letter says. */
  const startsRight = (text) => RIGHT_TO_LEFT.test(/\p{L}/u.exec(text)?.[0] ?? '');
  const squash = (text) => text.replace(/[\s\u2068\u2069]+/g, '');
  const INTO = 'runs from right to left into what is around it';
  const isApart = (element) => element.matches('bdi, [dir]') || styleOf(element).unicodeBidi === 'plaintext';
  /** Whether `element` is laid out in the same line as what is around it. */
  const isInLine = (element) => /^(inline|contents)$/.test(styleOf(element).display);
  /** Whether only screen readers have what is in `element`, which is in a box of 1 pixel, and isn't laid out for anybody. */
  const isUnseen = (element) =>
    [element, ...around(element)].some((one) => {
      const { width, height } = one.getBoundingClientRect();
      return !isInLine(one) && (width <= 1 || height <= 1);
    });

  texts.currentNode = document.body;
  while (texts.nextNode()) {
    const { currentNode: text } = texts;
    const element = text.parentElement;
    if (!runsOver(text.data) || element.closest('textarea, select') || !isShown(element) || isUnseen(element)) continue;
    const line = [element, ...around(element)];
    // Whatever lays out a line of its own is the last that could keep it apart.
    const within = line.slice(0, line.findIndex((one) => !isInLine(one)) + 1);
    if (!within.some(isApart)) add(INTO, element, '');
  }
  // "[…] wherever TCQ shows them, including in tooltips, notifications, and lists to choose from." Those are strings, so
  // only the characters will do, unless the string has nothing else in it. A tooltip that only gives what its element may
  // have cut short has not, and nor has one that says what an option of the poll is.
  for (const element of all.filter((one) => one.title && runsOver(one.title)))
    if (!squash(element.textContent).includes(squash(element.title)) && !pollOptions.includes(element.title))
      add(INTO, element, `in its tooltip, “${element.title}”`);
  for (const list of all.filter((one) => one.matches('select')))
    for (const option of list.options) if (runsOver(option.textContent)) add(INTO, option, 'in a list to choose from');

  // "Text that is too long for its place is cut short at its end, never at its beginning", and its end is on the side that
  // the direction of whatever cuts it says.
  for (const element of all) {
    const { textOverflow, direction } = styleOf(element);
    if (textOverflow !== 'ellipsis' || element.scrollWidth <= element.clientWidth) continue;
    const { left, right } = element.getBoundingClientRect();
    const edge = direction === 'rtl' ? left : right;
    // What somebody wrote is kept apart from the rest of the line, such as the brackets after a name. Only what the cut
    // falls in has lost anything but its end.
    const isCut = (part) => {
      const box = part.getBoundingClientRect();
      return box.left < edge - TOLERANCE && box.right > edge + TOLERANCE;
    };
    const parts = [...element.querySelectorAll('bdi, [dir]')].filter(isCut);
    const isAllOne = element.matches('input, bdi, [dir]') || element.children.length === 0;
    const says = isAllOne ? [element.value ?? element.textContent] : [];
    if ([...says, ...parts.map((part) => part.textContent)].some((text) => startsRight(text) !== (direction === 'rtl')))
      add('is cut short at its beginning', element, `as it is ${direction}`);
  }

  // "The direction of a text is that of its first letter, and a field takes that direction as the text is typed."
  for (const field of all.filter((one) => one.matches('input[type=text], textarea')))
    if (startsRight(field.value) !== (styleOf(field).direction === 'rtl'))
      add('is written in the wrong direction', field, `“${field.value.slice(0, 40)}”`);
  return broken;
}
