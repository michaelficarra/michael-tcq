/**
 * The parts that the presented tabs share: the stage each is drawn on, and
 * the line along its bottom edge.
 */

import type { ReactNode } from 'react';
import { useMeetingState } from '../contexts/MeetingContext.js';
import { ConnectionStatus } from './ConnectionStatus.js';

/**
 * A tab as presentation mode draws it, for a room to read off a projector:
 * what it holds fills the screen, laid out in a column, at a scale that grows
 * with the screen (see `.tcq-stage` in index.css). It clips what runs past
 * the bottom, so what can run long must scroll, or leave something out.
 */
export function PresentedStage({ children }: { children: ReactNode }) {
  return (
    <div className="tcq-stage relative flex h-full min-w-0 flex-1 flex-col gap-3 overflow-hidden px-6 pt-4 pb-3">
      {children}
    </div>
  );
}

/**
 * The line along the bottom of the stage: what more there is to say of the
 * tab, if anything, with the connection status, which the hidden nav would
 * otherwise carry, at its other end.
 */
export function PresentedBottomLine({ children }: { children?: ReactNode }) {
  const { connected, activeConnections } = useMeetingState();
  return (
    <div className="flex shrink-0 items-center justify-between gap-4 pt-1 text-stone-600 dark:text-stone-300">
      <span className="min-w-0 truncate">{children}</span>
      <ConnectionStatus connected={connected} activeConnections={activeConnections} />
    </div>
  );
}
