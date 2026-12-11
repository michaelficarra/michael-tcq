/**
 * Self-tests for the mock socket harness — they pin down the contract
 * the production hook tests rely on (synchronous deliver, recorded
 * emits, listener count tracking, disconnect bookkeeping).
 */

import { describe, expect, it, vi } from 'vitest';
import { createMockSocket } from './mockSocket.js';

describe('mockSocket', () => {
  it('delivers events synchronously to listeners attached via `on`', () => {
    const harness = createMockSocket();
    const listener = vi.fn();
    harness.socket.on('queue:removed', listener);

    harness.deliver('queue:removed', { id: 'q1' });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({ id: 'q1' });
  });

  it('records outbound emits in arrival order', () => {
    const harness = createMockSocket();

    harness.socket.emit('queue:remove', { id: 'q1' });
    harness.socket.emit('queue:setClosed', { closed: true });

    expect([...harness.emitted]).toEqual([
      { event: 'queue:remove', args: [{ id: 'q1' }] },
      { event: 'queue:setClosed', args: [{ closed: true }] },
    ]);
  });

  it('off removes a listener so subsequent delivers do not fire it', () => {
    const harness = createMockSocket();
    const listener = vi.fn();
    harness.socket.on('queue:removed', listener);
    harness.socket.off('queue:removed', listener);

    harness.deliver('queue:removed');

    expect(listener).not.toHaveBeenCalled();
  });

  it('disconnect sets the flag and fires the disconnect event', () => {
    const harness = createMockSocket();
    const listener = vi.fn();
    harness.socket.on('disconnect', listener);

    expect(harness.disconnected).toBe(false);
    harness.socket.disconnect();

    expect(harness.disconnected).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('listenerCount reflects attached listeners for unmount assertions', () => {
    const harness = createMockSocket();
    const listenerA = vi.fn();
    const listenerB = vi.fn();

    harness.socket.on('queue:removed', listenerA);
    harness.socket.on('queue:removed', listenerB);
    expect(harness.listenerCount('queue:removed')).toBe(2);

    harness.socket.off('queue:removed', listenerA);
    expect(harness.listenerCount('queue:removed')).toBe(1);
  });
});
