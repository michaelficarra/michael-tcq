/** The whole minutes typed in a field for an estimate, duration, or capacity, or undefined if it says none, or 0. */
export function parseMinutes(typed: string): number | undefined {
  const minutes = parseInt(typed, 10);
  return minutes > 0 ? minutes : undefined;
}
