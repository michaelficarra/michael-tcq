import type { IncomingMessage } from 'node:http';

/**
 * Whether a request to open a Socket.IO connection comes from a page of
 * another origin, which could otherwise act in meetings as whoever is signed
 * in to TCQ in that browser.
 *
 * Browsers let any page open a WebSocket to anywhere, as the same-origin
 * policy and CORS don't cover them. Nor does the session cookie's `SameSite`
 * stop all of them, as browsers send the cookie from any page of the same
 * site, which takes in every other subdomain of the registered domain, and
 * that domain itself.
 *
 * A page's own origin has the host that the request is for, whatever TCQ is
 * deployed as. Both Caddy and the Vite dev server pass on the `Host` header as
 * the browser sent it. A client that isn't a page sends no `Origin`, and has
 * no one's cookies but its own.
 */
export function isFromAnotherOrigin(req: IncomingMessage): boolean {
  const { origin, host } = req.headers;
  if (origin === undefined) return false;
  // A page without an origin to name, such as a sandboxed frame, sends "null", which isn't a URL.
  const page = URL.parse(origin);
  return page === null || page.host !== host;
}
