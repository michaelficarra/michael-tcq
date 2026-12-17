import type { Request, Response, NextFunction } from 'express';

/**
 * Sets security-related response headers on every response.
 *
 * Referrer-Policy `strict-origin-when-cross-origin` means cross-origin
 * navigations only carry the origin (not the full URL) in the Referer header,
 * so a meeting link — whose ID lives in the path — is never leaked to a
 * third-party site a user clicks through to. Same-origin navigations still
 * get the full URL. This matches the modern browser default, but we send it
 * explicitly so the policy holds across older user agents and any proxy that
 * might otherwise strip or alter it.
 *
 * Content-Security-Policy `frame-ancestors 'none'` keeps every other page from
 * showing TCQ in a frame, where it could trick someone into pressing TCQ's own
 * buttons. The session cookie's `SameSite` keeps TCQ signed out in a frame on
 * an unrelated site, but not on one that shares TCQ's registered domain.
 *
 * X-Content-Type-Options `nosniff` keeps browsers to the type that a response
 * says it has, so that nothing else, such as what users typed, runs as a script.
 *
 * Cross-Origin-Opener-Policy `same-origin` cuts a TCQ window off from a page
 * that opened it, which could otherwise watch it, or send it elsewhere. Nothing
 * here relies on such a link: signing in happens in the same window.
 *
 * Cross-Origin-Resource-Policy `same-origin` keeps other pages from loading
 * anything of TCQ's, as an image or a script, say, and learning something about
 * its user from what came back.
 *
 * Strict-Transport-Security tells browsers to only ever reach this origin over
 * HTTPS for the next year, defeating SSL-strip downgrade attempts. We only emit
 * it in production: prod sits behind Caddy's auto-HTTPS, whereas dev serves
 * plain HTTP on localhost, where an HSTS pin would wrongly force HTTPS onto
 * every other localhost service the developer runs.
 */
export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}
