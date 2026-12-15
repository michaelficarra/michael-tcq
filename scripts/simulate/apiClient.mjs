// A participant's connection to the server through its API: signing in, the
// requests the app makes, and the meeting's socket.

import { setTimeout } from 'node:timers/promises';
import { io } from 'socket.io-client';
import { joinMeeting } from '../lib/meetingClient.mjs';
import { CannotGoOn } from './serverProcess.mjs';

/**
 * Somebody signed in without a browser. Like a browser, it keeps the cookie
 * that the server gives it. `name` tells its requests apart at the gate.
 */
export class ApiSession {
  cookie = '';
  /** Every request made, oldest first, as `engine.mjs` checks them. */
  requests = [];
  /** How many requests haven't been answered in full. */
  pending = 0;
  /** The sign-in that is under way, if there is one (see `signIn`). */
  signingIn;
  /** It has no connection of its own. */
  traffic = new Map();
  #server;

  constructor(server, person) {
    this.#server = server;
    this.person = person;
    this.caller = person.key;
  }

  /** Make a request. Redirects aren't followed, and errors are answers like any other. */
  request(method, url, body) {
    const request = { method, url, body };
    this.pending++;
    request.answered = this.#request(request)
      // The server may stop before it answers.
      .catch(() => ({ status: 0 }))
      .finally(() => this.pending--);
    this.requests.push(request);
    return request.answered;
  }

  async #request({ method, url, body }) {
    const response = await fetch(`${this.#server.url}${url}`, {
      method,
      redirect: 'manual',
      headers: {
        cookie: this.cookie,
        'x-simulated-request': this.caller,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie()) this.cookie = cookie.split(';')[0];
    const text = await response.text();
    const json = response.headers.get('content-type')?.includes('application/json');
    return {
      status: response.status,
      body: json ? JSON.parse(text) : text,
      location: response.headers.get('location'),
    };
  }

  /**
   * Sign in to an account with its provider, as its owner's browser would,
   * starting over if the server stops half-way. `signingIn` is there to wait for
   * until it's done.
   */
  signIn(account) {
    this.signingIn = this.#signIn(account).finally(() => (this.signingIn = undefined));
    return this.signingIn;
  }

  async #signIn({ provider, accountId }) {
    for (;;) {
      this.cookie = '';
      const start = await this.request('GET', `/auth/${provider}`);
      const state = start.location && new URL(start.location).searchParams.get('state');
      const { status, body } = await this.request('GET', `/auth/${provider}/callback?code=${accountId}&state=${state}`);
      if (status === 302) return;
      if (start.status !== 0 && status !== 0) {
        throw new CannotGoOn(`Signing in with ${provider} failed: ${status} ${body}`);
      }
      await setTimeout(50);
    }
  }
}

/**
 * Count the messages that cross each connection that `socket` makes, in the
 * link's `traffic`, by the connection's ID, as `[sent, received]`: what the
 * server counts as received and sent.
 */
function countTraffic(socket, link) {
  const { traffic, connectionIds } = link;
  const manager = socket.io;
  const instrument = () => {
    const { engine } = manager;
    if (!engine || engine.counted) return;
    engine.counted = true;
    const counts = [0, 0];
    // It no longer has its ID by the time it says that it has closed.
    let id;
    link.isOpening = true;
    engine.on('open', () => {
      link.isOpening = false;
      id = engine.id;
      traffic.set(id, counts);
      connectionIds.add(id);
    });
    engine.on('packetCreate', ({ type }) => type === 'message' && counts[0]++);
    engine.on('packet', ({ type }) => type === 'message' && counts[1]++);
    engine.on('close', () => {
      link.isOpening = false;
      traffic.delete(id);
    });
  };
  // A new engine is made each time it connects, and can't say anything until later.
  const open = manager.open;
  manager.open = manager.connect = function (...args) {
    const result = open.apply(this, args);
    instrument();
    return result;
  };
  instrument();
}

/**
 * The messages that the server answers. It refuses the others with an `error`,
 * as it has no other way to.
 */
const ANSWERED = new Set([
  'meeting:setTitle',
  'meeting:nextAgendaItem',
  'agenda:add',
  'agenda:edit',
  'agenda:setPrologue',
  'agenda:setEpilogue',
  'session:add',
  'session:edit',
  'queue:add',
  'queue:edit',
  'queue:restore',
  'queue:next',
  'queue:undoNext',
  'conclusion:edit',
  'agenda:setSavedQueue',
  'pointOfOrder:raise',
  'pointOfOrder:edit',
  'poll:start',
  'poll:request',
  'poll:approveRequest',
]);

/** Somebody's connection to a meeting through the API. */
export class ApiLink {
  /** How many messages have crossed the connection, as `[sent, received]`, by its ID. */
  traffic = new Map();
  /** The ID of every connection that it has had. */
  connectionIds = new Set();
  /** Whether a connection is being made, and the server has yet to name it. */
  isOpening = false;
  /** What has been sent, oldest first, with the `answers` to each. */
  sent = [];
  /** The refusals that came as errors, oldest first. */
  refusals = [];
  /** How many connections the meeting has, as the server last said. */
  connections = 0;
  /** The log as this client has it: what it fetched, and what it has been sent since. */
  log = [];
  /** Whether it has fetched the log since it connected. */
  hasLog = false;
  /** Which version of the meeting this client had when something was last added to its log. */
  appendedAt;
  /** The name that its owner signed in under, which may have changed since if they have signed in again elsewhere. */
  signedInWith;
  /** Whether something was added to the log after an entry that this client doesn't have. */
  logHasGap = false;
  #client;
  /** What closes each connection that `knock` left open. */
  #others = [];
  #options;
  #behindWith;
  #logBehindWith;

  constructor(options) {
    this.#options = options;
    this.person = options.person;
    this.meetingId = options.meetingId;
  }

  get connected() {
    return this.socket?.connected ?? false;
  }

  /** Whether it has yet to be given what it asks for on joining. */
  get isJoining() {
    return !this.connected || !this.hasLog;
  }

  /** The meeting as this client has it. */
  get state() {
    return this.#client?.getState() ?? null;
  }

  /** The meeting as its owner last saw it, which is all that they have to go by. */
  get seen() {
    return this.#behindWith ?? this.state;
  }

  /** The same for the log. */
  get seenLog() {
    return this.#logBehindWith ?? this.log;
  }

  /** Whether its owner is being kept from seeing anything new. */
  get isBehind() {
    return this.#behindWith !== undefined;
  }

  /** Have its owner see nothing new until `catchUp`. */
  lag() {
    this.#behindWith = this.state;
    this.#logBehindWith = this.log;
  }

  catchUp() {
    this.#behindWith = undefined;
    this.#logBehindWith = undefined;
  }

  /** Connect. Resolves once the server has sent the meeting, and rejects if it won't. */
  async open() {
    this.hasLog = false;
    const { server, session, transports, typed } = this.#options;
    this.signedInWith = this.person.name;
    this.#client = await joinMeeting(server.url, typed, this.person.name, {
      cookie: session.cookie,
      transports,
      onSocket: (socket) => {
        this.socket = socket;
        // When to connect again is for the simulation to say.
        socket.io.reconnection(false);
        countTraffic(socket, this);
        socket.on('error', (message) => this.refusals.push(message));
        socket.on('activeConnections', (count) => (this.connections = count));
        socket.on('log:appended', (appended) => this.#append(appended));
      },
    });
    await this.fetchLog();
  }

  /**
   * Try to join `meetingId` by another connection, which should be refused, and
   * give the reason, or nothing if it let them in. If it `stays`, it's left open
   * for `closeOthers`.
   */
  async knock(meetingId = this.meetingId, { stays = false } = {}) {
    const { promise, resolve } = Promise.withResolvers();
    const socket = io(this.#options.server.url, {
      ...this.socket.io.opts,
      // Otherwise it would share the connection that there is.
      forceNew: true,
      autoConnect: false,
      auth: { meetingId },
    });
    countTraffic(socket, this);
    socket.once('error', resolve);
    socket.once('state', () => resolve());
    socket.connect();
    const reason = await promise;
    const { id } = socket.io.engine;
    const close = () => {
      socket.disconnect();
      this.traffic.delete(id);
    };
    if (stays && reason === undefined) this.#others.push(close);
    else close();
    return reason;
  }

  /** Close every connection that `knock` left open. */
  closeOthers() {
    for (const close of this.#others.splice(0)) close();
  }

  /** Connect again, after losing the connection, once its owner has signed in if they are in the middle of that. */
  async reopen() {
    this.hasLog = false;
    this.log = [];
    await this.#options.session.signingIn;
    const { promise, resolve } = Promise.withResolvers();
    // They may have signed in again since.
    this.socket.io.opts.extraHeaders = { cookie: this.#options.session.cookie };
    this.signedInWith = this.person.name;
    this.socket.once('state', resolve);
    this.socket.connect();
    await promise;
    await this.fetchLog();
  }

  async fetchLog() {
    const { status, body } = await this.#options.session.request('GET', `/api/meetings/${this.meetingId}/log`);
    if (status !== 200) return;
    // The log only grows, so whatever isn't in this was added since.
    const known = new Set(body.map(({ id }) => id));
    this.log = [...body, ...this.log.filter(({ id }) => !known.has(id))];
    this.logHasGap = false;
    this.hasLog = true;
  }

  #append({ afterId, entries }) {
    this.appendedAt = this.state?.operational.version;
    const known = new Set(this.log.map(({ id }) => id));
    if (afterId !== (this.log.at(-1)?.id ?? null)) this.logHasGap = true;
    this.log = [...this.log, ...entries.filter(({ id }) => !known.has(id))];
  }

  /** Send a message. `expects` is what should come of it, if that isn't for the rules to say. */
  send(event, payload, expects) {
    const message = { event, payload, answers: [], expectsAnswer: ANSWERED.has(event), expects };
    this.sent.push(message);
    if (message.expectsAnswer) this.socket.emit(event, payload, (answer) => message.answers.push(answer));
    else this.socket.emit(event, payload);
    return message;
  }

  close() {
    this.closeOthers();
    this.socket?.disconnect();
    this.traffic.clear();
  }
}
