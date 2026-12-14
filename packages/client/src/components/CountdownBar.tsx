/**
 * Pictures the time left before something goes by itself, as a bar along the
 * bottom edge of its nearest positioned ancestor that shrinks to nothing (see
 * `.tcq-countdown` in index.css). It only pictures it: `useCountdown` keeps the
 * time, and the 2 stay together by being mounted, and paused, together.
 */

import { useState } from 'react';
import type { Countdown } from '../hooks/useCountdown.js';
import { meterFill } from '../lib/meterStyles.js';

interface CountdownBarProps {
  countdown: Countdown;
  /** Whether the countdown is stopped for now. */
  paused: boolean;
  /** Classes for the bar's colour. */
  className: string;
}

export function CountdownBar({ countdown, paused, className }: CountdownBarProps) {
  const { durationMs } = countdown;
  // How far it had got as the bar was first drawn.
  const [elapsedMs] = useState(() => durationMs - countdown.remainingMs);
  return (
    <span
      aria-hidden="true"
      data-paused={paused || undefined}
      className={`tcq-countdown ${meterFill} ${className}`}
      style={
        {
          '--countdown-duration': `${durationMs}ms`,
          '--countdown-seconds': Math.ceil(durationMs / 1000),
          '--countdown-elapsed': `${elapsedMs}ms`,
        } as React.CSSProperties
      }
    />
  );
}
