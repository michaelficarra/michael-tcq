// Runs inside the simulated server's process, before the server itself (see
// `serverProcess.mjs`). Puts everything that the server takes from the outside
// world under the simulator's control, without any change to the server:
//
//  - the time, which only moves when the simulator says so;
//  - the order in which messages and requests are handled, as each waits at a
//    gate until the simulator lets it through;
//  - the sign-in providers, whose answers come from the simulator;
//  - the store, whose every operation waits for the simulator, which can make
//    it fail;
//  - the work that the server does every so often, which runs when asked to.
//
// It also turns rate limits off, and reports what the simulator needs to know:
// what is under way, how many messages have crossed each connection, and the
// server's own copy of every meeting.
//
// The simulator and this module talk over the process's IPC channel. Requests
// have an `id`, and are answered by a `reply` with the same one.

import { AsyncLocalStorage } from 'node:async_hooks';
import { Server, isIP } from 'node:net';
import { mock } from 'node:test';
import { Server as SocketIOServer } from 'socket.io';
import session from 'express-session';
import { RateLimiter } from '../../packages/server/src/rateLimit.ts';
import { MeetingManager } from '../../packages/server/src/meetings.ts';
import { FileMeetingStore } from '../../packages/server/src/fileStore.ts';
import { createPublicFetcher, setPublicFetchForTesting } from '../../packages/server/src/publicFetch.ts';
import { Random } from './random.mjs';

/**
 * How long Socket.IO waits between checks that a connection is alive, and for
 * the answer. Both ends compare the answer's time with the simulated clock,
 * which can pass a whole night in an instant, so anything shorter than a
 * simulated absence would count as a lost connection. The 2 together must fit
 * in a timer, which holds up to 2^31 - 1 ms.
 */
const HEARTBEAT = { pingInterval: 20 * 86_400_000, pingTimeout: 4 * 86_400_000 };

const send = (message) => process.send(message);

// Outside production, the server listens on every address. The system may then give it a port that another program already
// has on 127.0.0.1 alone, and that program would answer in its place.
const { listen } = Server.prototype;
Server.prototype.listen = function (options, ...rest) {
  return listen.call(this, { ...options, host: '127.0.0.1' }, ...rest);
};

// --- What is under way ---

let nextId = 0;

/** The requests being answered, by ID, as the method and address of each, other than those that Socket.IO's own transport makes. */
const requests = new Map();

/** Which message or request the code now running is handling, by its ID at the gate. */
const handling = new AsyncLocalStorage();

/** How many operations of the store have been let through, and haven't finished. */
let storing = 0;

/** Set while the code now running is part of an operation of the store. */
const withinStore = new AsyncLocalStorage();

/** How many lines the server has logged. */
let logged = 0;
const log = console.log;
console.log = (line) => {
  logged++;
  log(line);
};

/**
 * What waits for the simulator to let it continue, by ID, as the function that
 * does so, and the message or request that is waiting for it.
 */
const held = new Map();

/** Wait for the simulator to allow something, having told it what. Resolves with what it says. */
function ask(kind, details, id = ++nextId) {
  return new Promise((resolve) => {
    const during = handling.getStore();
    held.set(id, { resolve, during });
    send({ type: 'held', id, kind, during, ...details });
  });
}

// --- The clock ---

/** The simulator's first message, with the time and the state that outlives a restart. */
const initial = await new Promise((resolve) => process.once('message', resolve));
mock.timers.enable({ apis: ['Date'], now: initial.now });
// A new meeting's ID is made of words drawn with this, and shown as its title until it has one.
const chance = new Random(initial.seed);
Math.random = () => chance.next();
process.env.ADMIN_USERNAMES = initial.admins;
process.env.K_REVISION = initial.version;

// --- Connections and the gate ---

/** The Socket.IO server's engine, once there is one. */
let engine;

/**
 * The connections that have been let through and are yet to be in, by their IDs
 * at the gate. One waits for the meeting's log to load, perhaps because of
 * another that was there first.
 */
const entering = new Set();

/** How many messages have crossed each connection, by its ID, as `[received, sent]`. */
const traffic = new Map();

/** What to call for each socket once it's in. */
const entered = new WeakMap();

const bind = SocketIOServer.prototype.bind;
SocketIOServer.prototype.bind = function (boundEngine) {
  engine = boundEngine;
  Object.assign(engine.opts, HEARTBEAT);
  engine.on('connection', (connection) => {
    const counts = [0, 0];
    traffic.set(connection.id, counts);
    connection.on('packet', ({ type }) => type === 'message' && counts[0]++);
    connection.on('packetCreate', ({ type }) => type === 'message' && counts[1]++);
    connection.on('close', () => traffic.delete(connection.id));
  });

  // The server adds its own middleware later, so these come before it. A
  // message that is let through is handled on the next tick.
  this.use((socket, next) => {
    socket.use(async ([event, payload], proceed) => {
      const id = ++nextId;
      await ask('message', { connection: socket.conn.id, event, payload }, id);
      handling.run(id, proceed);
    });
    const id = ++nextId;
    const { meetingId } = socket.handshake.auth;
    const isIn = () => entering.delete(id);
    ask('connection', { connection: socket.conn.id, meetingId }, id).then(() => {
      entering.add(id);
      entered.set(socket, isIn);
      socket.conn.once('close', isIn);
      handling.run(id, next);
    });
  });
  this.on('connection', (socket) => entered.get(socket)?.());

  return bind.call(this, boundEngine);
};

const attach = SocketIOServer.prototype.attach;
SocketIOServer.prototype.attach = function (httpServer, ...rest) {
  attach.call(this, httpServer, ...rest);

  // Requests that can change something, or whose answers are checked, wait at
  // the gate as messages do. Files and sign-ins have nothing to race.
  const listeners = httpServer.listeners('request');
  httpServer.removeAllListeners('request');
  httpServer.on('request', async (req, res) => {
    const handle = () => listeners.forEach((listener) => listener.call(httpServer, req, res));
    if (req.url.startsWith('/socket.io/')) return handle();
    const id = ++nextId;
    requests.set(id, `${req.method} ${req.url}`);
    res.once('close', () => requests.delete(id));
    if (req.url.startsWith('/api/') && req.url !== '/api/health') {
      await ask('request', { method: req.method, url: req.url, caller: req.headers['x-simulated-request'] }, id);
    }
    // An answer is as old as it was when the server gave it, however long it's on its way.
    if (req.headers['x-simulated-answer'] === 'waits') {
      const { end } = res;
      res.end = (...rest) => {
        handling.run(id, () => ask('answer', { url: req.url })).then(() => end.apply(res, rest));
        return res;
      };
    }
    handling.run(id, handle);
  });
  return this;
};

// --- Limits ---

// Every rate limit is off: one that only asks, as meeting lookups do before they find nothing, as well as one that counts.
RateLimiter.prototype.consume = () => ({ allowed: true });
RateLimiter.prototype.check = () => ({ allowed: true });

// --- The outside world ---

// Imports may reach the simulated agenda site, which stands for GitHub, and
// nothing else. The fetch takes real time, so one that will never get its
// answer is given up on sooner, and the others may take as long as they like.
const UNANSWERED = /\/2099\//;
const fetchAgenda = createPublicFetcher({
  isAllowedAddress: (address) => address === '127.0.0.1',
  allowNonDefaultPorts: true,
});
setPublicFetchForTesting(async (url, options) => {
  const { hostname, pathname } = new URL(url);
  const timeoutMs = UNANSWERED.test(pathname) ? initial.fetchTimeoutMs : 2 ** 31 - 1;
  if (hostname === 'raw.githubusercontent.com') {
    return fetchAgenda(`http://${initial.agendaHosts[0]}${pathname}`, { ...options, timeoutMs });
  }
  // Nothing in the simulation may look up a name on the real internet.
  if (isIP(hostname) === 0) throw new Error(`An import tried to reach ${hostname}`);
  // Refused as production would refuse a private address.
  return createPublicFetcher({ isAllowedAddress: () => false })(url, options);
});

// Nor is an agenda refused because this computer is slow to start the thread that reads it.
globalThis.setTimeout = new Proxy(setTimeout, {
  apply(target, self, [work, ms, ...rest]) {
    const isReading = /\/agendaParser\.ts/.test(new Error().stack);
    return Reflect.apply(target, self, [work, isReading ? 2 ** 31 - 1 : ms, ...rest]);
  },
});

/** Ask the simulator for what a sign-in provider answers. */
globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const { status, body } = await ask('provider', {
    url,
    method: init.method ?? 'GET',
    authorization: new Headers(init.headers).get('authorization'),
    body: typeof init.body === 'string' ? init.body : undefined,
  });
  if (status === 0) throw new TypeError('fetch failed');
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
};

// --- The store ---

// Reading happens while the server starts, before it can answer anything, so
// only what it does afterwards waits.
/** Resolves once the last entry given to be added to a log has its turn. */
let lastAppend = Promise.resolve();
/** Resolves once every operation that has been let through has finished. */
let lastPerformed = Promise.resolve();
/** The version of each meeting that the store has, by ID, of those saved since the server started. */
const savedVersions = new Map();

/** What the store says whenever it has been told to fail. */
const STORE_FAILURE = 'simulated failure of the store';

for (const operation of ['save', 'appendLog', 'loadLog', 'remove']) {
  const perform = FileMeetingStore.prototype[operation];
  FileMeetingStore.prototype[operation] = async function (subject, ...rest) {
    // Adding to a log loads it first, which is part of the same operation, and where it fails if it has to.
    const within = withinStore.getStore();
    if (within?.fails) throw new Error(STORE_FAILURE);
    if (within) return perform.call(this, subject, ...rest);

    // A meeting is saved as it was when that was asked for.
    const kept = operation === 'save' ? structuredClone(subject) : subject;
    // Entries are added to a log in the order that they were given, as a store
    // has to keep them in, however long each takes.
    const { promise: begun, resolve: begin } = Promise.withResolvers();
    const earlier = operation === 'appendLog' ? lastAppend : undefined;
    if (earlier) lastAppend = begun;
    let fails = false;
    if (manager) {
      ({ fail: fails } = await ask('store', { operation, meetingId: kept.id ?? kept }));
      await earlier;
    }
    storing++;
    // They finish in the order that they were let through, which the disk doesn't promise.
    const before = lastPerformed;
    const { promise: finished, resolve: finish } = Promise.withResolvers();
    lastPerformed = finished;
    begin();
    try {
      await before;
      // The store hears of an entry that it's going to refuse, as it has to
      // keep its place in the log for when it's given it again.
      if (fails && operation !== 'appendLog') throw new Error(STORE_FAILURE);
      const result = await withinStore.run({ fails }, () => perform.call(this, kept, ...rest));
      if (operation === 'save') savedVersions.set(kept.id, kept.operational.version);
      return result;
    } finally {
      storing--;
      finish();
    }
  };
}

// Sessions outlast the server in production, where they are in the database.
// Here, the simulator keeps them from one process to the next.
const { MemoryStore } = session;
for (const operation of ['set', 'touch', 'destroy']) {
  const perform = MemoryStore.prototype[operation];
  MemoryStore.prototype[operation] = function (sid, ...rest) {
    this.sessions = sessions;
    perform.call(this, sid, ...rest);
    send({ type: 'session', sid, value: sessions[sid] });
  };
}
const sessions = Object.assign(Object.create(null), initial.sessions);
const getSession = MemoryStore.prototype.get;
MemoryStore.prototype.get = function (...args) {
  this.sessions = sessions;
  getSession.apply(this, args);
};

// --- The server's own state ---

/** The server's meetings, once it has finished starting. */
let manager;

/** What the server does every so often, which it would have a timer do. */
let runPeriodicWork;

const { startPeriodicSync } = MeetingManager.prototype;
MeetingManager.prototype.startPeriodicSync = function () {
  manager = this;
  const { setInterval } = globalThis;
  globalThis.setInterval = (work) => void (runPeriodicWork = work);
  try {
    startPeriodicSync.call(this);
  } finally {
    globalThis.setInterval = setInterval;
  }
  return () => {};
};
MeetingManager.prototype.startExpirySweep = () => () => {};

/** Every meeting as the server has it, with the entries of its log from the `logFrom`th on. */
function snapshot(logFrom) {
  return [...manager.meetings.values()].map((meeting) => {
    const log = manager.logs.get(meeting.id);
    return {
      meeting,
      log: log && { length: log.entries.length, entries: log.entries.slice(logFrom[meeting.id] ?? 0) },
      undoable: manager.speakerAdvances.has(meeting.id),
      savedVersion: savedVersions.get(meeting.id),
    };
  });
}

// --- Answering the simulator ---

/** Let everything that can happen without any more waiting happen. */
async function settle() {
  for (let turn = 0; turn < 3; turn++) await new Promise((resolve) => setImmediate(resolve));
}

/**
 * How far everything has got. A request is running unless it, or something it
 * needs, is waiting to be let through.
 */
const progress = () => {
  const waiting = new Set([...held].map(([id, { during }]) => during ?? id));
  return {
    open: [...requests.keys()],
    running: [...requests].flatMap(([id, what]) => (waiting.has(id) ? [] : [what])),
    entering: [...entering],
    storing,
    logged,
    traffic: Object.fromEntries(traffic),
  };
};

const answer = {
  time: ({ now }) => mock.timers.setTime(now),
  /** Let what is named through in order, each starting before the one after it. */
  release: async ({ releases }) => {
    for (const { id, value } of releases) {
      const waiting = held.get(id);
      held.delete(id);
      waiting?.resolve(value);
    }
    await settle();
  },
  progress: async () => {
    await settle();
    return progress();
  },
  snapshot: ({ logFrom }) => JSON.stringify(manager ? snapshot(logFrom) : []),
  periodicWork: () => runPeriodicWork(),
};

process.on('message', async ({ type, id, ...details }) => {
  const value = await answer[type](details);
  if (id !== undefined) send({ type: 'reply', id, value });
});

// A simulator that is killed can't stop the server itself.
process.on('disconnect', () => process.exit());

// Ctrl+C reaches every process in the terminal, but only the simulation decides when the server stops.
const { on } = process;
process.on('SIGINT', () => {});
process.on = function (name, ...rest) {
  return name === 'SIGINT' ? this : on.call(this, name, ...rest);
};

// The fault that a test has planted in the server, if any.
if (initial.fault) {
  const { plantFault } = await import('./serverFaults.mjs');
  plantFault(initial.fault);
}

send({ type: 'ready' });
