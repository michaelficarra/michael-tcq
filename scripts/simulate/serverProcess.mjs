// Runs the server in a process of its own, as production does, with
// `serverPreload.mjs` inside it to put it under the simulator's control.

import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { spawnServer } from '../../packages/server/src/test/spawnServer.ts';
import { PROVIDER_ENV } from './providers.mjs';

const PRELOAD = join(import.meta.dirname, 'serverPreload.mjs');

/** How long the server may take, in real time, to answer the simulator before the run is given up on. */
const PATIENCE_MS = 60_000;

/** Something that keeps the simulation from going on, as opposed to a problem that somebody noticed. */
export class CannotGoOn extends Error {
  name = 'CannotGoOn';
}

/** Resolves when `promise` does, or fails the run if that takes too long. `waitingFor` says what for. */
export async function within(promise, waitingFor, ms = PATIENCE_MS) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new CannotGoOn(`${waitingFor} took longer than ${ms / 1000} s`)), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

export class ServerProcess {
  /** What waits at the gate, by ID, oldest first. Each has a `kind`, and says more depending on it. */
  held = new Map();

  /** Which version of TCQ the server says it is, as of its next start. */
  version = 'simulated';

  /** Whatever the server has logged, as it was logged: 1 entry a line. */
  lines = [];

  /** How many of the meetings' log entries the simulator has already been given, by meeting. */
  logFrom = {};

  /** Everybody's sign-in sessions, which outlast any one process. */
  #sessions = {};

  #options;
  #spawned;
  #process;
  #replies = new Map();
  #nextId = 0;
  #stopping = false;
  #earlierLines = [];

  /**
   * `options` are `now()`, the simulated time; `admins`, who administers the
   * server, as `ADMIN_USERNAMES` lists them; `agendaHosts`, where imports may
   * reach; `onLine`, which is given everything that the server logs; `random`,
   * for what the server leaves to chance; and, for tests, the `fault` to plant.
   */
  static async start(options) {
    const server = new ServerProcess();
    server.#options = options;
    try {
      server.#spawned = await spawnServer(
        { ...PROVIDER_ENV, NODE_ENV: 'test', SESSION_SECRET: 'simulated' },
        {
          preload: PRELOAD,
          onProcess: (process) => server.#attach(process),
          // Pages stay open across a redeploy, at the address that they were opened at.
          keepsPort: true,
        },
      );
    } catch (error) {
      throw server.crashed ? server.#whyItStopped() : error;
    }
    return server;
  }

  get url() {
    return this.#spawned.url;
  }

  /** Change who administers the server, as of its next start. */
  set admins(admins) {
    this.#options.admins = admins;
  }

  #attach(process) {
    this.#process = process;
    this.held.clear();
    this.#stopping = false;
    // The new process counts its lines from 0.
    this.#earlierLines = this.recentLines.slice(-100);
    this.lines = [];
    const { now, admins, agendaHosts, random, fault } = this.#options;
    process.send({
      now: now(),
      seed: random.fork(this.version).seed,
      admins,
      version: this.version,
      agendaHosts,
      fault,
      sessions: this.#sessions,
      fetchTimeoutMs: 300,
    });

    process.on('message', ({ type, ...message }) => {
      if (type === 'held') this.held.set(message.id, message);
      if (type === 'reply') {
        this.#replies.get(message.id)?.resolve(message.value);
        this.#replies.delete(message.id);
      }
      if (type === 'session') {
        if (message.value === undefined) delete this.#sessions[message.sid];
        else this.#sessions[message.sid] = message.value;
      }
    });
    createInterface({ input: process.stdout }).on('line', (line) => {
      this.lines.push(line);
      this.#options.onLine?.(line);
    });
    const stderr = [];
    createInterface({ input: process.stderr }).on('line', (line) => stderr.push(line));
    process.once('exit', (code) => {
      if (this.#stopping) {
        // Nothing more will come of what it was asked.
        for (const { reject } of this.#replies.values()) reject(new CannotGoOn('The server was stopped'));
        this.#replies.clear();
        return;
      }
      this.crashed = { code, stderr: stderr.join('\n') };
      for (const { reject } of this.#replies.values()) reject(this.#whyItStopped());
      this.#replies.clear();
    });
  }

  /** What the server has logged lately, with what it logged before it was last restarted. */
  get recentLines() {
    return [...this.#earlierLines, ...this.lines];
  }

  /** How the server stopped, if it did so by itself. */
  crashed = null;

  /** Ask the server's process for something (see `answer` in `serverPreload.mjs`). */
  ask(type, details = {}) {
    const id = ++this.#nextId;
    const { promise, resolve, reject } = Promise.withResolvers();
    if (this.crashed) {
      reject(this.#whyItStopped());
    } else {
      this.#replies.set(id, { resolve, reject });
      // It may be on its way out, and then nothing comes of this.
      this.#process.send({ type, id, ...details }, (error) => error && reject(error));
    }
    return within(promise, `The server’s answer to “${type}”`);
  }

  #whyItStopped() {
    const { code, stderr } = this.crashed;
    return new CannotGoOn(
      `The server stopped by itself, with code ${code}: ${stderr || this.lines.slice(-3).join('\n')}`,
    );
  }

  /** How far everything has got (see `progress` in `serverPreload.mjs`). */
  progress() {
    return this.ask('progress');
  }

  /** The log of a meeting as it has been saved, which is what a server that starts now would have. */
  async savedLog(meetingId) {
    const path = join(this.#spawned.meetingsDir, `${meetingId}.log.json`);
    return JSON.parse(await readFile(path, 'utf8').catch(() => '[]'));
  }

  /** Every meeting as the server has it, with what was added to its log since `logFrom`. */
  async snapshot() {
    return JSON.parse(await this.ask('snapshot', { logFrom: this.logFrom }));
  }

  /**
   * Let what is held through in the order given, each starting before the one
   * after it. Each is an `id`, with the `value` that it waits for, if any.
   */
  release(releases) {
    for (const { id } of releases) this.held.delete(id);
    return this.ask('release', { releases });
  }

  /**
   * Stop the server as a deploy does, and start it again. `allowSaves` is
   * called until it has stopped, to let the saves that it makes through.
   */
  async restart(allowSaves) {
    this.#stopping = true;
    const restarted = this.#spawned.restart();
    const timer = setInterval(allowSaves, 2);
    try {
      await this.#spawned.exited;
    } finally {
      clearInterval(timer);
    }
    await within(restarted, 'Starting the server again');
    this.crashed = null;
  }

  async stop() {
    this.#stopping = true;
    await this.#spawned?.dispose();
  }
}
