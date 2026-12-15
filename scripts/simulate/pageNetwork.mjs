// Stands between a browser participant and the server, so that the simulation
// decides what reaches their pages, and when: what the server sends can be held
// back, let through one message at a time, or cut off, whether a page connects
// by WebSocket or by polling. Nothing else in the outside world can be reached.

import msgpackParser from 'socket.io-msgpack-parser';

/** Where a page's WebSockets go on a network that blocks them, and the route that turns them away there. */
const BLOCKED = '/socket.io/?transport=blocked';
const BLOCKED_ROUTE = /\/socket\.io\/\?transport=blocked/;
/** How a browser says that a WebSocket closed without a closing handshake, as when it never opened. */
const ABNORMAL_CLOSURE = 1006;

/**
 * What to launch the browser with, so that it can't look up any address but the
 * simulated server's. Routes alone wouldn't be enough, as Playwright doesn't
 * offer them the requests that a redirect leads to.
 */
export const ISOLATED = { args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost'] };

/** What separates the packets in the body of a polling request or response. */
const PACKET_SEPARATOR = '\x1e';

/** What a packet says, if it carries a Socket.IO message. */
function decode(packet) {
  const bytes = typeof packet === 'string' ? Buffer.from(packet.slice(1), 'base64') : packet;
  let message;
  const decoder = new msgpackParser.Decoder();
  decoder.on('decoded', (decoded) => (message = decoded));
  decoder.add(bytes);
  return message;
}

/** The packet with which a page says that it has moved from polling to a WebSocket. */
const UPGRADE = '5';

/** A packet as a WebSocket carries it, which can send binary as it is. Polling writes it in base64, after a `b`. */
const asFrame = (packet) => (packet.startsWith('b') ? Buffer.from(packet.slice(1), 'base64') : packet);

/** Whether a packet carries a Socket.IO message, as opposed to keeping the connection going. */
const isMessage = (packet) => typeof packet !== 'string' || packet.startsWith('4') || packet.startsWith('b');

/** Where the connection by polling whose ID is `id` is, given the `url` at which it was asked for. */
function addressOf(url, id) {
  const address = new URL(url);
  address.searchParams.set('sid', id);
  return address;
}

/** Tell the server that nobody is using the connection by polling at `address` any more. */
const hangUp = (address, headers) => fetch(address, { method: 'POST', headers, body: '1' }).catch(() => {});

/** One page's connection to the server, by either transport. */
class Connection {
  /** What has arrived for the page and hasn't been let through, oldest first. */
  held = [];
  /** How many messages the page has sent, and how many have arrived for it, as the server counts them. */
  counts = [0, 0];
  id;

  constructor(network) {
    this.network = network;
  }

  /** Close it at both ends, for which each transport has a way of its own. */
  async close() {
    await Promise.all([this.closeServersEnd(), this.closePagesEnd()]);
  }

  /** Take in a packet from the server. Only messages are held: the rest set the connection up. */
  arrive(packet, deliver) {
    if (typeof packet === 'string' && packet.startsWith('0')) {
      this.id = JSON.parse(packet.slice(1)).sid;
      this.network.traffic.set(this.id, this.counts);
      this.network.connectionIds.add(this.id);
    }
    if (isMessage(packet)) this.counts[1]++;
    this.held.push({
      message: isMessage(packet),
      packet,
      deliver: () => {
        if (isMessage(packet)) this.network.onReceived?.(decode(packet));
        deliver();
      },
    });
    this.flush();
  }

  /** Let through whatever may go, up to `messages` of them. */
  flush(messages = this.network.holding ? 0 : Infinity) {
    while (this.held.length > 0) {
      if (this.held[0].message && messages-- <= 0) return;
      this.held.shift().deliver();
    }
  }
}

/** The cookie that tells a new document what time it is. */
export const TIME_COOKIE = 'simulated-time';

export class PageNetwork {
  /** How many messages have crossed each connection, by its ID, as `[sent, received]`. */
  traffic = new Map();
  /** The ID of every connection that there has been. */
  connectionIds = new Set();
  holding = false;
  /** Whether the pages are being given everything that was held, all at once. */
  isCatchingUp = false;
  /** Whether a page has failed to connect, and tries again once its clock has moved on a little. */
  isBetweenAttempts = false;
  /**
   * Whether a page has been sent elsewhere and has yet to ask for it, which takes
   * a moment in which it looks as though it had nothing to do.
   */
  isSettingOff = false;

  /** The requests that pages are waiting for, other than for whatever the server sends next. */
  requests = new Set();
  /** Every request that could change something, oldest first, as `engine.mjs` checks them. */
  asked = [];
  #onAsked;
  /** What will come of each of those, by the request. */
  #answers = new WeakMap();
  /** How many requests there have been, to tell whether anything is happening. */
  requestCount = 0;

  #server;
  #name;
  #accountId;
  #connections = new Set();
  /** Each page's latest attempt to connect by polling. */
  #attempts = new WeakMap();
  /** How many WebSockets that the network blocks are being turned away. */
  #refusing = 0;
  #cut = false;
  /** Whether the pages are told of that only once the network is back. */
  #isUnseen = false;
  #context;
  /** Settles once pages may connect. */
  #mayConnect = Promise.resolve();
  #allowConnecting = () => {};
  /** Lets the pages know that the network was lost. */
  #tellPages;
  /** The request whose answer is to be slow to arrive, if there is one (see `delayNext`). */
  #delayed;

  /**
   * `name` tells this participant's requests apart at the server's gate. What
   * crosses a page's connection is given to `onSent` and `onReceived`, as
   * Socket.IO has it, and `onClosed` is called when one closes. `onAsked` is
   * given each request that could change something, as `asked` has it, and
   * `onAnswered` the same with what came of it.
   */
  constructor(server, name, { onSent, onReceived, onClosed, onAsked, onAnswered } = {}) {
    this.#server = server;
    this.#name = name;
    Object.assign(this, { onSent, onReceived, onClosed, onAsked, onAnswered });
  }

  /** Where pages find the server, which accepts no other origin outside production. */
  get origin() {
    return this.#server.url.replace('127.0.0.1', 'localhost');
  }

  /**
   * Stand between every page of `context` and the server. `webSockets` says how
   * the participant's network treats them: it can `allow` them, `block` them,
   * or `fail` the 1st, after which the app starts by polling and then upgrades.
   */
  async attach(context, { webSockets = 'allow' } = {}) {
    context.on('page', (page) => {
      page.on('close', () => {
        this.#abandon(page);
        // A closed page's requests neither finish nor fail.
        for (const request of this.requests) if (request.frame().page() === page) this.requests.delete(request);
      });
    });
    context.on('request', (request) => {
      const isWaitingPoll = /\/socket\.io\/.*sid=/.test(request.url()) && request.method() === 'GET';
      if (isWaitingPoll) return;
      this.requestCount++;
      this.requests.add(request);
      // A page that loads something else starts afresh, with no attempts behind it.
      if (request.isNavigationRequest()) this.isBetweenAttempts = this.isSettingOff = false;
    });
    for (const event of ['requestfinished', 'requestfailed']) {
      context.on(event, (request) => {
        // Whatever the page was still waiting for when it left for this is no longer wanted.
        if (request.isNavigationRequest() && event === 'requestfinished') this.#forgetBefore(request);
        const answered = this.#answers.get(request);
        // By the time that nobody is waiting for it, what came of it has to be known.
        if (answered) answered.finally(() => this.requests.delete(request));
        else this.requests.delete(request);
      });
    }
    this.#context = context;
    // The order matters, as the route added last is tried first.
    await context.route('**/*', (route) => this.#handleRequest(route));
    await context.route(/\/socket\.io\/.*transport=polling/, (route) => this.#handlePolling(route));
    if (webSockets !== 'block') {
      await context.routeWebSocket(/\/socket\.io\/.*transport=websocket/, (ws) => this.#handleWebSocket(ws));
    }
    if (webSockets !== 'allow') {
      await context.routeWebSocket(BLOCKED_ROUTE, (ws) => this.#refuse(ws));
      // A WebSocket that the network blocks is sent to that route, which turns
      // it away. It never reaches the browser's network, which would hold back
      // each attempt for up to 5 s of real time once many had failed, and the
      // page's stopped clock could be moved on in the meantime. This has to
      // come after the routes, which replace `WebSocket` as well.
      //
      // The page keeps those that have yet to fail where `takeTurns` can wait
      // for them, and hears of each failure as a browser tells of one, with an
      // `error` before the `close`, which the route alone can't send.
      await context.addInitScript(
        ({ blocked, onlyOnce }) => {
          const failing = new Set();
          Object.defineProperty(globalThis, Symbol.for('simulation.failingSockets'), { value: failing });
          let allow = false;
          globalThis.WebSocket = class extends WebSocket {
            constructor(url, protocols) {
              const isBlocked = !allow;
              super(isBlocked ? new URL(blocked, url) : url, protocols);
              allow = onlyOnce;
              if (!isBlocked) return;
              failing.add(this);
              this.addEventListener('close', () => failing.delete(this));
            }

            dispatchEvent(event) {
              if (event.type === 'close' && failing.has(this)) super.dispatchEvent(new Event('error'));
              return super.dispatchEvent(event);
            }
          };
        },
        { blocked: BLOCKED, onlyOnce: webSockets === 'fail' },
      );
    }
  }

  /** Who is at the browser, as whichever provider they next sign in with knows them. */
  set account({ accountId }) {
    this.#accountId = accountId;
  }

  /**
   * Have the answer to the next request that `page` makes for `pathname` be slow
   * to arrive. `isOnItsWay` resolves once the server has given it, and `arrive`
   * lets the page have it.
   */
  delayNext(page, pathname) {
    const [onItsWay, arrival] = [Promise.withResolvers(), Promise.withResolvers()];
    this.#delayed = { page, pathname, onItsWay, arrival };
    return { isOnItsWay: onItsWay.promise, arrive: arrival.resolve };
  }

  async #answerLate(route, headers) {
    const { onItsWay, arrival } = this.#delayed;
    this.#delayed = undefined;
    const request = route.request();
    const response = await route.fetch({ headers });
    // Nothing else should wait for it meanwhile.
    this.requests.delete(request);
    onItsWay.resolve();
    await arrival.promise;
    // The page may have given up on it, or gone.
    if (request.failure()) return;
    this.requests.add(request);
    await route.fulfill({ response }).catch(() => this.requests.delete(request));
  }

  /** How many messages the pages have yet to be given. */
  get behindBy() {
    return [...this.#connections].reduce((sum, { held }) => sum + held.filter(({ message }) => message).length, 0);
  }

  /** What the pages have yet to be given, as Socket.IO has it. */
  get heldMessages() {
    return [...this.#connections].flatMap(({ held }) =>
      held.filter(({ message, packet }) => message && packet !== undefined).map(({ packet }) => decode(packet)),
    );
  }

  hold() {
    this.holding = true;
  }

  /** Let the oldest message held for each page through. */
  step() {
    for (const connection of this.#connections) connection.flush(1);
  }

  release() {
    this.holding = false;
    this.isCatchingUp = true;
    for (const connection of this.#connections) connection.flush();
    this.isCatchingUp = false;
  }

  /** Whether a page is about to load, or a connection is being made, which the server has yet to name, or is about to fail. */
  get isOpening() {
    return this.isSettingOff || this.#refusing > 0 || [...this.#connections].some(({ id }) => id === undefined);
  }

  /** Turn away a WebSocket that the network blocks, as a proxy does. */
  async #refuse(ws) {
    this.#refusing++;
    try {
      // This is over once the page has heard, and has started to wait for its next attempt.
      await ws.close({ code: ABNORMAL_CLOSURE });
    } finally {
      this.#refusing--;
    }
    // One that has connected by polling only fails to move up from that, and has
    // nothing to try again. The route doesn't say which page it's from, so another
    // that is connected counts as well, and then the clock moves on a little later.
    if (this.#connections.size === 0) this.isBetweenAttempts = true;
  }

  /** Forget the requests of a page from before it set off with `navigation`, which may neither finish nor fail. */
  #forgetBefore(navigation) {
    for (const request of this.requests) {
      if (request === navigation) return;
      if (request.frame().page() === navigation.frame().page()) this.requests.delete(request);
    }
  }

  /** Whether `page` is on its way to another address, or to its own again. */
  isLeaving(page) {
    return [...this.requests].some((request) => request.isNavigationRequest() && request.frame().page() === page);
  }

  /**
   * Lose the network until `reconnect`. The pages are told only then if it goes
   * `unseen`, as when the computer is asleep.
   */
  async cut({ unseen = false } = {}) {
    this.#cut = true;
    this.#isUnseen = unseen;
    this.#mayConnect = new Promise((resolve) => (this.#allowConnecting = resolve));
    const connections = [...this.#connections];
    await Promise.all(connections.map((connection) => connection.closeServersEnd()));
    this.#tellPages = async () => {
      await Promise.all(connections.map((connection) => connection.closePagesEnd()));
    };
    if (!unseen) await this.#tellPages();
  }

  get isCutOff() {
    return this.#cut;
  }

  async reconnect() {
    // A page that knows already is told nothing new.
    await this.#tellPages();
    this.#cut = false;
    this.#allowConnecting();
  }

  /**
   * Close the connections by polling that `page` has left behind, as it loads
   * something else, closes, or starts another connection. Nothing tells
   * the server when their page has gone, so in production they time out within a
   * minute, but here the heartbeat is too slow for that.
   */
  #abandon(page) {
    for (const connection of this.#connections) if (connection.page === page) void connection.close();
  }

  #forget(connection) {
    if (!this.#connections.delete(connection) || connection.upgrade) return;
    this.traffic.delete(connection.id);
    this.onClosed?.();
  }

  async #handleWebSocket(ws) {
    // While cut off, an attempt to connect gets no answer, as when the network
    // is down. Closing it instead wouldn't do, as Playwright can't send the
    // `error` event that Socket.IO waits for before it tries again.
    let gaveUp = false;
    ws.onClose(() => (gaveUp = true));
    await this.#mayConnect;
    if (gaveUp) return;
    const connection = new Connection(this);
    const upgraded = this.#polling(new URL(ws.url()).searchParams.get('sid'));
    if (upgraded) {
      // It is the same connection by other means, so the count goes on.
      connection.id = upgraded.id;
      connection.counts = upgraded.counts;
      upgraded.upgrade = connection;
    }
    this.#connections.add(connection);
    const server = ws.connectToServer();

    ws.onMessage((packet) => {
      // The page has left polling behind, so what it hasn't collected comes this way.
      if (packet === UPGRADE) upgraded?.moveTo((left) => ws.send(asFrame(left)));
      if (isMessage(packet)) {
        connection.counts[0]++;
        this.onSent?.(decode(packet));
      }
      server.send(packet);
    });
    server.onMessage((packet) => connection.arrive(packet, () => ws.send(packet)));
    ws.onClose((code, reason) => {
      this.#forget(connection);
      server.close({ code, reason });
    });
    // A page hears that the connection has closed after all that was sent on it.
    server.onClose((code, reason) => {
      this.traffic.delete(connection.id);
      connection.held.push({
        message: true,
        deliver: () => {
          this.#forget(connection);
          ws.close({ code, reason });
        },
      });
      connection.flush();
    });
    connection.closeServersEnd = async () => {
      this.#forget(connection);
      await server.close();
    };
    connection.closePagesEnd = () => ws.close();
  }

  /** The connection by polling whose ID is `id`. */
  #polling(id) {
    return [...this.#connections].find((connection) => id !== null && connection.id === id);
  }

  async #handlePolling(route) {
    const request = route.request();
    const page = request.frame().page();
    const url = new URL(request.url());
    // An attempt to connect has no ID yet.
    const id = url.searchParams.get('sid');
    if (id === null) this.#attempts.set(page, request);
    if (this.#cut) {
      // Nothing comes of it until the network is back, so nobody waits for it.
      this.requests.delete(request);
      // A page that was between 2 requests as its connection went finds out from the next.
      if (id !== null && !this.#isUnseen) return route.abort('connectionfailed').catch(() => {});
      await this.#mayConnect;
      // Pages try again and again meanwhile, giving up on each attempt after a while.
      const isOver = id === null && this.#attempts.get(page) !== request;
      if (isOver || request.failure()) {
        // Left as it is, it would go straight to the server once the page closes.
        return route.abort('aborted').catch(() => {});
      }
      this.requests.add(request);
    }
    const headers = await request.allHeaders();

    if (id === null) {
      this.isBetweenAttempts = false;
      const response = await fetch(url, { headers });
      const body = await response.text();
      // The page may have given up on this one and tried again, and the server may have answered that first.
      if (this.#attempts.get(page) !== request) {
        if (response.ok) await hangUp(addressOf(url, JSON.parse(body.slice(1)).sid), headers);
        return route.abort('aborted').catch(() => {});
      }
      // It may have given up on an earlier attempt that got through.
      this.#abandon(page);
      if (response.ok) this.#startPolling(page, url, headers, body);
      return route.fulfill({ status: response.status, body }).catch(() => {});
    }

    const connection = this.#polling(id);
    if (!connection) return route.fulfill({ status: 400, body: '{"code":1,"message":"Session ID unknown"}' });
    if (request.method() === 'POST') {
      const body = request.postData();
      for (const packet of body.split(PACKET_SEPARATOR).filter(isMessage)) {
        connection.counts[0]++;
        this.onSent?.(decode(packet));
      }
      const response = await fetch(url, { method: 'POST', headers, body });
      if (body === '1') this.#forget(connection);
      return route.fulfill({ status: response.status, body: await response.text() }).catch(() => {});
    }
    connection.waiting = route;
    connection.answer();
  }

  /**
   * Collect what the server sends on a connection by polling, whether or not
   * the page is asking for it, so that what is held from the page is here
   * rather than still with the server.
   */
  #startPolling(page, url, headers, handshake) {
    const connection = new Connection(this);
    connection.page = page;
    this.#connections.add(connection);
    const ready = [];
    let ended = false;

    /** Give the page what it may have, if it's asking. */
    connection.answer = () => {
      const route = connection.waiting;
      if (!route || (ready.length === 0 && !ended)) return;
      connection.waiting = undefined;
      if (ready.length > 0) {
        void route.fulfill({ status: 200, body: ready.splice(0).join(PACKET_SEPARATOR) }).catch(() => {});
      } else {
        void route.abort('connectionfailed').catch(() => {});
      }
      // Once the server has closed the connection, the page gets no more from it.
      if (ended) this.#forget(connection);
    };
    /** Give what the page never asked for, and whatever still comes, to `send` instead. */
    connection.moveTo = (send) => {
      connection.pass = send;
      for (const packet of ready.splice(0)) send(packet);
    };
    connection.pass = (packet) => {
      ready.push(packet);
      connection.answer();
    };
    connection.arrive(handshake, () => {});

    const address = addressOf(url, connection.id);
    const collecting = new AbortController();
    connection.closeServersEnd = async () => {
      ended = true;
      ready.length = 0;
      collecting.abort();
      this.#forget(connection);
      await hangUp(address, headers);
    };
    connection.closePagesEnd = async () => connection.answer();

    const collect = async () => {
      while (!ended) {
        const response = await fetch(address, { headers, signal: collecting.signal });
        if (!response.ok) break;
        for (const packet of (await response.text()).split(PACKET_SEPARATOR)) {
          connection.arrive(packet, () => connection.pass(packet));
        }
      }
    };
    void collect()
      .catch(() => {})
      .finally(() => {
        // Once it has been upgraded, nothing more comes this way.
        if (connection.upgrade) {
          ended = true;
          this.#forget(connection);
          return;
        }
        this.traffic.delete(connection.id);
        connection.held.push({
          message: true,
          deliver: () => {
            ended = true;
            connection.answer();
            // A page that isn't asking at the moment gets the rest when it next does, or finds out then if that's all.
            if (ready.length === 0) this.#forget(connection);
          },
        });
        connection.flush();
      });
  }

  /**
   * Sign in with a provider. The server sends the browser to the provider's
   * page, which would send somebody who has allowed the app before straight
   * back, so this does that in its place.
   */
  async #handleSignIn(route) {
    const response = await route.fetch({ maxRedirects: 0 });
    const asked = new URL(response.headers().location).searchParams;
    const back = new URL(new URL(asked.get('redirect_uri')).pathname, this.origin);
    back.search = new URLSearchParams({ code: this.#accountId, state: asked.get('state') });
    return route.fulfill({
      status: 200,
      // The session that the answer has to match comes with the redirect.
      headers: { 'content-type': 'text/html', 'set-cookie': response.headers()['set-cookie'] },
      body: `<script>location.replace(${JSON.stringify(back.href)})</script>`,
    });
  }

  /** Resolves with the next request that could change something, once the page has made it. */
  nextAsked() {
    const { promise, resolve } = Promise.withResolvers();
    this.#onAsked = resolve;
    return promise;
  }

  /** Keep what a page asks the server to do, with what came of it once that's known. */
  #record(request, url) {
    const answer = async () => {
      const response = await request.response();
      return response
        ? { status: response.status(), body: await response.json().catch(() => undefined) }
        : { status: 0 };
    };
    const asked = {
      method: request.method(),
      url: `${url.pathname}${url.search}`,
      body: request.postDataJSON() ?? undefined,
      answered: answer().catch(() => ({ status: 0 })),
    };
    this.asked.push(asked);
    this.onAsked?.(asked);
    const answered = asked.answered.then((answer) => this.onAnswered?.(asked, answer));
    this.#answers.set(request, answered);
    this.#onAsked?.(asked);
    this.#onAsked = undefined;
  }

  /** Anything that a page asks for other than the meeting's socket. */
  async #handleRequest(route) {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === this.origin) {
      if (this.#cut) return route.abort('internetdisconnected');
      if (request.isNavigationRequest()) {
        this.#abandon(request.frame().page());
        await this.#context.addCookies([{ name: TIME_COOKIE, value: String(Date.now()), url: this.origin }]);
      }
      if (/^\/auth\/\w+$/.test(url.pathname) && url.pathname !== '/auth/logout') return this.#handleSignIn(route);
      if (url.pathname.startsWith('/api/') && request.method() !== 'GET') this.#record(request, url);
      const headers = { ...request.headers(), 'x-simulated-request': this.#name };
      // What is logged while a page fetches the log reaches it by its connection, and may get there first.
      if (url.pathname.endsWith('/log')) headers['x-simulated-answer'] = 'waits';
      if (url.pathname === this.#delayed?.pathname && request.frame().page() === this.#delayed.page) {
        return this.#answerLate(route, headers);
      }
      return route.continue({ headers });
    }
    // Everybody's photos are elsewhere. They load, so that pages look as they would.
    if (request.resourceType() === 'image') {
      return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg"/>' });
    }
    return route.abort('blockedbyclient');
  }
}
