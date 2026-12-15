// What a chair is asked once an agenda has been read, by the PRD's **Choosing
// What to Add**: which of its entries are new, and so ticked to begin with, and
// what they come to once some have been ticked or unticked.

import { LINK, formatted } from './observe/shows.mjs';

/** What parentheses say to promise something that a link will be in place of later. */
const PROMISE = /\b(?:TBD|TBA|to follow)\b/i;

/**
 * `name` without what says nothing about which entry it is for: "parentheses
 * that have a link in them, or that say that something is "TBD", "TBA", or "to
 * follow"". Parentheses go in pairs, and each pair that no other is around is 1
 * aside, with whatever pairs are within it.
 */
function withoutAsides(name) {
  const links = [...name.matchAll(LINK)].map(({ index, 0: link }) => [index, index + link.length]);
  const isInLink = (at) => links.some(([start, end]) => at >= start && at < end);
  const pairs = [];
  const unclosed = [];
  for (let at = 0; at < name.length; at++) {
    if (isInLink(at)) continue;
    if (name[at] === '(') unclosed.push(at);
    else if (name[at] === ')' && unclosed.length > 0) {
      const start = unclosed.pop();
      while (pairs.at(-1)?.[0] > start) pairs.pop();
      pairs.push([start, at + 1]);
    }
  }
  const isAside = ([start, end]) =>
    links.some(([link]) => link > start && link < end) || PROMISE.test(name.slice(start, end));
  return pairs
    .filter(isAside)
    .toReversed()
    .reduce((kept, [start, end]) => kept.slice(0, start) + kept.slice(end), name);
}

/** What tells entries apart: their kind and their name, in which "Formatting, links, letter case, and spacing don't count". */
function identityOf(isSession, name) {
  const plain = formatted(withoutAsides(name));
  return `${isSession ? 'session' : 'item'} ${plain.replace(/\s+/g, ' ').trim().toLowerCase()}`;
}

export class Reading {
  /**
   * The agenda as it was when the chair had what they chose added, until that is
   * refused. What they see stays as it was then, as what has been added would
   * otherwise soon count as being on the agenda already.
   */
  sentWith;

  /** What the chair has ticked, or unticked, by its place in the document. "An entry which the chair has ticked or unticked stays as they left it." */
  #choices = new Map();

  constructor(entries) {
    this.entries = entries;
  }

  /** Whether each entry is on `agenda` already, where "Each entry on the agenda matches only 1 in the document". */
  known(agenda) {
    const left = (this.sentWith ?? agenda).map(({ kind, name }) => identityOf(kind === 'session', name));
    return this.entries.map(({ type, name }) => {
      const at = left.indexOf(identityOf(type === 'session', name));
      if (at !== -1) left.splice(at, 1);
      return at !== -1;
    });
  }

  /** The place in the document of each entry, in the order that the dialog has them: "**What is new** comes first". */
  rows(agenda) {
    const known = this.known(agenda);
    return [false, true].flatMap((which) => [...known.keys()].filter((at) => known[at] === which));
  }

  /** Whether each entry is ticked. "**What is new** […] starts ticked. **What is on the agenda already** […] starts unticked". */
  ticked(agenda) {
    return this.known(agenda).map((isKnown, at) => this.#choices.get(at) ?? !isKnown);
  }

  /** The chair ticks, or unticks, the entry at `at`. */
  press(at, agenda) {
    this.#choices.set(at, !this.ticked(agenda)[at]);
  }

  /** What is ticked, "in the document's order". */
  chosen(agenda) {
    const ticked = this.ticked(agenda);
    return this.entries.filter((_, at) => ticked[at]);
  }

  /**
   * The entries that a chair who has made up their mind ticks or unticks, by their
   * places. They either want `all` of it, or change the rows that are so far down
   * the list as each of `pressed` says, from 0 to 1, as nobody can tell what there
   * will be before they see it.
   */
  toPress({ all, pressed = [] }, agenda) {
    if (all) return this.ticked(agenda).flatMap((isTicked, at) => (isTicked ? [] : [at]));
    const rows = this.rows(agenda);
    return [...new Set(pressed.map((part) => rows[Math.floor(part * rows.length)]))];
  }
}
