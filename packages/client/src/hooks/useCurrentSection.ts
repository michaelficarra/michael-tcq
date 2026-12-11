/**
 * Which section of a long document the reader is on, for a contents list to
 * mark as they scroll (see `ContentsList`): the ID of the first section, in
 * document order, that crosses the top 30% of the screen. The Help tab's
 * guide and the Log tab use it.
 *
 * The sections are the elements within `root` marked `data-contents-section`.
 * Between sections, as while a part's heading crosses that band, the last
 * section found stays current, and before any section has reached it there
 * is none.
 *
 * The sections on the last screenful can't all be scrolled up to the band, so
 * the element marked `data-contents-end`, placed at the document's end, is
 * watched too. Once it comes into view, the current section is, in order of
 * preference:
 *
 * 1. the one the URL's fragment names, if it is on the screen, as the reader
 *    has just followed a link to it;
 * 2. the first section, if it is still at the top, as when the whole
 *    document fits on the screen;
 * 3. the last section.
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
    const elements = [...container.querySelectorAll<HTMLElement>('[data-contents-section]')];
    const end = container.querySelector('[data-contents-end]');
    const inBand = new Set<Element>();
    let atEnd = false;

    function currentSection(): HTMLElement | undefined {
      const top = elements.findIndex((element) => inBand.has(element));
      if (!atEnd) return elements[top];
      // With the end in view, so is everything from the top section down.
      const linked = elements.findIndex((element) => `#${element.id}` === window.location.hash);
      if (top !== -1 && linked >= top) return elements[linked];
      return top === 0 ? elements[0] : elements.at(-1);
    }

    function update() {
      const current = currentSection();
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

    // Following a link from 1 section on the last screenful to another
    // scrolls nothing, so neither observer would report it.
    window.addEventListener('hashchange', update);

    return () => {
      band.disconnect();
      ending.disconnect();
      window.removeEventListener('hashchange', update);
    };
  }, [root, sections]);

  return state !== null && state.root === root ? state.id : null;
}
