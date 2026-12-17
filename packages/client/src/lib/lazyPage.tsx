/**
 * Pages kept out of the app's main bundle, which load when first shown, or
 * sooner if asked to. The preferences dialog is one too, as far as this goes.
 *
 * `React.lazy` would do this, but it shows its Suspense boundary's fallback
 * the first time it renders, however long ago its code arrived, and React
 * then keeps the fallback for at least 300 ms, so that loading screens don't
 * flicker. Read with `use` from a promise that says how it settled, a page
 * whose code has arrived renders at once. A page that is waited for with
 * `useLoaded` before it is rendered, rather than in a Suspense boundary,
 * therefore appears as soon as its code arrives.
 */

import { use, useSyncExternalStore, type ComponentType } from 'react';
import { loadChunk } from './loadChunk.js';

/** A page whose code is loaded on demand (see `lazyPage`). */
export interface LazyPage {
  /** Start loading the page's code, unless it already has, as for a page about to be shown. */
  load: () => Promise<ComponentType>;
  /** The page, which suspends until its code has arrived. */
  Page: ComponentType;
  /**
   * Whether the page's code has arrived, or failed to, re-rendering its caller
   * when it does. Starts loading it, as `load` does.
   */
  useLoaded: () => boolean;
}

/** Make the page whose component `load` imports (see `loadChunk`). */
export function lazyPage(load: () => Promise<ComponentType>): LazyPage {
  let loading: Promise<ComponentType> | undefined;
  let settled = false;
  // Callers of `useLoaded` waiting for the code.
  const listeners = new Set<() => void>();

  function start() {
    if (!loading) {
      const promise = loadChunk(load);
      // Says how it settled in the fields that React's `use` reads, which
      // React fills in itself only for a promise that it was given unsettled.
      const settle = (fields: object) => {
        Object.assign(promise, fields);
        settled = true;
        for (const listener of listeners) listener();
      };
      promise.then(
        (value) => settle({ status: 'fulfilled', value }),
        (reason: unknown) => settle({ status: 'rejected', reason }),
      );
      loading = promise;
    }
    return loading;
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function useLoaded() {
    start();
    return useSyncExternalStore(subscribe, () => settled);
  }

  function Page() {
    const Loaded = use(start());
    return <Loaded />;
  }

  return { load: start, Page, useLoaded };
}
