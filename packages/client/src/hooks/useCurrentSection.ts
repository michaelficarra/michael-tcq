/**
 * Which section of a long document the reader is on, for a contents list to
 * mark as they scroll (see `ContentsList`). The Help tab's guide, the Log tab,
 * and the Agenda tab use it. `sectionInView` has the rule; this measures where
 * the sections are, whenever they may have moved: as the tab scrolls, and as
 * the tab or the document changes size.
 *
 * The elements within `root` marked `data-contents-section` make up the
 * sections, each naming the ID of the section it belongs to. A section is 1
 * element in the guide and the Log. In the agenda, whose rows are a flat list,
 * it is a run of them: a session's header and the items below it. It reaches
 * from the top of its first element to the bottom of its last.
 *
 * The URL's fragment names the section whose link was last followed, or
 * opened. That counts only at the end of the document, as anywhere else the
 * link has brought the section to the top, where the rule finds it.
 *
 * `sections` names the sections rendered, and the elements of each, so that
 * they are found again when they change, as when a participant becomes a chair
 * and the guide gains a part. It finds nothing while `root` is null, or isn't
 * in a tab's scroller (`data-tab-scroller`), nor without `ResizeObserver`, as
 * in jsdom.
 */

import { useEffect, useState } from 'react';
import { sectionInView } from '../lib/sectionInView.js';

export function useCurrentSection(root: HTMLElement | null, sections: string): string | null {
  // Tagged with the root it was found in, as in useOutOfView, so that a new
  // root doesn't carry the last one's answer with it.
  const [state, setState] = useState<{ root: HTMLElement; id: string | null } | null>(null);

  useEffect(() => {
    const scroller = root?.closest<HTMLElement>('[data-tab-scroller]');
    if (!root || !scroller || typeof ResizeObserver === 'undefined') return;

    /** The first and last elements of each section, by its ID, in document order. */
    const ends = new Map<string, { first: HTMLElement; last: HTMLElement }>();
    for (const element of root.querySelectorAll<HTMLElement>('[data-contents-section]')) {
      const id = element.dataset.contentsSection!;
      ends.set(id, { first: ends.get(id)?.first ?? element, last: element });
    }

    const update = () => {
      const { scrollTop, scrollHeight, clientHeight } = scroller;
      const { top } = scroller.getBoundingClientRect();
      const boxes = Array.from(ends, ([id, { first, last }]) => ({
        id,
        top: first.getBoundingClientRect().top,
        bottom: last.getBoundingClientRect().bottom,
      }));
      // Within a pixel, as the scroll position can be fractional and the heights can't.
      const atEnd = scrollTop + clientHeight >= scrollHeight - 1;
      const linkedId = atEnd ? window.location.hash.slice(1) : undefined;
      const id = sectionInView(boxes, { top, bottom: top + clientHeight }, linkedId);
      // The same state when nothing has changed, as at most scrolls, so that nothing is drawn again.
      setState((prev) => (prev?.root === root && prev.id === id ? prev : { root, id }));
    };

    scroller.addEventListener('scroll', update, { passive: true });
    // Also reports the sizes it starts with, which makes the first measurement.
    const resizes = new ResizeObserver(update);
    resizes.observe(scroller);
    resizes.observe(root);
    // Following a link from 1 section on the last screenful to another scrolls nothing.
    window.addEventListener('hashchange', update);

    return () => {
      scroller.removeEventListener('scroll', update);
      resizes.disconnect();
      window.removeEventListener('hashchange', update);
    };
  }, [root, sections]);

  return state !== null && state.root === root ? state.id : null;
}
