/**
 * The shared clocks, for every consumer that needs a live-updating elapsed or
 * wall-clock value: one that ticks each second, for count-up timers and the
 * like, and one that ticks every 15 seconds, for times shown in minutes. A
 * third ticks every 10 seconds for polling the server (see `usePolled`), so
 * that everything polling asks at once.
 *
 * A clock advances by a single self-correcting `setTimeout` chain, rather
 * than each subscriber starting its own `setInterval`. The schedule is
 * aligned to the wall clock, at the start of a second or of a quarter of a
 * minute, so the tick never drifts further into a second over time — without
 * this, the displayed elapsed value could occasionally jump (e.g. "0:07"
 * straight to "0:09") because cumulative drift caused a single firing to
 * straddle two second-boundaries.
 *
 * The schedule is also gated on the listener set: the first subscription
 * starts the chain and the last unsubscription stops it. Modules that
 * import a clock but never mount it (test setups, lazy-loaded bundles)
 * therefore pay nothing.
 *
 * Consumers read the time stored by the latest tick, not the live clock.
 * `useSyncExternalStore` requires repeated reads to agree until the store
 * notifies its subscribers: React re-reads the snapshot after every commit
 * and forces another synchronous render if it has changed. A live reading
 * changes between those reads on any page slow enough for a render to span
 * its resolution, so each forced render would force another until React
 * aborted with "Maximum update depth exceeded". The stored time changes only
 * when a tick notifies the listeners, and a tick can't land between a forced
 * render and its re-check, which React runs synchronously; however slow
 * rendering gets, a commit forces at most one extra render.
 *
 * The stored time is truncated to the whole second, the finest resolution
 * any consumer displays, so a consumer that catches the clock up between
 * ticks (see `getSnapshot`) sees the same time a tick would have stored.
 */

import { useSyncExternalStore } from 'react';

/** The live wall-clock time, truncated to the whole second. */
function currentSecond() {
  return Math.floor(Date.now() / 1000) * 1000;
}

/** A clock ticking every so many seconds, from `createClock`. */
interface Clock {
  /** The hook that reads the clock, re-rendering its caller at each tick. */
  use: () => number;
  /** Call `listener` at each tick until the returned function is called. */
  subscribe: (listener: () => void) => () => void;
}

/** Make a clock ticking every `periodMs`, a whole number of seconds. */
function createClock(periodMs: number): Clock {
  const listeners = new Set<() => void>();
  let scheduledId: ReturnType<typeof setTimeout> | null = null;

  /** The time every consumer reads: the snapshot the hook returns. */
  let now = currentSecond();

  function scheduleTick() {
    // Aim for ~1ms past the next multiple of the period so the truncated time
    // is guaranteed to have reached it by the time the tick stores it.
    const delay = periodMs + 1 - (Date.now() % periodMs);
    scheduledId = setTimeout(() => {
      scheduledId = null;
      now = currentSecond();
      for (const listener of listeners) listener();
      // Keep ticking only while someone's still listening; the last
      // unsubscribe will have left `listeners` empty and we stop here.
      if (listeners.size > 0) scheduleTick();
    }, delay);
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (scheduledId === null) scheduleTick();
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0 && scheduledId !== null) {
        clearTimeout(scheduledId);
        scheduledId = null;
      }
    };
  }

  function getSnapshot() {
    // While nobody is subscribed the clock isn't ticking, so the stored time
    // may be long out of date; catch it up so a newly mounted consumer doesn't
    // paint a stale time. This can't restart the chain of forced renders:
    // React subscribes a consumer before re-reading its snapshot after a
    // commit.
    if (listeners.size === 0) now = currentSecond();
    return now;
  }

  return {
    use: () => useSyncExternalStore(subscribe, getSnapshot),
    subscribe,
  };
}

/**
 * Subscribe to the shared 1-second clock. Returns the current time in
 * epoch milliseconds, truncated to the whole second, and re-renders the
 * caller every second. The clock runs only while at least one consumer is
 * mounted.
 */
export const useNow = createClock(1000).use;

/**
 * Subscribe to the shared 15-second clock, which is like `useNow` but
 * re-renders the caller only every 15 seconds, so the time may be that far
 * behind. Use it for times shown in minutes, such as "5 min ago".
 */
export const useCoarseNow = createClock(15_000).use;

/** How often everything that polls the server asks it again. */
export const POLL_INTERVAL_MS = 10_000;

/**
 * Call `listener` every `POLL_INTERVAL_MS`, at the same moment as every other
 * listener, however long ago each subscribed, until the returned function is
 * called.
 */
export const onPollTick = createClock(POLL_INTERVAL_MS).subscribe;
