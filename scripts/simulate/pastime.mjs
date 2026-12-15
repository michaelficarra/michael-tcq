// Lets time pass while several people are in the middle of something at once.

import { setTimeout } from 'node:timers/promises';

/** How long to wait, in real time, for an answer that time passing won't bring, before leaving it to the engine to give up. */
const GIVES_UP_MS = 10_000;

/** How long, in real time, somebody may take to notice that they have an answer. */
const NOTICES_WITHIN_MS = 60;

/** How long, in real time, a page may take over something that nobody else can see, on a busy computer. */
const BUSY_MS = 5_000;

/** How much time passes at once, and how often in a row, when there is nothing to say how much is needed. */
const IDLE_MS = 500;
const MAX_IDLES = 60;

/**
 * Moves the clock on only when everybody is waiting, and only as far as the
 * first of them waits for. However long a step takes in real time, as a
 * browser's do, everyone else is then at the same point when it's done.
 */
export class Pastime {
  /** How many people are doing something, rather than waiting. */
  #active;
  /** For each who is waiting for an answer, however long it takes, whether it is still to come. */
  #expectant = new Set();
  #sleepers = [];
  #isMoving = false;
  /** Resolves once this has stopped moving time on, which is a little after everybody has what they were waiting for. */
  still = Promise.resolve();

  /** `engine` moves everything along, for `people` who are all busy to begin with. */
  constructor(engine, people) {
    this.engine = engine;
    this.#active = people;
  }

  /** Somebody does nothing for `ms`. */
  async sleep(ms) {
    const sleeper = { ms, ...Promise.withResolvers() };
    this.#sleepers.push(sleeper);
    this.finish();
    await sleeper.promise;
  }

  /**
   * Somebody waits for `promise`, for which time may have to pass. Once the
   * answer isn't `isToCome()`, they have it and are only about to notice, for
   * which no time passes, however long the computer takes.
   */
  async waitFor(promise, isToCome = () => true) {
    this.#expectant.add(isToCome);
    this.finish();
    try {
      return await promise;
    } finally {
      this.#expectant.delete(isToCome);
      this.#active++;
    }
  }

  /** Somebody has nothing more to do for now. */
  finish() {
    this.#active--;
    if (!this.#isMoving) this.still = this.#moveOn();
  }

  /** Let time pass until somebody can go on. */
  async #moveOn() {
    this.#isMoving = true;
    let movedAt = performance.now();
    let hasWaitedFor;
    let idles = 0;
    try {
      while (this.#sleepers.length + this.#expectant.size > 0) {
        // What somebody waits for may need no more than this, rather than any time.
        await this.engine.until();
        // Others who were waiting for the same thing are about to go on as well.
        await new Promise((resolve) => setImmediate(resolve));
        if (this.#active > 0) return;
        // Whoever was waiting may have had their answer and finished by now, and time mustn't pass for nobody.
        if (this.#sleepers.length + this.#expectant.size === 0) return;
        // It counts from when everybody has come to rest. Who got there first, and
        // whether the clock had ticked by then, has nothing to do with the seed.
        for (const sleeper of this.#sleepers) sleeper.until ??= this.engine.now + sleeper.ms;
        this.#sleepers.sort((a, b) => a.until - b.until);
        const isAboutToNotice = [...this.#expectant].some((isToCome) => !isToCome());
        const until = isAboutToNotice ? Infinity : Math.min(this.#sleepers[0]?.until ?? Infinity, this.engine.nextWait);
        // Not everybody can say whether they have their answer.
        const isForAnswer = !isAboutToNotice && until !== this.#sleepers[0]?.until;
        if (isForAnswer && until !== hasWaitedFor) {
          hasWaitedFor = until;
          await setTimeout(NOTICES_WITHIN_MS);
          continue;
        }
        if (isAboutToNotice) {
          if (performance.now() - movedAt > GIVES_UP_MS) return;
          await setTimeout(1);
          continue;
        }
        if (until === Infinity) {
          // A page may be busy with something that only it knows of, or else need its clock to move.
          if (!this.engine.isBetweenAttempts && performance.now() - movedAt < BUSY_MS) {
            await setTimeout(1);
            continue;
          }
          if (++idles > MAX_IDLES) return;
        } else idles = 0;
        await this.engine.advanceTo(until === Infinity ? this.engine.now + IDLE_MS : until);
        hasWaitedFor = undefined;
        movedAt = performance.now();
        while (this.#sleepers[0]?.until <= this.engine.now) {
          this.#active++;
          this.#sleepers.shift().resolve();
        }
      }
    } catch (error) {
      this.engine.failure ??= error;
      for (const { reject } of this.#sleepers.splice(0)) reject(error);
    } finally {
      this.#isMoving = false;
    }
  }
}
