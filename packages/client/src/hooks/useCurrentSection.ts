/**
 * Which section of a long document the reader is on, for a contents list to
 * mark as they scroll (see `ContentsList`): the ID of the first section, in
 * document order, that crosses the top 30% of the screen. The Help tab's
 * guide, the Log tab, and the Agenda tab use it.
 *
 * The elements within `root` marked `data-contents-section` make up the
 * sections, each naming the ID of the section it belongs to. A section is 1
 * element in the guide and the Log. In the agenda, whose rows are a flat list,
 * it is a run of them: a session's header and the items below it. Every row is
 * marked, as the header alone would be missed by a reader who scrolls up into
 * the session's items. An empty name is for elements that belong to no section,
 * such as the items above the first session, and while one of them is the first
 * in the band there is no current section.
 *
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
  // root doesn't carry the last one's answer with it. The ID is empty while
  // the reader is on an element that belongs to no section.
  const [state, setState] = useState<{ root: HTMLElement; id: string } | null>(null);

  useEffect(() => {
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const container = root;
    const elements = [...container.querySelectorAll<HTMLElement>('[data-contents-section]')];
    const sectionOf = (element: HTMLElement) => element.dataset.contentsSection!;
    /** The ID of each section, once, in document order. */
    const ids = [...new Set(elements.map(sectionOf))];
    const end = container.querySelector('[data-contents-end]');
    const inBand = new Set<Element>();
    let atEnd = false;

    function currentSection(): string | undefined {
      const first = elements.find((element) => inBand.has(element));
      const top = first ? ids.indexOf(sectionOf(first)) : -1;
      if (!atEnd) return ids[top];
      // With the end in view, so is everything from the top section down.
      const linked = ids.indexOf(window.location.hash.slice(1));
      if (top !== -1 && linked >= top) return ids[linked];
      return top === 0 ? ids[0] : ids.at(-1);
    }

    function update() {
      const id = currentSection();
      if (id !== undefined) setState({ root: container, id });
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

  return state !== null && state.root === root && state.id !== '' ? state.id : null;
}
