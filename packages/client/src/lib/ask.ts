import type { AdvanceResponse, ClientToServerEvents } from '@tcq/shared';
import type { TypedSocket } from '../contexts/SocketContext.js';

/** The messages the server answers: those that take an ack after their payload. */
export type AnsweredEvent = {
  [E in keyof ClientToServerEvents]: 2 extends Parameters<ClientToServerEvents[E]>['length'] ? E : never;
}[keyof ClientToServerEvents];

/**
 * How long to wait for the server's answer, in ms. Generous, as the server
 * may first look up the people a form names, which can take its sign-in
 * providers up to 10 s each. Losing the connection ends the wait at once.
 */
const ANSWER_TIMEOUT_MS = 30_000;

const NO_ANSWER_MESSAGE =
  'The server didn’t answer, so this may not have gone through. Check whether it did before you try again.';

/**
 * Send the server a message, and call `onAnswer` with its answer. If none
 * comes, as when the connection has gone without the page having noticed yet,
 * that is one that refuses it, whose error says so.
 */
export function ask<E extends AnsweredEvent>(
  socket: TypedSocket,
  event: E,
  payload: Parameters<ClientToServerEvents[E]>[0],
  onAnswer: (answer: AdvanceResponse) => void,
): void {
  // TypeScript can't match a generic event's payload to its own message, so
  // the types are checked by this function's signature alone.
  (socket.timeout(ANSWER_TIMEOUT_MS).emit as (...args: unknown[]) => void)(
    event,
    payload,
    (noAnswer: Error | null, answer?: AdvanceResponse) =>
      onAnswer(noAnswer || !answer ? { ok: false, error: NO_ANSWER_MESSAGE } : answer),
  );
}
