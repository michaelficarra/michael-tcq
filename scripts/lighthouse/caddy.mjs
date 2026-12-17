// Stands in for Caddy, which is in front of the server in production.
//
// The server leaves compression to Caddy (see `caddyfile` in
// scripts/setup.sh), so measured directly, its pages would weigh about 3 times
// what participants download. Running Caddy itself would need its Docker image,
// and CI would then fail whenever that couldn't be pulled.
//
// This does what the Caddyfile does that a page's speed depends on, so keep it
// in step with that. It can't tell whether the Caddyfile still does so: without
// `encode` there, production would be slower, and nothing here would notice.
// It also speaks plain HTTP/1.1, where Caddy offers HTTP/2 and HTTP/3 over TLS,
// so ignore what Lighthouse says about the protocol.

import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { pipeline } from 'node:stream';
import { createGzip, createZstdCompress } from 'node:zlib';

/** What `encode zstd gzip` compresses with, the one it prefers first. */
const ENCODERS = [
  ['zstd', () => createZstdCompress()],
  // Caddy's default level.
  ['gzip', () => createGzip({ level: 5 })],
];

/** The types, of those that TCQ serves, that Caddy compresses by default. */
const COMPRESSIBLE = /^(text\/|application\/(javascript|json|manifest\+json)|image\/svg\+xml)/;

/** Caddy leaves anything shorter than this alone, in bytes. */
const MIN_LENGTH = 512;

/** The encoding to send a response in, as an entry of `ENCODERS`, or undefined to send it as it is. */
function encoderFor(req, upstream) {
  const { 'content-type': type = '', 'content-length': length, 'content-encoding': encoded } = upstream.headers;
  // A response without a body, as to a HEAD request or a 304, has nothing to compress.
  if (req.method === 'HEAD' || upstream.statusCode === 204 || upstream.statusCode === 304) return undefined;
  if (encoded !== undefined || !COMPRESSIBLE.test(type) || Number(length ?? Infinity) < MIN_LENGTH) return undefined;
  const accepted = (req.headers['accept-encoding'] ?? '').split(',').map((encoding) => encoding.split(';')[0].trim());
  return ENCODERS.find(([name]) => accepted.includes(name));
}

/**
 * Listen on `port` of localhost, passing every request on to the server on
 * `serverPort`. Resolves once it is listening, with a function that stops it.
 */
export async function startCaddy(port, serverPort) {
  const upstreamAddress = { host: 'localhost', port: serverPort };

  const proxy = createServer((req, res) => {
    // The headers go on as they came, `Host` included, as the server opens a
    // socket only for a page of the host that the request names.
    const { method, url: path, headers } = req;
    const passedOn = request({ ...upstreamAddress, method, path, headers }, (upstream) => {
      // The browser may have given up on it already, as when it leaves the page.
      if (res.destroyed) {
        upstream.destroy();
        return;
      }
      const encoder = encoderFor(req, upstream);
      const responseHeaders = { ...upstream.headers };
      if (encoder) {
        delete responseHeaders['content-length'];
        responseHeaders['content-encoding'] = encoder[0];
        responseHeaders.vary = 'Accept-Encoding';
      }
      res.writeHead(upstream.statusCode, responseHeaders);
      // Whichever side goes away first, `pipeline` closes the others.
      pipeline([upstream, ...(encoder ? [encoder[1]()] : []), res], () => {});
    });
    passedOn.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.pipe(passedOn);
  });

  // A WebSocket starts as a request to upgrade, and is then passed on byte for
  // byte, compressed or not as the server and the browser agree.
  proxy.on('upgrade', (req, socket, head) => {
    const upstream = connect(upstreamAddress, () => {
      const headers = [];
      for (let i = 0; i < req.rawHeaders.length; i += 2) headers.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      upstream.write([`${req.method} ${req.url} HTTP/1.1`, ...headers, '', ''].join('\r\n'));
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    for (const [side, other] of [
      [socket, upstream],
      [upstream, socket],
    ]) {
      // An error always closes the side that has it.
      side.on('error', () => {});
      side.on('close', () => other.destroy());
    }
  });

  await new Promise((resolve, reject) => {
    proxy.once('error', reject);
    proxy.listen({ host: 'localhost', port }, resolve);
  });
  return () => {
    proxy.close();
    proxy.closeAllConnections();
  };
}
