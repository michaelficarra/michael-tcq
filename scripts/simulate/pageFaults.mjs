// Faults that can be planted in the simulated pages, to check that somebody with
// a browser notices them, and nobody else does. Each is something that a page
// could do to its owner because of what somebody else did. Each runs in the page
// before anything else, and can use nothing from outside itself.

/* global addEventListener, document, HTMLDialogElement, HTMLTextAreaElement, MutationObserver */

/** A fault that runs `act` in the page each time that there are more or fewer of what `selector` finds. */
const whenCountChanges = (selector, act) => `{
  const act = ${act};
  let last;
  new MutationObserver(() => {
    const { length } = document.querySelectorAll('${selector}');
    // None are there while another tab is on show.
    if (last > 0 && length > 0 && length !== last) act();
    last = length;
  }).observe(document, { childList: true, subtree: true });
}`;
const whenQueueChanges = (act) => whenCountChanges('[data-queue-item]', act);
const whenAgendaChanges = (act) => whenCountChanges('#panel-agenda li', act);

/**
 * A fault that runs `act` in the page each time that something which `selector`
 * finds appears, as by being added or by a dialog's opening.
 */
const whenAppears = (selector, act) => `{
  const act = ${act};
  let wasThere = false;
  new MutationObserver(() => {
    const isThere = document.querySelector('${selector}') !== null;
    if (isThere && !wasThere) act();
    wasThere = isThere;
  }).observe(document, { childList: true, subtree: true, attributeFilter: ['open'] });
}`;

const clearDraft = () => {
  const field = document.querySelector('textarea[aria-label="Topic description"]');
  if (!field?.value) return;
  // React only hears of it if the value is set as the browser would set it.
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, '');
  field.dispatchEvent(new Event('input', { bubbles: true }));
};

export const PAGE_FAULTS = {
  'a draft is cleared when the queue changes': whenQueueChanges(clearDraft),
  'whoever is called loses what they were typing': whenAppears(
    '[aria-labelledby=speaking-heading] textarea',
    clearDraft,
  ),
  'a poll takes the focus as it opens': whenAppears('section[aria-label="Active poll"]', () =>
    document.activeElement?.blur(),
  ),
  'a point of order takes the focus as it is raised': whenAppears(
    ':is([data-points-of-order], section[aria-label^="Point"])',
    () => document.activeElement?.blur(),
  ),
  'the results of a poll go at once': whenAppears('[aria-label="Closed poll"]', () =>
    [...document.querySelectorAll('[aria-label="Closed poll"] button')]
      .find((button) => button.ariaLabel === 'Close')
      ?.click(),
  ),
  'a dialog closes when the queue changes': whenQueueChanges(() => document.querySelector('dialog[open]')?.close()),
  'the focus is dropped when the queue changes': whenQueueChanges(() => document.activeElement?.blur()),
  'the page scrolls to the top when the agenda changes': whenAgendaChanges(() => {
    for (const scroller of document.querySelectorAll('[data-tab-scroller]')) scroller.scrollTop = 0;
  }),
  'a form opens when the agenda changes': whenAgendaChanges(() => {
    [...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Add item')?.click();
  }),
  'what is ticked in an import changes as time passes': whenAppears(
    'dialog[open][aria-label="Import agenda"] fieldset',
    () =>
      setInterval(
        () => document.querySelector('dialog[open][aria-label="Import agenda"] fieldset input:checked')?.click(),
        1_000,
      ),
  ),
  'the conclusion dialog stays open once another chair has moved on': () => {
    const { close } = HTMLDialogElement.prototype;
    let isInUse = false;
    const use = () => {
      isInUse = true;
      setTimeout(() => (isInUse = false), 1_000);
    };
    for (const event of ['click', 'keydown']) document.addEventListener(event, use, true);
    HTMLDialogElement.prototype.close = function (...args) {
      if (isInUse || this.ariaLabel !== 'Confirm agenda advancement') close.apply(this, args);
    };
  },
  'a menu lies away from its button': whenAppears('[role=menu]', () => {
    const rule = document.createElement('style');
    rule.textContent = '[role=menu] { translate: 0 60px; }';
    document.head.append(rule);
  }),
  'an open menu goes with its button': () => {
    let menu;
    let from;
    new MutationObserver(() => {
      const open = document.querySelector('[role=menu]:popover-open');
      const button = open && document.querySelector(`[aria-controls="${open.id}"]`);
      const top = button?.getBoundingClientRect().top;
      if (open !== menu) [menu, from] = [open, top];
      else if (button) open.style.translate = `0 ${top - from}px`;
    }).observe(document, { childList: true, subtree: true });
  },
  'the tabs stay away once they have gone': () => {
    new MutationObserver((changes) => {
      for (const { target } of changes) if (!('stowed' in target.dataset)) target.dataset.stowed = 'true';
    }).observe(document, { subtree: true, attributeFilter: ['data-stowed'] });
  },
  'nothing stands in for the cards that have scrolled away': () => {
    document.addEventListener('DOMContentLoaded', () => {
      const rule = document.createElement('style');
      rule.textContent = ':is([data-now-strip], [data-points-of-order-overlay]) { display: none !important; }';
      document.head.append(rule);
    });
  },
  'the agenda beside the queue stays where it was as the current item changes or is moved': () => {
    const listOf = () => document.querySelector('aside [role=group][aria-label="Agenda items"]');
    let top = 0;
    addEventListener('scroll', ({ target }) => target === listOf() && (top = target.scrollTop), true);
    // This comes before the page hears that it has been scrolled.
    new MutationObserver((changes) => {
      const list = listOf();
      const isMoved = changes.some(({ target }) => target === list?.querySelector('ol'));
      if (isMoved) list.scrollTop = top;
    }).observe(document, { childList: true, subtree: true });
  },
  // As if what is above its field had moved the field down the screen since the list opened.
  'a list of suggestions lies over its own field': whenAppears('[role=listbox]', () => {
    const list = document.querySelector('[role=listbox]');
    const field = document.querySelector(`[aria-controls="${list.id}"]`);
    if (!field) return;
    // The page sets where the list is on the list itself, which only this outranks.
    if (!document.getElementById('over-field')) {
      const rule = document.createElement('style');
      rule.id = 'over-field';
      rule.textContent = '[data-over-field] { top: var(--over-field) !important; }';
      document.head.append(rule);
    }
    list.style.setProperty('--over-field', `${field.getBoundingClientRect().top}px`);
    list.dataset.overField = '';
  }),
  'the page is too wide': () => {
    document.addEventListener('DOMContentLoaded', () => {
      const wide = document.createElement('div');
      wide.style.cssText = 'position: absolute; top: 0; width: 3000px; height: 1px';
      document.body.append(wide);
    });
  },
  'something lies over the buttons': () => {
    document.addEventListener('DOMContentLoaded', () => {
      const lid = document.createElement('div');
      lid.style.cssText = 'position: absolute; bottom: 0; left: 0; width: 100%; height: 60px; z-index: 1000';
      document.body.append(lid);
    });
  },
};
