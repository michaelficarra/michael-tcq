import { MAX_SENT_MESSAGE_BYTES, utf8ByteLength } from '@tcq/shared';

/**
 * Whether `payload` is sure to fit in one message to the server, which drops
 * the connection over a larger one. Only a queue given as text can be too large.
 */
export function fitsInOneMessage(payload: unknown): boolean {
  // JSON overstates the size of the MessagePack that the socket sends, so
  // anything that passes this fits.
  return utf8ByteLength(JSON.stringify(payload)) <= MAX_SENT_MESSAGE_BYTES;
}
