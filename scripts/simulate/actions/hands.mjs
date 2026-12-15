// How somebody with a browser does things: by finding a control by its role and
// name, as they would by sight, and using it with the mouse or the keyboard.

/* global document */

import { STILL_WITHIN, untilStill } from '../browserClient.mjs';

/** How long a control that's held for a moment, as after the queue's head changes, stays held. */
const COOLDOWN_MS = 2_100;

/** How long something may take to appear, in real time, once the page has been given what it's waiting for. */
const APPEARS_MS = 2_000;

/** The chance that a button is used with the keyboard, rather than the mouse. */
const BY_KEY = 0.2;

/** The chance that something short is typed key by key, rather than all at once, which is quicker to simulate. */
const BY_KEYS = 0.3;

/**
 * The chance that somebody who leaves what they are writing for a moment only
 * scrolls away from it, and that they present the meeting if they don't, rather
 * than look at another tab.
 */
const SCROLLS_AWAY = 0.3;
const PRESENTS = 0.25;

/** How many movements of the wheel it takes to scroll anywhere. */
const STROKES = 5;

/** How long somebody takes over each place that they move something by with the arrow keys. */
const PER_PLACE_MS = 250;

/**
 * How long a phone's sheet takes no notice of taps for, once it has opened, as
 * they may be the 2nd half of a double tap on whatever opened it, unless
 * something is typed.
 */
const SHEET_SETTLES_MS = 500;

/**
 * How long somebody has to have typed nothing for before shortcuts work again
 * after a field has been taken from them: they "are disabled until the user has
 * gone 2 seconds without pressing a key, presses Esc or Tab, or clicks or taps
 * something."
 */
const TYPING_PAUSE_MS = 2_000;

/** The end of a word that somebody is typing as their field goes, of which every letter but 2 is a shortcut. */
const REST_OF_WORD = 'unsaid';

/** Where somebody last typed in each page, and when, until they have done something that says that they are finished. */
const typing = new WeakMap();
/** The pages that forget it as they load something, since what loads doesn't know that a field has been taken away. */
const forgetful = new WeakSet();

/** How long a page has to give a file, or to ask for one. */
const ANSWERS_WITHIN_MS = 20_000;

/**
 * Whether `control` can't be used for now, by itself or with everything around
 * it, as while the poll requests above it have just changed. What is typed
 * still goes in then. Nobody waits for one that has gone to come back, as they
 * would with `evaluate`.
 */
const isHeld = (control) =>
  control.evaluateAll((elements) =>
    elements.some(
      (element) =>
        element.matches(':disabled') ||
        element.closest('[aria-disabled=true]') !== null ||
        (!element.matches('input:not([type=checkbox], [type=radio]), textarea') &&
          !element.closest('dialog') &&
          element.closest('[data-interaction-locked]') !== null),
    ),
  );

/** What the poll is called while it runs, and for a few seconds once it has closed. */
const POLL = ':is([aria-label="Active poll"], [aria-label="Closed poll"])';

/** What the field for an entry's topic, or for the reason for a point of order, is called. */
export const WRITTEN_IN = /^(Topic description|Reason for your Point of Order)$/;

/** A field for text that has the keyboard focus. */
const FIELD_WITH_FOCUS = ':is(textarea, input[type=text], input[type=number]):focus';

/** How the action log says what was pressed, by its name, or by a pattern for one that may change as it's reached for. */
const called = (name) => (name instanceof RegExp ? `${name}` : `“${name}”`);

/** Thrown when the page doesn't offer what somebody is looking for. */
export class NotOffered extends Error {
  name = 'NotOffered';
}

export class Hands {
  /** What was done, in order, for the action log. */
  steps = [];
  /**
   * What was last typed in each field, by what it's called, with the field. What
   * has become something other than text has a control to show for it instead,
   * and `isText` is false.
   */
  typed = new Map();

  /**
   * `between(steps)` is waited for after each of the `steps` so far, when other
   * people's changes can arrive, `pass(ms)` lets time go by, and `rest()` waits
   * for the page to have done all that it can before any does.
   */
  constructor({ page, random, between, pass, rest }) {
    Object.assign(this, { page, random, between, pass, rest });
  }

  /** The same hands on another of their owner's pages. */
  on(page) {
    const there = new Hands({ ...this, page });
    there.steps = this.steps;
    return there;
  }

  // --- Finding things ---

  button = (name, within = this.page) => within.getByRole('button', { name, exact: true });
  dialog = (name) => this.page.getByRole('dialog', { name });
  /** The poll, unless it has been hidden: a card, or in front of the page. A dialog that has been closed can still be seen fading out. */
  openPoll = () => this.page.locator(':is(dialog[open], section)[aria-label="Active poll"]');
  /** The same, or the results of one that has just closed. */
  shownPoll = () => this.page.locator(`:is(dialog[open], section)${POLL}`);
  /** The poll where it's a dialog, as on phones, so that nothing behind it can be used. */
  pollInTheWay = () => this.shownPoll().and(this.page.locator('dialog'));
  /**
   * Whether the poll is such a dialog, and in front of any other. One that opens
   * just as somebody opens a dialog of their own is behind that. The backdrop of
   * whichever is in front reaches into every corner of the page.
   */
  isPollInFront = () =>
    this.page.evaluate((poll) => {
      const front = document.elementsFromPoint(1, 1).find((element) => element.matches('dialog[open]'));
      return front?.matches(poll) ?? false;
    }, POLL);
  /** Where phones have entries and points of order written: "in a dialog along the bottom of the screen". */
  sheet = () => this.page.locator('dialog[open]').filter({ has: this.page.getByLabel(WRITTEN_IN) });
  /** The form for something on a tab, which phones have in the same place, under its `title`, and others where `inPlace` is. */
  editor = (title, inPlace) =>
    this.page.locator(`dialog.tcq-sheet[open][aria-label="${title}"] form`).or(inPlace.locator('form'));
  dock = () => this.page.getByRole('region', { name: 'Chair controls' });
  entryTypes = () => this.page.getByRole('region', { name: 'Queue entry types' });

  rowMenuOf = (id) => this.page.locator(`li[data-queue-item="${id}"]`).getByRole('button', { name: /^Actions for: / });
  openMenu = () => this.page.getByRole('menu');
  /** Presentation mode leaves nothing to navigate by. */
  /** Whether the page is presenting: it shows the meeting without its tabs. One that is still loading shows neither. */
  isPresenting = async () =>
    (await this.page.locator('[data-tab-scroller]').count()) > 0 &&
    !(await this.page.getByRole('navigation', { name: 'Main navigation' }).isVisible());
  hasAgendaBeside = () => this.page.locator('#agenda-beside-heading').isVisible();

  // --- Using them ---

  /**
   * Do something to a control, once it is there and can be used. It's `given`
   * as a locator, or as what gives one once others are done with what they do
   * meanwhile, for a control that is found by what the page shows by then.
   */
  async #use(what, given, act) {
    await this.between(this.steps);
    const control = typeof given === 'function' ? given() : given;
    await this.#typeOn();
    this.steps.push(what);
    if (!(await this.#appears(control))) throw new NotOffered(what);
    if (await isHeld(control)) {
      await this.pass(COOLDOWN_MS);
      if (await isHeld(control)) throw new NotOffered(`${what}, which is disabled`);
    }
    try {
      // A poll may have opened over it in the meantime.
      const isInPoll = await control.evaluateAll(([element], poll) => Boolean(element?.closest(`dialog${poll}`)), POLL);
      if (!isInPoll) await this.clearTheWay();
      if (!(await control.isVisible())) throw new NotOffered(`${what}, which went away`);
      await this.#bringIntoView(control);
      await this.#putAwayOver(control);
      await act(control).catch(async (error) => {
        // One may open just as they reach for the control, too.
        if (error.name !== 'TimeoutError' || isInPoll || !(await this.isPollInFront())) throw error;
        await this.clearTheWay();
        await act(control);
      });
      await this.#loaded();
    } catch (error) {
      // What somebody else did may have taken it away under their hand, or put another in its place.
      const isReplaced = /not attached/.test(error.message);
      if (!isReplaced && (error.name !== 'TimeoutError' || (await control.isVisible()))) throw error;
      throw new NotOffered(`${what}, which went away`);
    }
  }

  /**
   * Let a form that a step has opened finish loading, as people see it arrive
   * before they turn to anything else. Until then, its dialog says "Loading…",
   * and the page's own clock holds the form back for a moment once it's there.
   */
  async #loaded() {
    const loading = this.page.getByRole('dialog').getByText('Loading…', { exact: true });
    for (let waited = 0; waited < APPEARS_MS && (await loading.isVisible()); waited += APPEARS_MS / 5) {
      await this.pass(APPEARS_MS / 5);
      await this.rest();
    }
  }

  /**
   * Do something that makes the page give `event`, and give what comes with it.
   * Others may hold up `act` for as long as they like, so only the page's answer
   * to it has a limit.
   */
  async causing(event, act) {
    const given = Promise.withResolvers();
    this.page.once(event, given.resolve);
    try {
      await act();
      const late = setTimeout(() => given.reject(new Error(`The page gave no ${event}`)), ANSWERS_WITHIN_MS);
      return await given.promise.finally(() => clearTimeout(late));
    } finally {
      this.page.off(event, given.resolve);
    }
  }

  /** What was last copied in this browser. */
  clipboard = () => this.page.evaluate(() => globalThis.navigator.clipboard.readText());

  /** Wait for `what` to appear, which only has to be there. */
  async appears(what) {
    if (!(await this.#appears(what))) throw new NotOffered(`look for ${what}`);
  }

  /**
   * Whether `control` is there, or comes before long. Some of what opens is
   * held back for a moment by the page's own clock, which has to move for it.
   */
  async #appears(control) {
    for (let waited = 0; waited < APPEARS_MS; waited += APPEARS_MS / 5) {
      const there = control.waitFor({ timeout: APPEARS_MS / 5 }).then(
        () => true,
        () => false,
      );
      if (await there) return true;
      // A slow page may only now be about to show it, for which no time has to pass.
      await this.rest();
      if (await control.isVisible()) return true;
      await this.pass(300);
    }
    return false;
  }

  /**
   * Scroll to `control`, and let the page finish before it's used, as people
   * do. Otherwise, the page hears of the scrolling only after the click, which
   * closes a menu that the click opened.
   */
  async #bringIntoView(control) {
    await this.untilStill();
    // A list of suggestions is wherever its field is, which the agenda may have pushed out of sight as it grew.
    const list = await control.evaluate((element) => element.closest('[role=listbox]')?.id);
    if (list) {
      await this.page.locator(`[aria-controls="${list}"]`).scrollIntoViewIfNeeded();
      await this.untilStill();
    }
    const before = await control.boundingBox();
    await control.scrollIntoViewIfNeeded();
    // What is docked along the bottom of the page may cover it even so.
    await control.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const there = document.elementFromPoint(x + width / 2, y + height / 2);
      const isCovered = there !== null && !element.contains(there) && !there.contains(element);
      if (isCovered && !there.closest('[popover]')) element.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    if (await this.#isUnderPoll(control)) await this.hidePoll();
    const after = await control.boundingBox();
    if (before?.y !== after?.y || before?.x !== after?.x) await this.untilStill();
  }

  /** Whether the poll's card lies over `control`, as it can over whatever is in the corner. */
  #isUnderPoll = (control) =>
    control.evaluate((element, poll) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const card = document.elementFromPoint(x + width / 2, y + height / 2)?.closest(`section${poll}`);
      return Boolean(card) && !card.contains(element);
    }, POLL);

  /**
   * Put away what is in the way of `control`: a message, which would otherwise
   * stay for some seconds, or the reason that something is disabled, which
   * "goes away when the user presses anything else, moves the focus, or presses
   * Esc, which leaves open any dialog or menu that the control is in".
   */
  async #putAwayOver(control) {
    const over = await control.evaluate((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      const found = document.elementFromPoint(x + width / 2, y + height / 2)?.closest('[popover=manual]');
      if (!found || found.contains(element)) return null;
      if (found.matches('.tcq-reason-hint')) return 'reason';
      // A list of suggestions goes once its field has what it's for.
      return found.matches('[role=status], [role=alert]') ? 'message' : null;
    });
    if (over === 'message') {
      this.steps.push('dismiss the message in the way');
      await this.button('Dismiss notification').last().click();
    } else if (over === 'reason') {
      await this.escape(', as the reason that something is disabled is in the way');
    }
  }

  /** Wait for whatever is on the move to stop. */
  async untilStill() {
    await this.page.evaluate(untilStill, STILL_WITHIN);
  }

  click = (control, what) => {
    const isByKey = this.random.chance(BY_KEY);
    return this.#use(`${isByKey ? 'press Enter on' : 'click'} ${what}`, control, async (found) => {
      if (isByKey && (await found.evaluate((element) => element.matches('button, a[href]')))) {
        // That's how they get to it from whatever they were typing in.
        if (typing.has(this.page)) await this.page.keyboard.press('Tab');
        await found.press('Enter');
      } else {
        const isInSheet = await found.evaluate((element) => element.closest('dialog.tcq-sheet') !== null);
        if (isInSheet) await this.pass(SHEET_SETTLES_MS);
        await found.click();
        // A box to tick or something to choose is as much a part of a form as what they were typing in.
        if (await found.evaluateAll(([element]) => element?.matches('input') ?? false)) return;
      }
      typing.delete(this.page);
    });
  };
  doubleClick = (control, what) =>
    this.#use(`double-click ${what}`, control, async (found) => {
      await found.dblclick();
      typing.delete(this.page);
    });
  /**
   * Put `text` in a field in place of what it has: key by key now and then, as a
   * key that does something elsewhere on the page should only be typed here. The
   * field has it as it `reads`, if that is any different.
   */
  fill = (control, text, what, reads = text) => {
    const isByKeys = text.length > 0 && text.length <= 80 && !text.includes('\n') && this.random.chance(BY_KEYS);
    return this.#use(
      `type ${JSON.stringify(text)} into ${what}${isByKeys ? ', key by key' : ''}`,
      control,
      async (found) => {
        if (isByKeys) {
          await found.press('ControlOrMeta+a');
          await found.pressSequentially(text);
        } else await found.fill(text);
        this.typed.set(what, { control: found, text: reads });
        typing.set(this.page, { field: found, at: Date.now() });
        if (forgetful.has(this.page)) return;
        forgetful.add(this.page);
        this.page.on('domcontentloaded', (page) => typing.delete(page));
      },
    );
  };
  /** Choose `value` from a list, by its label or, for what can only be described, by `pick`. */
  choose = (control, value, what, pick = (found) => found.selectOption(value)) =>
    this.#use(`choose ${JSON.stringify(value)} in ${what}`, control, pick);
  pressIn = (control, key, what) =>
    this.#use(`press ${key} in ${what}`, control, async (found) => {
      // Enter does nothing in a form whose button can't be used for the moment.
      const submit = found.locator('xpath=ancestor::form').locator('button[type=submit]').first();
      if (key === 'Enter' && (await submit.isVisible()) && (await isHeld(submit))) await this.pass(COOLDOWN_MS);
      await found.press(key);
      // Enter only starts another line in some, but nobody here types a 2nd line by itself.
      if (/Enter$|^(Escape|Tab)$/.test(key)) typing.delete(this.page);
    });

  /**
   * Somebody whose field has been taken from them in the middle of a word types
   * the rest of it before they notice. That "doesn't run as shortcuts", so nothing
   * may come of it, which whoever compares what the page sends will see.
   */
  async #typeOn() {
    const { field, at } = typing.get(this.page) ?? {};
    if (field === undefined || Date.now() - at >= TYPING_PAUSE_MS || (await field.isVisible())) return;
    if ((await this.page.locator(FIELD_WITH_FOCUS).count()) > 0) return;
    this.steps.push(`type ${JSON.stringify(REST_OF_WORD)}, as they haven’t noticed that the field has gone`);
    await this.page.keyboard.type(REST_OF_WORD);
    typing.set(this.page, { field, at: Date.now() });
    await this.rest();
  }

  /** Wait for long enough after a field has been taken away that a key does what it does elsewhere. */
  async #stopTyping() {
    const { at = -Infinity } = typing.get(this.page) ?? {};
    const left = TYPING_PAUSE_MS - (Date.now() - at);
    typing.delete(this.page);
    if (left > 0) await this.pass(left);
  }

  /**
   * Move on from the field that has the focus, if any, where `key` would only be
   * typed into it. Somebody may have one in front of them that they didn't open
   * just now, as when a turn comes back whose topic they have yet to write.
   */
  async #leaveField(key) {
    if (key.length !== 1) return;
    if ((await this.page.locator(FIELD_WITH_FOCUS).count()) === 0) return this.#stopTyping();
    this.steps.push('press Tab to leave the field');
    await this.page.keyboard.press('Tab');
    typing.delete(this.page);
  }

  /** Press a key with nothing in particular in hand. */
  async press(key) {
    await this.between(this.steps);
    await this.#typeOn();
    await this.clearTheWay();
    await this.#leaveField(key);
    this.steps.push(`press ${key}`);
    await this.untilStill();
    await this.page.keyboard.press(key);
  }

  /**
   * Press Escape to close whatever it closes, which also says that whoever was
   * typing has finished. The 1st only puts away the reason that something can't be
   * used, if one is showing, and "leaves open any dialog or menu that the control
   * is in".
   */
  async escape(why = '') {
    if (why === '' && (await this.page.locator('[popover=manual].tcq-reason-hint').isVisible()))
      await this.escape(', as the reason that something is disabled is showing');
    this.steps.push(`press Escape${why}`);
    await this.page.keyboard.press('Escape');
    typing.delete(this.page);
    await this.untilStill();
  }

  /** Pick something up by its `handle`, move it `by` so many places, down or, if that's negative, up, and let go. */
  async moveByKeys(handle, by, what) {
    await this.pressIn(handle, 'Space', what);
    for (let i = 0; i < Math.abs(by); i++) {
      await this.pass(PER_PLACE_MS);
      await this.press(by > 0 ? 'ArrowDown' : 'ArrowUp');
    }
    // They look where it is before they let go.
    await this.pass(PER_PLACE_MS);
    await this.press('Space');
    await this.pass(300);
  }

  /** Hold a key down for long enough that it repeats. */
  async hold(key) {
    await this.between(this.steps);
    await this.#typeOn();
    await this.clearTheWay();
    await this.#leaveField(key);
    this.steps.push(`hold ${key}`);
    await this.untilStill();
    // Each further press of a key that is already down is a repeat.
    for (let i = 0; i < 4; i++) await this.page.keyboard.down(key);
    await this.page.keyboard.up(key);
  }

  /** Whether all of `controls` are in front of somebody, with no need to scroll. */
  async canSee(...controls) {
    const { height } = this.page.viewportSize();
    const boxOf = async (control) => (await control.isVisible()) && control.boundingBox().catch(() => null);
    const [card, ...boxes] = await Promise.all([this.shownPoll(), ...controls].map(boxOf));
    // What is docked along the edges covers some of the page, and so may a poll.
    const lowest = card ? Math.min(card.y, height - 140) : height - 140;
    return boxes.every((box) => box && box.y > 80 && box.y + box.height < lowest);
  }

  /** Drag something by its `handle` to the `part` of `target`: just inside its top or bottom edge, or its middle. */
  async drag(handle, target, part, what) {
    await this.#use(`drag ${what}`, handle, async () => {
      const { mouse } = this.page;
      const from = await handle.boundingBox();
      const [x, y] = [from.x + from.width / 2, from.y + from.height / 2];
      await mouse.move(x, y);
      await mouse.down();
      // A little way picks it up, after which the others may make room.
      await mouse.move(x, y + 8, { steps: 2 });
      await this.untilStill();
      const to = await target.boundingBox();
      const into = { top: 2, middle: to.height / 2, bottom: to.height - 2 };
      const end = [to.x + to.width / 2, to.y + into[part]];
      for (let i = 1; i <= 10; i++) {
        await mouse.move(x + ((end[0] - x) * i) / 10, y + 8 + ((end[1] - y - 8) * i) / 10, { steps: 2 });
      }
      await this.untilStill();
      await mouse.up();
    });
    await this.pass(300);
  }

  /** Press a button by name, wherever it is in `within`. */
  clickButton = (name, within) => this.click(this.button(name, within), `“${name}”`);

  /** Press one of the dock's buttons, which is in its ⋯ menu where there is no room for it. */
  async pressInDock(name) {
    const button = this.button(name, this.dock());
    const folded = this.dock().getByRole('button', { name: /^Chair actions/ });
    if ((await button.isVisible()) || !(await folded.isVisible())) return this.click(button, called(name));
    return this.pickFromMenu(folded, 'the dock’s ⋯ menu', name);
  }

  /** Close a dialog in any of the ways that there are. */
  async closeDialog(dialog) {
    if (this.random.chance(0.5)) await this.click(dialog.getByRole('button', { name: /^Close/ }).first(), 'its ✕');
    else await this.escape();
    if (await dialog.and(this.page.locator('dialog[open]')).isVisible()) throw new Error('The dialog didn’t close');
  }

  /**
   * Pick from a menu: `trigger` opens it, and `item` is what to pick, the `nth` of
   * those with that name if there may be several.
   */
  async pickFromMenu(trigger, what, item, nth) {
    await this.click(trigger, what);
    const menuItem = this.page
      .getByRole('menuitem', { name: item, exact: true })
      .or(this.page.getByRole('menuitemradio', { name: item, exact: true }));
    await this.click(nth === undefined ? menuItem : menuItem.nth(nth), called(item));
  }

  /**
   * Close a form that is still open once it's been sent, as one that was refused
   * is, whatever was typed into it. Its owner has seen why, and leaves it there.
   */
  async putAwayForm({ closesItself = false } = {}) {
    await this.untilStill();
    const form = this.page.locator(`dialog[open]:not(${POLL})`);
    if (!(await form.isVisible())) return true;
    if (closesItself) {
      const closed = form.waitFor({ state: 'hidden', timeout: APPEARS_MS }).then(
        () => true,
        () => false,
      );
      if (await closed) return true;
    }
    try {
      // The 2nd step of the dialog for moving on has only a way back to the 1st.
      const back = this.button('Back', form);
      if (await back.isVisible()) await this.click(back, '“Back”');
      await this.clickButton('Cancel', form);
    } catch (error) {
      // It may have been about to close by itself.
      if (await form.isVisible()) throw error;
    }
    return false;
  }

  /** What is still in the fields that were typed in, of those that are there: each `what` it is, with its `text`. */
  async stillTyped() {
    const left = [];
    for (const [what, { control, text, isText = true }] of this.typed) {
      if (text === '' || !(await control.isVisible())) continue;
      // It may go as it's read.
      const now = isText ? await control.inputValue().catch(() => undefined) : text;
      if (now === text) left.push({ what, text });
    }
    return left;
  }

  /** Whether the page says `text` somewhere, or does before long. */
  canRead = (text) => this.#appears(this.page.getByText(text).first());

  /** Give up on a form that isn't in a dialog, if what was typed is still in one. */
  async cancelForm() {
    for (const { control } of this.typed.values()) {
      const cancel = control.locator('xpath=ancestor::form').getByRole('button', { name: 'Cancel', exact: true });
      if (await cancel.isVisible()) return this.click(cancel, '“Cancel”');
    }
  }

  /** Put away the poll if it's in front of the page, as it is when it starts, unless it's a card beside everything else. */
  async clearTheWay() {
    if (await this.isPollInFront()) await this.hidePoll();
  }

  /** Hide the poll, or the results of one that has closed, by its button, or, where it's a dialog, as any dialog may be closed. */
  async hidePoll() {
    if ((await this.isPollInFront()) && this.random.chance(0.5)) {
      await this.escape(' to hide the poll');
    } else {
      this.steps.push('click the button that hides the poll');
      await this.shownPoll()
        .getByRole('button', { name: /^(Hide|Close)$/ })
        .click();
    }
    await this.untilStill();
  }

  /** Bring a tab to the front, with the mouse or its key. */
  async goTo(name) {
    await this.clearTheWay();
    if (await this.page.getByRole('tabpanel', { name }).isVisible()) return;
    const more = this.button('More');
    // Phones have no room for it along the bottom, and put it in a menu.
    const isInMenu = name === 'Help' && (await more.isVisible());
    const tab = this.page.getByRole('tab', { name });
    const key = { Agenda: '1', Queue: '2', Log: '3', Help: '4' }[name];
    if (this.random.chance(0.3)) return this.press(key);
    await this.#bringTabsBack();
    if (isInMenu) return this.pickFromMenu(more, '“More”', name);
    return this.click(tab, `the ${name} tab`);
  }

  /**
   * Scroll the tab that is open, or `area` of it, by so many `screens`, down or,
   * if that's negative, up, as people do to read on. They may be at the end of it
   * already, or have a dialog in front of it, and then nothing comes of it.
   */
  async scroll(screens, area = this.page.locator('[data-tab-scroller]').filter({ visible: true }).last()) {
    await this.clearTheWay();
    if (!(await area.isVisible()) || (await this.page.locator('dialog[open]').first().isVisible())) return;
    const { height, above, below } = await area.evaluate(({ clientHeight, scrollTop, scrollHeight }) => ({
      height: clientHeight,
      above: scrollTop,
      below: scrollHeight - clientHeight - scrollTop,
    }));
    const by = Math.max(-above, Math.min(below, screens * height));
    if (Math.abs(by) < 1) return;
    this.steps.push(`scroll ${by > 0 ? 'down' : 'up'} by ${Math.round(Math.abs(by))} px`);
    const { x, y, width } = await area.boundingBox();
    await this.page.mouse.move(x + width / 2, y + height / 2);
    // One movement of the hand is many of the wheel.
    for (let i = 0; i < STROKES; i++) {
      await this.page.mouse.wheel(0, by / STROKES);
      await this.untilStill();
    }
  }

  /**
   * Go to another tab, scroll this one, or show a room the meeting, as somebody
   * might in the middle of writing something. Gives a way back, or nothing if
   * they couldn't, as they can't from a dialog.
   */
  async lookAway() {
    const tabs = this.page.getByRole('tablist', { name: 'Meeting views' });
    if (await this.page.locator('dialog[open]').first().isVisible()) return undefined;
    // Nor do they leave a list of suggestions that they are about to pick from.
    if ((await this.page.getByRole('listbox').first().isVisible()) || !(await tabs.isVisible())) return undefined;
    const here = (await tabs.getByRole('tab', { selected: true }).textContent()).match(/Agenda|Queue|Log/)?.[0];
    if (!here) return undefined;
    if (this.random.chance(SCROLLS_AWAY)) {
      await this.scroll(this.random.pick([-5, -0.7, 0.7, 5]));
      // Whatever they use next is brought back into view.
      return async () => {};
    }
    if (this.random.chance(PRESENTS)) {
      await this.pickFromAppMenu('Present');
      // Loading the page again ends it too.
      return async () => (await this.isPresenting()) && this.press('Escape');
    }
    const goTo = async (name) => {
      await this.clearTheWay();
      await this.#bringTabsBack();
      await this.click(this.page.getByRole('tab', { name }), `the ${name} tab`);
    };
    await goTo(this.random.pick(['Agenda', 'Queue', 'Log'].filter((name) => name !== here)));
    return () => goTo(here);
  }

  /** The same, coming straight back. Says whether they could. */
  async glanceAway() {
    const comeBack = await this.lookAway();
    await comeBack?.();
    return comeBack !== undefined;
  }

  /** Vote for the option called `label` in the middle of something else, and put the poll away again if it was in front of that. */
  async voteAside(label) {
    const poll = this.openPoll();
    // There may be 2, as a phone's sheet opens over the dialog that it belongs to.
    const behind = this.page.locator(`dialog[open]:not(${POLL})`).first();
    const isBehind = (await behind.isVisible()) && !(await this.isPollInFront());
    if (isBehind || !(await poll.isVisible())) return false;
    await this.click(poll.getByRole('button', { name: new RegExp(`^${RegExp.escape(label)}: \\d+$`) }), `“${label}”`);
    await this.clearTheWay();
    return true;
  }

  supportButton = (id) => this.page.locator(`li[data-queue-item="${id}"]`).getByRole('button', { name: /^\+1 entry/ });

  /** +1 the entry `id`, or withdraw it, if its button is in sight. */
  async supportAside(id) {
    const button = this.supportButton(id);
    const isBehindDialog = await this.page.locator('dialog[open]').first().isVisible();
    if (isBehindDialog || !(await button.isVisible())) return false;
    await this.click(button, '👍');
    return true;
  }

  /**
   * Press something that can't be used for now, if it's in sight, and give the
   * reason that the page then gives: "Pressing it, with a pointer, by touch, or
   * from the keyboard, shows the reason beside it". Gives nothing if there is
   * nothing to press.
   */
  async pressUnavailable(control, what) {
    const isBehind = !(await control.evaluateAll(
      ([element]) =>
        Boolean(element) && (element.closest('dialog') !== null || !document.querySelector('dialog[open]')),
    ));
    if (isBehind || !(await control.isVisible())) return undefined;
    this.steps.push(`press ${what}, which is unavailable`);
    await control.scrollIntoViewIfNeeded();
    await this.untilStill();
    // It isn't `disabled`, so it takes the press, but Playwright wouldn't press it by itself.
    await control.click({ force: true });
    const bubble = this.page.locator('[popover=manual].tcq-reason-hint');
    return (await this.#appears(bubble)) ? bubble.textContent() : '';
  }

  /** Whether a message offers to undo the last call of a speaker, or does before long. */
  canUndo = () =>
    this.#appears(this.page.locator('[popover=manual]').getByRole('button', { name: 'Undo', exact: true }));

  /** Open the menu that holds what the app offers anywhere, which is **More** on phones. */
  async openAppMenu() {
    await this.clearTheWay();
    const more = this.button('More');
    const isPhone = await more.isVisible();
    await this.#bringTabsBack();
    await this.click(isPhone ? more : this.button('Open menu'), 'the app’s menu');
  }

  /** Pick from the menu that holds what the app offers anywhere. */
  async pickFromAppMenu(item) {
    await this.openAppMenu();
    await this.click(this.page.getByRole('menuitem', { name: item, exact: true }), `“${item}”`);
  }

  /** Scroll up a little on a phone, whose tabs slide away while somebody scrolls down. */
  async #bringTabsBack() {
    if (!(await this.page.locator('[data-stowed]').count())) return;
    this.steps.push('scroll up');
    const { width, height } = this.page.viewportSize();
    await this.page.mouse.move(width / 2, height / 2);
    // One movement of the hand is many of the wheel.
    for (let i = 0; i < 4; i++) {
      await this.page.mouse.wheel(0, -40);
      await this.untilStill();
    }
    if (await this.page.locator('[data-stowed]').count()) throw new Error('Scrolling up didn’t bring the tabs back');
  }
}
