/**
 * The rows at the foot of the Queue tab, below its scrolling content: the
 * running poll's bar on phones (`PollBar`) and the chair dock (`ChairDock`).
 * QueuePanel renders it as the last row of its tabpanel, so the rest of the
 * tab scrolls above it and nothing ever scrolls behind it.
 *
 * The footer publishes its height as `--tcq-dock-height` on the root element
 * for as long as it is mounted, which the toasts, fixed to the bottom of the
 * viewport, read to sit above it rather than on it. It is measured rather
 * than fixed because the dock wraps onto more rows on narrow screens, the
 * bar shows only on phones while a poll runs, and presentation mode leaves
 * the dock out. It is a component of its own so that it measures afresh each
 * time QueuePanel mounts it, which it does whenever the Queue tab is shown.
 */

import { useEffect, useRef, type ReactNode } from 'react';

export function QueueFooter({ children }: { children: ReactNode }) {
  const footerRef = useRef<HTMLDivElement>(null);

  // ResizeObserver is absent in jsdom, so guard it.
  useEffect(() => {
    const el = footerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const observer = new ResizeObserver(() => root.style.setProperty('--tcq-dock-height', `${el.offsetHeight}px`));
    observer.observe(el);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--tcq-dock-height');
    };
  }, []);

  return (
    <div ref={footerRef} className="shrink-0">
      {children}
    </div>
  );
}
