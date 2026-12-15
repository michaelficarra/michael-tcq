// The record of everything that anybody did, and what came of it, 1 line at a
// time, so that a run that is killed still leaves all of it. A run can be
// repeated from it (see `--replay`).

import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** What somebody asked for on the command line can't be done. */
export class InvalidArgument extends Error {}

/** A new folder for a run's records, which never replaces an earlier run's. */
export function makeFolder(root, seed) {
  mkdirSync(root, { recursive: true });
  for (let i = 1; ; i++) {
    const folder = join(root, i === 1 ? String(seed) : `${seed}-${i}`);
    try {
      mkdirSync(folder);
      return folder;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

/**
 * The names by which the record calls entries, items, and polls: after the
 * action that made them, as their real IDs are different in every run.
 */
export class Names {
  #byId = new Map();
  #byName = new Map();

  /** Name an ID, made by action `n`, unless it has a name already. */
  add(id, n) {
    if (this.#byId.has(id)) return;
    for (let i = 1; ; i++) {
      const name = i === 1 ? `#${n}` : `#${n}.${i}`;
      if (this.#byName.has(name)) continue;
      this.#byId.set(id, name);
      this.#byName.set(name, id);
      return;
    }
  }

  /** `value` with every ID in it replaced by its name. */
  named = (value) => this.#replace(value, this.#byId);

  /** `value` with every name in it replaced by the ID it stands for in this run. */
  resolved = (value) => this.#replace(value, this.#byName);

  #replace(value, map) {
    if (typeof value === 'string') {
      // An address has the meeting's ID in it.
      if (value.startsWith('/api/')) return value.replace(/[^/]+/g, (part) => map.get(part) ?? part);
      return map.get(value) ?? value;
    }
    if (Array.isArray(value)) return value.map((item) => this.#replace(item, map));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [this.#replace(key, map), this.#replace(item, map)]),
    );
  }
}

/** Every ID in a meeting that the record may need to name, in an order that doesn't depend on them. */
export function idsIn({ meeting, log }) {
  const { agenda, queue, current, poll, pollRequests = [], pointsOfOrder = [] } = meeting;
  return [
    ...agenda.map(({ id }) => id),
    ...queue.orderedIds,
    current.speaker?.id,
    ...pointsOfOrder.map(({ id }) => id),
    ...(poll?.options.map(({ id }) => id) ?? []),
    ...pollRequests.flatMap(({ id, options }) => [id, ...options.map((option) => option.id)]),
    // Whoever corrects a conclusion says which entry of the log has it.
    ...log.filter(({ type }) => /^(agenda-item-finished|conclusion-edited)$/.test(type)).map(({ id }) => id),
  ].filter(Boolean);
}

export class ActionLog {
  #stream;
  #serverStream;

  constructor(folder) {
    this.folder = folder;
    this.#stream = createWriteStream(join(folder, 'actions.jsonl'));
    this.#serverStream = createWriteStream(join(folder, 'server.jsonl'));
  }

  /** Keep a line that the server logged, marked with the action `n` that was going on. */
  writeServerLine(line, n) {
    const isObject = line.startsWith('{') && line.endsWith('}');
    this.#serverStream.write(isObject && n !== undefined ? `{"n":${n},${line.slice(1)}\n` : `${line}\n`);
  }

  write(line) {
    this.#stream.write(`${JSON.stringify(line)}\n`);
  }

  /** Keep a document that was served or written for an import. */
  keepDocument(name, text) {
    const folder = join(this.folder, 'documents');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, name), text);
  }

  /** Keep everything there is to know about a problem in a folder of its own. */
  keepProblem(number, files) {
    const folder = join(this.folder, `problem-${number}`);
    mkdirSync(folder, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
      writeFileSync(
        join(folder, name),
        typeof content === 'string' || content instanceof Uint8Array ? content : JSON.stringify(content, null, 2),
      );
    }
    return folder;
  }

  async close() {
    const streams = [this.#stream, this.#serverStream];
    await Promise.all(streams.map((stream) => new Promise((resolve) => stream.end(resolve))));
  }
}
