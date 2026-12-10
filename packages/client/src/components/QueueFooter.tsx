/**
 * The rows at the foot of the Queue tab, below its scrolling content: the
 * running poll's bar on phones (`PollBar`), the entry buttons on phones
 * (`SpeakerControls`, docked), and the chair dock (`ChairDock`). QueuePanel
 * renders it as the last row of its tabpanel, so the rest of the tab scrolls
 * above it and nothing ever scrolls behind it.
 *
 * The footer casts one shadow up over the content, rather than each row its
 * own onto the row above. With no rows showing, it has no height, and the
 * shadow, inset by its negative spread, has nothing to show.
 *
 * The footer publishes its height as `--tcq-dock-height` (see
 * `usePublishedHeight`), which the toasts, fixed to the bottom of the
 * viewport, read to sit above it rather than on it. It is measured rather
 * than fixed because the dock wraps onto more rows on narrow screens, the
 * bar and the entry buttons show only on phones (the bar only while a poll
 * runs), and presentation mode leaves the dock out. It is a component of its
 * own so that it measures afresh each time QueuePanel mounts it, which it
 * does whenever the Queue tab is shown.
 */

import { useRef, type ReactNode } from 'react';
import { usePublishedHeight } from '../hooks/usePublishedHeight.js';

export function QueueFooter({ children }: { children: ReactNode }) {
  const footerRef = useRef<HTMLDivElement>(null);
  usePublishedHeight(footerRef, '--tcq-dock-height');

  return (
    <div ref={footerRef} className="shrink-0 shadow-[0_-4px_6px_-2px_rgb(0_0_0/0.06)]">
      {children}
    </div>
  );
}
