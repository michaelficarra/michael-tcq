// Decides what happens next, when nothing in particular is due, and keeps count
// of the fuel.

/** Below this weight, an action is rare. */
const RARE = 2;
/** For how many draws a rare action makes others likelier, and by how much. */
const EXCITED_DRAWS = 10;
const EXCITEMENT = 3;

/** How much oftener than in most meetings something may happen in one: never, as often, or often enough to meet itself. */
const HABITS = [0, 1, 1, 1, 16];

/**
 * How much oftener than in most meetings each of `actions` happens in this one,
 * by name. Doing without some kinds leaves more room for the others, so that
 * those which seldom meet come to meet in some meeting or other.
 */
export const habitsOf = (random, actions) => new Map(actions.map(({ name }) => [name, random.fork(name).pick(HABITS)]));

export class Draw {
  used = 0;
  #excited = 0;

  /** `actions` are the ones that may be drawn, and `times(action)` how often each happens. */
  constructor(random, actions, times) {
    this.random = random;
    this.actions = actions.filter((action) => times(action) > 0);
    this.times = times;
  }

  /**
   * An action's weight: the square root of how often it happens, so that what
   * is common stays common, but something 100 times rarer is only 10 times
   * rarer here. After a rare one, the others like it are likelier, so that they
   * come to meet.
   */
  #weight(action) {
    const weight = Math.sqrt(this.times(action));
    return weight < RARE && this.#excited > 0 ? weight * EXCITEMENT : weight;
  }

  next() {
    const action = this.random.weighted(this.actions, (candidate) => this.#weight(candidate));
    // One that comes of the excitement doesn't prolong it, or it would never end.
    if (this.#excited > 0) this.#excited--;
    else if (Math.sqrt(this.times(action)) < RARE) this.#excited = EXCITED_DRAWS;
    return action;
  }
}
