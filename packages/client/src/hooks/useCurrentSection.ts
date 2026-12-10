/**
 * Which section of a long document the reader is on, for a contents list to
 * mark as they scroll: the ID of the first section, in document order, that
 * crosses the top 30% of the screen. The Help tab's guide uses it.
 *
 * The sections are the elements within `root` marked `data-guide-section`.
 * Between sections, as while a part's heading crosses that band, the last
 * section found stays current, and before any section has reached it there
 * is none. A short last section may never reach the band, as the document
 * can't scroll it that far, so once the element marked `data-guide-end`,
 * placed at the document's end, comes into view, the last section is
 * current instead.
 *
 * The observers use the viewport as their root, which the page's scrolling
 * container clips, so the band starts below the navigation bar. `sections`
 * names the sections rendered, so that the observers start again when they
 * change, as when a participant becomes a chair and the guide gains a part.
 * It watches nothing while `root` is null, nor without
 * `IntersectionObserver`, as in jsdom.
 */

import { useEffect, useState } from 'react';

export function useCurrentSection(root: HTMLElement | null, sections: string): string | null {
  // Tagged with the root it was found in, as in useOutOfView, so that a new
  // root doesn't carry the last one's answer with it.
  const [state, setState] = useState<{ root: HTMLElement; id: string } | null>(null);

  useEffect(() => {
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const container = root;
    const elements = [...container.querySelectorAll<HTMLElement>('[data-guide-section]')];
    const end = container.querySelector('[data-guide-end]');
    const inBand = new Set<Element>();
    let atEnd = false;

    function update() {
      const current = atEnd ? elements.at(-1) : elements.find((element) => inBand.has(element));
      if (current) setState({ root: container, id: current.id });
    }

    const band = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) inBand.add(entry.target);
          else inBand.delete(entry.target);
        }
        update();
      },
      { rootMargin: '0px 0px -70% 0px' },
    );
    for (const element of elements) band.observe(element);

    const ending = new IntersectionObserver((entries) => {
      atEnd = entries.at(-1)?.isIntersecting ?? atEnd;
      update();
    });
    if (end) ending.observe(end);

    return () => {
      band.disconnect();
      ending.disconnect();
    };
  }, [root, sections]);

  return state !== null && state.root === root ? state.id : null;
}
