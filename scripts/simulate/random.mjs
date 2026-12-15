// Repeatable chance. Everything that the simulation leaves to chance comes from
// its 1 seed, through a stream of its own for each purpose and each person, so
// that drawing once more for one of them changes nothing about the others. The
// server and the pages are seeded from it too, for what they choose themselves.

/** Turn text into a 32-bit number, by FNV-1a. */
function hash(text) {
  let value = 0x811c9dc5;
  for (const character of text) value = Math.imul(value ^ character.codePointAt(0), 0x01000193);
  return value >>> 0;
}

export class Random {
  #state;
  #name;

  constructor(name) {
    this.#name = String(name);
    this.#state = hash(this.#name);
  }

  /** A stream for another purpose, which depends only on the seed and `name`. */
  fork(name) {
    return new Random(`${this.#name}/${name}`);
  }

  /** A seed for something that draws its own chance elsewhere, as 32 bits. */
  get seed() {
    return this.#state;
  }

  /** A number from 0 up to but not including 1, by Mulberry32. */
  next() {
    this.#state = (this.#state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.#state ^ (this.#state >>> 15), 1 | this.#state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** A whole number from `min` to `max`, both included. */
  int(min, max) {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** True with the given probability. */
  chance(probability) {
    return this.next() < probability;
  }

  pick(list) {
    return list[this.int(0, list.length - 1)];
  }

  /** One of `list`, each as likely as the weight that `weigh` gives it. */
  weighted(list, weigh) {
    const weights = list.map(weigh);
    let left = this.next() * weights.reduce((sum, weight) => sum + weight, 0);
    for (const [i, weight] of weights.entries()) {
      left -= weight;
      if (left < 0) return list[i];
    }
    return list.at(-1);
  }

  /** A copy of `list` in another order. */
  shuffle(list) {
    const copy = [...list];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  /**
   * A length of time that is about `median`, with 1 in 10 above `high`: most
   * things people do take about as long as each other, and a few far longer.
   */
  duration(median, high) {
    const [u, v] = [1 - this.next(), this.next()];
    const normal = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    // 1.2816 standard deviations above the mean is the 90th percentile.
    return Math.round(median * Math.exp(normal * (Math.log(high / median) / 1.2816)));
  }
}
