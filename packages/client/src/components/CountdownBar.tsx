/**
 * Pictures the time left before something goes by itself, as a bar along the
 * bottom edge of its nearest positioned ancestor that shrinks to nothing (see
 * `.tcq-countdown` in index.css). It only pictures it: `useCountdown` keeps the
 * time, and the 2 stay together by being mounted, and paused, together.
 */

interface CountdownBarProps {
  /** How long the whole countdown lasts. */
  durationMs: number;
  /** Whether the countdown is stopped for now. */
  paused: boolean;
  /** Classes for the bar's colour. */
  className: string;
}

export function CountdownBar({ durationMs, paused, className }: CountdownBarProps) {
  return (
    <span
      aria-hidden="true"
      data-paused={paused || undefined}
      className={`tcq-countdown ${className}`}
      style={
        {
          '--countdown-duration': `${durationMs}ms`,
          '--countdown-seconds': Math.ceil(durationMs / 1000),
        } as React.CSSProperties
      }
    />
  );
}
