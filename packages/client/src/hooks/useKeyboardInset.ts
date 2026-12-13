/**
 * Publishes how much of the bottom of the page an on-screen keyboard covers,
 * in CSS pixels, as `--tcq-keyboard-inset` on the root element, for as long as
 * the calling component is mounted. `.tcq-sheet` in index.css reads it, to
 * stay above the keyboard.
 *
 * Phones lay the keyboard over the page without resizing it, so something
 * fixed to the bottom of the page is underneath. They do shrink the visual
 * viewport, the part of the page in view, and may also move it down the page,
 * to keep the focused field in sight. What is left below it is the keyboard's.
 * The `interactive-widget` setting of the viewport's `<meta>` would have the
 * browser resize the page instead, but Safari doesn't have it, and elsewhere
 * it would bring the rows along the foot of the page up above the keyboard
 * whenever anything is typed.
 *
 * Zooming in shrinks the visual viewport too, so the keyboard isn't measured
 * while the page is zoomed. Without a visual viewport, as in jsdom, nothing is
 * published.
 */

import { useEffect } from 'react';

const PROPERTY = '--tcq-keyboard-inset';

export function useKeyboardInset(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const measure = () => {
      const below = viewport.scale === 1 ? window.innerHeight - viewport.offsetTop - viewport.height : 0;
      root.style.setProperty(PROPERTY, `${Math.max(0, Math.round(below))}px`);
    };
    measure();
    viewport.addEventListener('resize', measure);
    viewport.addEventListener('scroll', measure);
    return () => {
      viewport.removeEventListener('resize', measure);
      viewport.removeEventListener('scroll', measure);
      root.style.removeProperty(PROPERTY);
    };
  }, []);
}
