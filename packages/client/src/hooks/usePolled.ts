/**
 * Keep up with something the server can only be asked for, such as the
 * admin's lists and the caller's meetings, by asking for it again at each
 * tick of the shared polling clock (see `onPollTick`).
 */

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { onPollTick } from '../lib/clock.js';

/**
 * Whether an answer has arrived. Until one has, having no data says nothing
 * about the server's. `failed` means that every request so far has failed;
 * they go on being made.
 */
export type PollStatus = 'loading' | 'failed' | 'loaded';

/** What `usePolled` returns. */
export interface Polled<T> {
  /**
   * The latest answer, or a change made since with `set`; `undefined` until
   * either. A request that fails leaves it as it was.
   */
  data: T | undefined;
  status: PollStatus;
  /**
   * Replace the data with the result of a change the page has made itself.
   * Answers to requests already under way are then ignored, as they may have
   * been read before the change; the next tick's request brings the server's
   * own copy.
   */
  set: Dispatch<SetStateAction<T | undefined>>;
}

/**
 * Ask for the JSON at `url` once mounted, and again at each tick of the
 * shared polling clock, until unmounted or nobody is signed in. An answer
 * older than what is already shown is ignored, as is a request that fails once
 * one has succeeded.
 */
export function usePolled<T>(url: string): Polled<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [status, setStatus] = useState<PollStatus>('loading');
  // Every request and every change from `set` is numbered in turn, and an
  // answer is shown only if nothing numbered after its request is shown yet.
  const issuedRef = useRef(0);
  const shownRef = useRef(0);

  useEffect(() => {
    // Abandons any requests still under way once unmounted.
    const unmounted = new AbortController();

    async function ask() {
      const number = ++issuedRef.current;
      let answer: T;
      try {
        const res = await fetch(url, { signal: unmounted.signal });
        // Nobody is signed in any more. Every answer would be the same until
        // somebody is, when the app shows the page afresh (see AuthContext).
        if (res.status === 401) stop();
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        answer = await res.json();
      } catch {
        if (!unmounted.signal.aborted) setStatus((status) => (status === 'loaded' ? status : 'failed'));
        return;
      }
      if (unmounted.signal.aborted || number < shownRef.current) return;
      shownRef.current = number;
      setData(answer);
      setStatus('loaded');
    }

    const stop = onPollTick(ask);
    ask();
    return () => {
      stop();
      unmounted.abort();
    };
  }, [url]);

  const set = useCallback<Dispatch<SetStateAction<T | undefined>>>((update) => {
    shownRef.current = ++issuedRef.current;
    setData(update);
  }, []);

  return { data, status, set };
}
