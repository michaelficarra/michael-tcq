/**
 * Test-only mock for a Socket.IO client. Mirrors the surface area
 * the hooks tested with it actually use (`on`, `once`, `off`, `onAny`,
 * `onAnyOutgoing`, `emit`, `disconnect`, plus the lifecycle events
 * `connect` / `disconnect`)
 * via a Node EventEmitter, so tests can drive inbound events into a
 * hook synchronously and assert on outbound emits.
 *
 * The harness is intentionally minimal — it does NOT model Socket.IO's
 * acknowledgements, transports, reconnection backoff, or namespace
 * behaviour. Anything beyond "deliver an event, see what the hook
 * does" belongs in the in-process surrogate tests in the server
 * package, where a real Socket.IO server is available.
 */

import type { AdvanceResponse } from '@tcq/shared';
import type { TypedSocket } from '../contexts/SocketContext.js';

/**
 * Minimal event emitter — just the surface area the harness needs.
 * Inlined to avoid pulling in `@types/node` solely for the `events`
 * module: the client otherwise has no Node-only dependencies and we
 * don't want to add a typings package just for a test helper.
 */
type Listener = (...args: unknown[]) => void;
class TinyEmitter {
  private listeners = new Map<string, Listener[]>();
  on(event: string, listener: Listener) {
    const list = this.listeners.get(event);
    if (list) list.push(listener);
    else this.listeners.set(event, [listener]);
  }
  off(event: string, listener: Listener) {
    const list = this.listeners.get(event);
    if (!list) return;
    const i = list.indexOf(listener);
    if (i !== -1) list.splice(i, 1);
  }
  emit(event: string, ...args: unknown[]) {
    // Snapshot the list before iterating: a listener that calls `off`
    // (or attaches more) during dispatch shouldn't reorder or re-fire
    // for this dispatch. Matches Node EventEmitter semantics.
    const list = this.listeners.get(event);
    if (!list) return;
    for (const listener of [...list]) listener(...args);
  }
  listenerCount(event: string) {
    return this.listeners.get(event)?.length ?? 0;
  }
}

export interface MockSocketHarness {
  /** Cast as TypedSocket for use in the hook. */
  socket: TypedSocket;

  /**
   * Log of every outbound emit the hook produced, in order. Each
   * entry's `args` is the raw argument tuple passed to `socket.emit`.
   */
  readonly emitted: ReadonlyArray<{ event: string; args: unknown[] }>;

  /** Whether `socket.disconnect()` has been called. */
  readonly disconnected: boolean;

  /** Number of currently-attached listeners — useful for unmount tests. */
  listenerCount(event: string): number;

  /**
   * Push an inbound event into the hook (as if it arrived on the wire).
   * Listeners run synchronously, so multiple `deliver` calls in the
   * same JS turn observe each other's effects.
   */
  deliver(event: string, ...args: unknown[]): void;

  /** Convenience for the manager's `open` event, as the transport opens, just before the socket connects. */
  simulateOpen(): void;

  /** Convenience for the `connect` lifecycle event. */
  simulateConnect(): void;

  /**
   * Convenience for the `disconnect` lifecycle event, by default because the
   * connection was lost. After 'io server disconnect', Socket.IO doesn't
   * reconnect unless told to.
   */
  simulateDisconnect(reason?: string): void;

  /** How many times `socket.connect()` has been called. */
  readonly connectCalls: number;
}

export function createMockSocket(): MockSocketHarness {
  const ee = new TinyEmitter();
  const manager = new TinyEmitter();
  const emitted: { event: string; args: unknown[] }[] = [];
  /** Tells each sender that still awaits an answer that none will come. */
  const unanswered = new Set<() => void>();
  let disconnected = false;
  let connectCalls = 0;
  /** Told of every event that arrives, and of every one sent, but not of the lifecycle events. */
  const anyListeners: Listener[] = [];
  const anyOutgoingListeners: Listener[] = [];

  const fakeSocket = {
    onAny(listener: Listener) {
      anyListeners.push(listener);
      return fakeSocket;
    },
    onAnyOutgoing(listener: Listener) {
      anyOutgoingListeners.push(listener);
      return fakeSocket;
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      ee.on(event, listener);
      return fakeSocket;
    },
    off(event: string, listener: (...args: unknown[]) => void) {
      ee.off(event, listener);
      return fakeSocket;
    },
    once(event: string, listener: (...args: unknown[]) => void) {
      const onFirst = (...args: unknown[]) => {
        ee.off(event, onFirst);
        listener(...args);
      };
      ee.on(event, onFirst);
      return fakeSocket;
    },
    emit(event: string, ...args: unknown[]) {
      emitted.push({ event, args });
      for (const listener of anyOutgoingListeners) listener(event, ...args);
      return fakeSocket;
    },
    // The time never runs out, though losing the connection ends the wait. The
    // ack is logged as one that, like any other, is given only the answer.
    timeout: () => ({
      emit(event: string, payload: unknown, ack: (error: Error | null, answer?: unknown) => void) {
        const giveUp = () => ack(new Error('socket has been disconnected'));
        unanswered.add(giveUp);
        return fakeSocket.emit(event, payload, (answer: unknown) => {
          if (unanswered.delete(giveUp)) ack(null, answer);
        });
      },
    }),
    connect() {
      connectCalls++;
      return fakeSocket;
    },
    disconnect() {
      disconnected = true;
      fakeSocket.connected = false;
      // Fire `disconnect` so listeners that rely on it (e.g. the hook's
      // `setConnected: false` dispatch) execute, matching real
      // Socket.IO's behaviour where `disconnect()` triggers the event.
      ee.emit('disconnect', 'io client disconnect');
      return fakeSocket;
    },
    // Like Socket.IO's own flag: false until `connect`, and false again
    // after `disconnect`. The simulate helpers below keep it in step.
    connected: false,
    // What Socket.IO keeps to send once connected. The mock puts nothing in
    // it, so a test that needs it filled does that itself.
    sendBuffer: [],
    // Some Socket.IO consumers read these. Provide stubs so a stray
    // access doesn't crash the test even though the hook itself
    // doesn't use them.
    id: 'mock-socket',
    io: {
      engine: {},
      on: (event: string, listener: Listener) => manager.on(event, listener),
      off: (event: string, listener: Listener) => manager.off(event, listener),
    },
  };

  const harness: MockSocketHarness = {
    socket: fakeSocket as unknown as TypedSocket,
    emitted,
    get disconnected() {
      return disconnected;
    },
    listenerCount(event) {
      return ee.listenerCount(event);
    },
    deliver(event, ...args) {
      for (const listener of anyListeners) listener(event, ...args);
      ee.emit(event, ...args);
    },
    simulateOpen() {
      manager.emit('open');
    },
    simulateConnect() {
      fakeSocket.connected = true;
      ee.emit('connect');
    },
    simulateDisconnect(reason = 'transport close') {
      fakeSocket.connected = false;
      for (const giveUp of unanswered) giveUp();
      unanswered.clear();
      ee.emit('disconnect', reason);
    },
    get connectCalls() {
      return connectCalls;
    },
  };

  return harness;
}

/** The server's answer to a message sent by `useSubmission`, or an error if none came. */
export type Answer = (error: Error | null, response?: AdvanceResponse) => void;

/**
 * A socket for component tests. Whatever is emitted goes to `emit`, less the
 * ack of a message sent by `useSubmission`, which goes to `onSubmission`
 * for the test to answer. By default the server accepts each at once. Events
 * subscribed to are never delivered.
 */
export function answeringSocket(
  emit: (...args: never[]) => unknown,
  onSubmission: (answer: Answer) => void = (answer) => answer(null, { ok: true }),
): TypedSocket {
  const send = emit as (...args: unknown[]) => unknown;
  return {
    emit,
    on: () => {},
    once: () => {},
    off: () => {},
    timeout: () => ({
      emit(event: string, payload: unknown, answer: Answer) {
        send(event, payload);
        onSubmission(answer);
      },
    }),
  } as unknown as TypedSocket;
}
