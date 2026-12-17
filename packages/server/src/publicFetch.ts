/**
 * Fetching text from an address a user supplied (agenda import by URL),
 * without letting them reach anything that isn't on the public internet.
 *
 * The server runs with host networking next to the cloud metadata service
 * and other internal endpoints, so a plain `fetch` of a user-chosen URL
 * would let any chair probe or read them. Instead:
 *
 * - only `http:` and `https:` URLs on their default ports are fetched;
 * - every address a hostname resolves to must be public unicast (see
 *   `isPublicAddress`), checked in the socket's own DNS lookup, so the
 *   address checked is the address connected to (no DNS rebinding);
 * - redirects are followed by hand, each hop held to the same rules, and
 *   the timeout and byte cap span all hops;
 * - failures are reported generically, never echoing the remote server.
 */

import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** Why a fetch failed. Each comes with a message safe to show the user. */
export type PublicFetchFailure =
  /** The URL, or an address it resolves to, isn't allowed. */
  | 'disallowed'
  | 'too-large'
  | 'timeout'
  | 'too-many-redirects'
  /** The final response had a non-2xx status. */
  | 'bad-status'
  /** Anything else: DNS failure, connection refused, reset, etc. */
  | 'network';

/**
 * A failed `fetchPublicText`, with a generic, user-safe `message`. Its `cause`,
 * if any, is for the server's log alone.
 */
export class PublicFetchError extends Error {
  constructor(
    readonly reason: PublicFetchFailure,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'PublicFetchError';
  }
}

export interface PublicFetchOptions {
  /** The most bytes of body accepted, after following redirects. */
  maxBytes: number;
  /** The time allowed for the whole fetch, redirects included. */
  timeoutMs: number;
  /** The most redirects followed. */
  maxRedirects?: number;
}

/** Fetch a URL's body as UTF-8 text, or throw a `PublicFetchError`. */
export type PublicFetcher = (url: string, options: PublicFetchOptions) => Promise<string>;

/**
 * Which addresses and URLs a fetcher may reach. Production uses
 * `isPublicAddress` and default ports only; tests loosen this to reach a
 * local server.
 */
export interface PublicFetchPolicy {
  isAllowedAddress: (address: string) => boolean;
  allowNonDefaultPorts?: boolean;
}

const DEFAULT_MAX_REDIRECTS = 5;

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const DISALLOWED_MESSAGE = 'You can only import from a public web address, on the standard port.';

/**
 * IPv4 ranges that aren't public unicast: unspecified ("this network"),
 * private, shared (CGNAT), loopback, link-local (including the cloud
 * metadata service), IETF protocol assignments, documentation, the
 * deprecated 6to4 relay anycast, benchmarking, multicast, and reserved
 * (including broadcast).
 */
const NON_PUBLIC_IPV4: [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

/**
 * Parts of the IPv6 global unicast range (`2000::/3`) that aren't public
 * unicast: IETF protocol assignments (including Teredo, which embeds an
 * IPv4 address), documentation, and 6to4 (which embeds one too).
 */
const NON_PUBLIC_IPV6_GLOBAL: [string, number][] = [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
];

const nonPublicIpv4 = new BlockList();
for (const [network, prefix] of NON_PUBLIC_IPV4) nonPublicIpv4.addSubnet(network, prefix, 'ipv4');

const ipv6GlobalUnicast = new BlockList();
ipv6GlobalUnicast.addSubnet('2000::', 3, 'ipv6');

const nonPublicIpv6Global = new BlockList();
for (const [network, prefix] of NON_PUBLIC_IPV6_GLOBAL) nonPublicIpv6Global.addSubnet(network, prefix, 'ipv6');

/**
 * Whether `address` is a public unicast IP address. IPv6 addresses must lie
 * in the global unicast range, which also rules out every form that embeds
 * an IPv4 address (mapped, compatible, NAT64) rather than judging the
 * embedded address: none is needed to reach a public host.
 */
export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !nonPublicIpv4.check(address, 'ipv4');
    case 6:
      return ipv6GlobalUnicast.check(address, 'ipv6') && !nonPublicIpv6Global.check(address, 'ipv6');
    default:
      return false;
  }
}

/**
 * A DNS lookup for outgoing sockets that fails unless every address the
 * hostname resolves to is allowed. Supports both shapes of the lookup
 * contract: `all: true` (used by Node's happy-eyeballs connect) and a
 * single address.
 */
function guardedLookup(policy: PublicFetchPolicy): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (err, addresses: LookupAddress[]) => {
      if (err) {
        callback(err, '', 0);
        return;
      }
      if (addresses.length === 0 || !addresses.every((a) => policy.isAllowedAddress(a.address))) {
        callback(new PublicFetchError('disallowed', DISALLOWED_MESSAGE), '', 0);
        return;
      }
      if (options.all) {
        (callback as unknown as (err: null, addresses: LookupAddress[]) => void)(null, addresses);
      } else {
        callback(null, addresses[0].address, addresses[0].family);
      }
    });
  };
}

/**
 * Parse and check a URL against everything that can be judged without a
 * DNS lookup: the scheme, the port, and (when the host is an IP literal,
 * which bypasses the lookup) the address.
 */
function checkUrl(raw: string, base: URL | undefined, policy: PublicFetchPolicy): URL {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw new PublicFetchError('disallowed', DISALLOWED_MESSAGE);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new PublicFetchError('disallowed', DISALLOWED_MESSAGE);
  }
  // `URL` normalises an explicit default port to ''.
  if (url.port !== '' && !policy.allowNonDefaultPorts) {
    throw new PublicFetchError('disallowed', DISALLOWED_MESSAGE);
  }
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  if (isIP(host) && !policy.isAllowedAddress(host)) {
    throw new PublicFetchError('disallowed', DISALLOWED_MESSAGE);
  }
  return url;
}

/** One request, resolving with the response once its headers arrive. */
function request(url: URL, lookup: LookupFunction, signal: AbortSignal): Promise<http.IncomingMessage> {
  const client = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.get(url, { lookup, signal, headers: { 'User-Agent': 'TCQ' } }, resolve);
    req.on('error', reject);
  });
}

/** Read a response body, refusing more than `maxBytes`. */
async function readBody(response: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    response.destroy();
    throw new PublicFetchError('too-large', 'the document is too large');
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response) {
    total += (chunk as Buffer).byteLength;
    if (total > maxBytes) {
      response.destroy();
      throw new PublicFetchError('too-large', 'the document is too large');
    }
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** Map a failure from the request machinery to a `PublicFetchError`. */
function toPublicFetchError(err: unknown, signal: AbortSignal): PublicFetchError {
  if (err instanceof PublicFetchError) return err;
  if (signal.aborted) return new PublicFetchError('timeout', 'the site took too long to answer');
  return new PublicFetchError('network', 'the site couldn’t be reached', { cause: err });
}

/** Build a fetcher that enforces `policy`. Exported for tests. */
export function createPublicFetcher(policy: PublicFetchPolicy): PublicFetcher {
  const lookup = guardedLookup(policy);
  return async (rawUrl, { maxBytes, timeoutMs, maxRedirects = DEFAULT_MAX_REDIRECTS }) => {
    const signal = AbortSignal.timeout(timeoutMs);
    let url = checkUrl(rawUrl, undefined, policy);
    try {
      for (let redirects = 0; ; redirects++) {
        const response = await request(url, lookup, signal);
        const status = response.statusCode ?? 0;
        const location = response.headers.location;
        if (REDIRECT_STATUSES.has(status) && location) {
          response.destroy();
          if (redirects >= maxRedirects) {
            throw new PublicFetchError('too-many-redirects', 'the address redirects too many times');
          }
          url = checkUrl(location, url, policy);
          continue;
        }
        if (status < 200 || status >= 300) {
          response.destroy();
          throw new PublicFetchError('bad-status', `the site answered with status ${status}`);
        }
        return new TextDecoder().decode(await readBody(response, maxBytes));
      }
    } catch (err) {
      throw toPublicFetchError(err, signal);
    }
  };
}

let fetcher: PublicFetcher = createPublicFetcher({ isAllowedAddress: isPublicAddress });

/**
 * Fetch a user-supplied URL's body as text, reaching only public
 * addresses (see the module comment). Throws a `PublicFetchError`.
 */
export function fetchPublicText(url: string, options: PublicFetchOptions): Promise<string> {
  return fetcher(url, options);
}

/** Replace what `fetchPublicText` does. Returns a restorer. Tests only. */
export function setPublicFetchForTesting(impl: PublicFetcher): () => void {
  const previous = fetcher;
  fetcher = impl;
  return () => {
    fetcher = previous;
  };
}
