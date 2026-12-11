/**
 * How many milliseconds to wait before trying again, after `failures` failed
 * attempts in a row: about 1 second, doubling up to about 30. Each wait is up
 * to a quarter shorter, at random, so that when a server restarts, the pages
 * that were connected to it don't all come back at the same moment.
 */
export function retryDelay(failures: number): number {
  return Math.min(1000 * 2 ** (failures - 1), 30_000) * (1 - Math.random() / 4);
}
