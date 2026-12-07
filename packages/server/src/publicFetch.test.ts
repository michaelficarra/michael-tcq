import { describe, it, expect, afterEach } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPublicFetcher, fetchPublicText, isPublicAddress, PublicFetchError } from './publicFetch.js';

const OPTIONS = { maxBytes: 1024, timeoutMs: 2_000 };

describe('isPublicAddress', () => {
  it.each([
    // IPv4: public unicast.
    ['93.184.215.14', true],
    ['8.8.8.8', true],
    ['1.1.1.1', true],
    // IPv4: unspecified, loopback, private, shared, link-local (cloud
    // metadata), protocol-assignment, documentation, benchmarking,
    // multicast, reserved, and broadcast.
    ['0.0.0.0', false],
    ['127.0.0.1', false],
    ['127.255.255.254', false],
    ['10.1.2.3', false],
    ['172.16.0.1', false],
    ['172.31.255.255', false],
    ['192.168.1.1', false],
    ['100.64.0.1', false],
    ['169.254.169.254', false],
    ['192.0.0.1', false],
    ['192.0.2.1', false],
    ['198.18.0.1', false],
    ['198.51.100.1', false],
    ['203.0.113.1', false],
    ['224.0.0.1', false],
    ['240.0.0.1', false],
    ['255.255.255.255', false],
    // Just outside the private ranges.
    ['172.15.255.255', true],
    ['172.32.0.0', true],
    ['100.128.0.0', true],
    // IPv6: global unicast.
    ['2606:4700:4700::1111', true],
    ['2001:4860:4860::8888', true],
    // IPv6: unspecified, loopback, IPv4-mapped and -compatible, NAT64,
    // Teredo, documentation, 6to4, unique local, link-local, and multicast.
    ['::', false],
    ['::1', false],
    ['::ffff:127.0.0.1', false],
    ['::ffff:169.254.169.254', false],
    ['::ffff:8.8.8.8', false],
    ['::127.0.0.1', false],
    ['64:ff9b::a9fe:a9fe', false],
    ['2001::1', false],
    ['2001:db8::1', false],
    ['2002:7f00:1::1', false],
    ['fc00::1', false],
    ['fd12:3456::1', false],
    ['fe80::1', false],
    ['ff02::1', false],
  ])('%s → %s', (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected);
  });

  it('rejects anything that is not an IP address', () => {
    expect(isPublicAddress('example.com')).toBe(false);
    expect(isPublicAddress('')).toBe(false);
  });
});

/** Expect `promise` to reject with a `PublicFetchError` for `reason`. */
async function expectFailure(promise: Promise<unknown>, reason: PublicFetchError['reason']) {
  const error = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(PublicFetchError);
  expect((error as PublicFetchError).reason).toBe(reason);
}

describe('fetchPublicText URL rules', () => {
  it.each([
    'ftp://example.com/agenda.md',
    'file:///etc/passwd',
    'http://example.com:8080/agenda.md',
    'https://example.com:80/agenda.md',
    'http://127.0.0.1/agenda.md',
    'http://[::1]/agenda.md',
    'http://169.254.169.254/latest/meta-data/',
    // WHATWG URL parsing normalises these to 127.0.0.1.
    'http://2130706433/',
    'http://0x7f.1/',
    'http://localhost/agenda.md',
    'not a url',
  ])('refuses %s without connecting', async (url) => {
    await expectFailure(fetchPublicText(url, OPTIONS), 'disallowed');
  });
});

describe('fetchPublicText against a local server', () => {
  let server: Server | undefined;
  let requests: string[] = [];

  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = undefined;
  });

  /** Start a local server running `handler`, returning its base URL. */
  async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
    requests = [];
    server = createServer((req, res) => {
      requests.push(req.url ?? '');
      handler(req, res);
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  }

  /** A fetcher that allows only the loopback address, on any port. */
  const loopbackOnly = createPublicFetcher({
    isAllowedAddress: (address) => address === '127.0.0.1',
    allowNonDefaultPorts: true,
  });

  it('refuses loopback addresses under the default policy, by name or literal, without connecting', async () => {
    const base = await serve((_req, res) => res.end('secret'));
    const port = new URL(base).port;
    const strictAnyPort = createPublicFetcher({ isAllowedAddress: isPublicAddress, allowNonDefaultPorts: true });

    await expectFailure(strictAnyPort(`${base}/`, OPTIONS), 'disallowed');
    await expectFailure(strictAnyPort(`http://localhost:${port}/`, OPTIONS), 'disallowed');
    expect(requests).toEqual([]);
  });

  it('returns the body of an allowed address', async () => {
    const base = await serve((_req, res) => res.end('# Agenda\n\nä'));
    expect(await loopbackOnly(`${base}/agenda.md`, OPTIONS)).toBe('# Agenda\n\nä');
  });

  it('follows redirects, including relative ones', async () => {
    const base = await serve((req, res) => {
      if (req.url === '/start') res.writeHead(302, { Location: `${base}/middle` }).end();
      else if (req.url === '/middle') res.writeHead(301, { Location: '/end' }).end();
      else res.end('arrived');
    });
    expect(await loopbackOnly(`${base}/start`, OPTIONS)).toBe('arrived');
    expect(requests).toEqual(['/start', '/middle', '/end']);
  });

  it('checks every redirect target against the policy', async () => {
    const base = await serve((_req, res) => {
      res.writeHead(302, { Location: `http://127.0.0.2:${new URL(base).port}/internal` }).end();
    });
    await expectFailure(loopbackOnly(`${base}/start`, OPTIONS), 'disallowed');
    expect(requests).toEqual(['/start']);
  });

  it('checks every redirect target against the URL rules', async () => {
    const base = await serve((_req, res) => res.writeHead(302, { Location: 'file:///etc/passwd' }).end());
    await expectFailure(loopbackOnly(`${base}/start`, OPTIONS), 'disallowed');
  });

  it('gives up after too many redirects', async () => {
    const base = await serve((req, res) => res.writeHead(302, { Location: `${req.url}x` }).end());
    await expectFailure(loopbackOnly(`${base}/`, { ...OPTIONS, maxRedirects: 3 }), 'too-many-redirects');
    expect(requests).toHaveLength(4);
  });

  it('refuses a body larger than the byte cap, whether or not it declares its length', async () => {
    const base = await serve((req, res) => {
      if (req.url === '/declared') res.writeHead(200, { 'Content-Length': '2048' });
      res.end('x'.repeat(2048));
    });
    await expectFailure(loopbackOnly(`${base}/declared`, OPTIONS), 'too-large');

    const chunked = await serve((_req, res) => {
      res.write('x'.repeat(600));
      res.end('x'.repeat(600));
    });
    await expectFailure(loopbackOnly(`${chunked}/`, OPTIONS), 'too-large');
  });

  it('reports an error status without echoing the server', async () => {
    const base = await serve((_req, res) => {
      res.statusMessage = 'Internal details';
      res.writeHead(500).end('stack trace');
    });
    const error = await loopbackOnly(`${base}/`, OPTIONS).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(PublicFetchError);
    expect((error as PublicFetchError).reason).toBe('bad-status');
    expect((error as PublicFetchError).message).toBe('the server responded with status 500');
  });

  it('times out across all hops', async () => {
    const base = await serve((req, res) => {
      if (req.url === '/start') res.writeHead(302, { Location: '/slow' }).end();
      // Never responds.
    });
    await expectFailure(loopbackOnly(`${base}/start`, { ...OPTIONS, timeoutMs: 200 }), 'timeout');
    // Release the hung request so the server can close.
    server!.closeAllConnections();
  });
});
