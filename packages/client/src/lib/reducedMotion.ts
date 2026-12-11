/**
 * For motion that a script starts, such as smooth scrolling. What CSS animates
 * uses the same media query, as Tailwind's `motion-safe:` and `motion-reduce:`.
 */

/** Whether the user has asked for less motion. */
export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
