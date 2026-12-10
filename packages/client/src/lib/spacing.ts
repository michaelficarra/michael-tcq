/**
 * `steps` steps of Tailwind's spacing scale as a CSS length, as `size-4` and
 * the like measure them, for a size set inline rather than by a utility:
 * an avatar's. Such a size then follows the scale wherever it changes, as
 * on the presentation stage (`.tcq-stage` in index.css), where it grows with
 * the screen. Elsewhere a step is 0.25rem, 4px at the default text size.
 */
export function spacing(steps: number): string {
  return `calc(var(--spacing) * ${steps})`;
}
