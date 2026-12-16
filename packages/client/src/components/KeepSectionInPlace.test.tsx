import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import { TabScroller } from '../test/fakeReading.js';
import type { LogOrder } from '../lib/logSections.js';
import { KeepSectionInPlace } from './KeepSectionInPlace.js';

/** How far down the window the pretend screen starts, below the page's top bar, and how tall it is. */
const SCREEN_TOP = 50;
const SCREEN_HEIGHT = 500;

/** The height of each section, oldest first, of which the 3rd is taller than the screen. */
const HEIGHTS: Record<string, number> = { one: 100, two: 200, three: 800, four: 150 };
/** The height of what is above the sections. */
const ABOVE = 40;
/** The height of the field in each section, at its top. */
const FIELD_HEIGHT = 30;

function Minutes({ order }: { order: LogOrder }) {
  const [minutes, setMinutes] = useState<HTMLElement | null>(null);
  const names = Object.keys(HEIGHTS);
  if (order === 'newest-first') names.reverse();
  return (
    <div ref={setMinutes} data-testid="minutes">
      <KeepSectionInPlace minutes={minutes} order={order}>
        {names.map((name) => (
          <section key={name} id={name} data-contents-section={name}>
            <h3 id={`${name}-heading`}>{name}</h3>
            <textarea aria-label={name} />
          </section>
        ))}
      </KeepSectionInPlace>
    </div>
  );
}

const scroller = () => document.querySelector<HTMLElement>('[data-tab-scroller]')!;

/** How far below the top of the screen a section starts. */
const offsetOf = (name: string) => document.getElementById(name)!.getBoundingClientRect().top - SCREEN_TOP;

// jsdom has no layout, so this works out where each element is from the order
// that the sections are in, and how far down the document is scrolled.
beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const box = (top: number, height: number) => ({ top, bottom: top + height }) as DOMRect;
    if (this === scroller()) return box(SCREEN_TOP, SCREEN_HEIGHT);
    if (this.matches('section textarea')) return box(this.parentElement!.getBoundingClientRect().top, FIELD_HEIGHT);
    let top = SCREEN_TOP - scroller().scrollTop;
    if (this === screen.getByTestId('minutes')) return box(top, 5000);
    top += ABOVE;
    for (let before = this.previousElementSibling; before; before = before.previousElementSibling) {
      top += HEIGHTS[before.id];
    }
    return box(top, HEIGHTS[this.id]);
  });
});

afterEach(() => vi.restoreAllMocks());

/** Render the minutes newest first, and scroll down them by `scrollTop`. Returns a function that turns them round. */
function readNewestFirst(scrollTop: number) {
  const { rerender } = render(<Minutes order="newest-first" />, { wrapper: TabScroller });
  scroller().scrollTop = scrollTop;
  return () => rerender(<Minutes order="oldest-first" />);
}

describe('KeepSectionInPlace', () => {
  it('keeps the section being read where it was on the screen', () => {
    // Past `four`, `three`, and 10px of what is between, to the top of `two`.
    const turnRound = readNewestFirst(ABOVE + 150 + 800 - 10);
    expect(offsetOf('two')).toBe(10);
    turnRound();
    expect(offsetOf('two')).toBe(10);
  });

  it('keeps the reader as far into a section taller than the screen', () => {
    const turnRound = readNewestFirst(ABOVE + 150 + 250);
    expect(offsetOf('three')).toBe(-250);
    turnRound();
    expect(offsetOf('three')).toBe(-250);
  });

  it('keeps the section being written in instead, if there is one', () => {
    const turnRound = readNewestFirst(ABOVE + 150 + 800);
    screen.getByRole('textbox', { name: 'one' }).focus();
    expect(offsetOf('one')).toBe(200);
    turnRound();
    expect(offsetOf('one')).toBe(200);
  });

  it('keeps the section being read if the reader has scrolled away from the one being written in', () => {
    // Past `four`, with 10px of what is between, to the top of `three`, which fills the screen.
    const turnRound = readNewestFirst(ABOVE + 150 - 10);
    screen.getByRole('textbox', { name: 'one' }).focus();
    expect(offsetOf('one')).toBeGreaterThan(SCREEN_HEIGHT);
    expect(offsetOf('three')).toBe(10);
    turnRound();
    expect(offsetOf('three')).toBe(10);
  });

  it('keeps the section that is being written in from a dialog, whatever has the focus there', () => {
    const turnRound = readNewestFirst(ABOVE + 150 + 800);
    const dialog = document.createElement('dialog');
    dialog.innerHTML = '<textarea data-section-heading="one-heading"></textarea><button>Save</button>';
    document.body.append(dialog);
    onTestFinished(() => dialog.remove());
    dialog.showModal();
    dialog.querySelector('button')!.focus();
    expect(offsetOf('one')).toBe(200);
    turnRound();
    expect(offsetOf('one')).toBe(200);
  });

  it('stays at the top for a reader who is there', () => {
    const turnRound = readNewestFirst(0);
    turnRound();
    expect(scroller().scrollTop).toBe(0);
  });

  it('leaves the scrolling alone while the order stays the same', () => {
    const { rerender } = render(<Minutes order="newest-first" />, { wrapper: TabScroller });
    scroller().scrollTop = 300;
    rerender(<Minutes order="newest-first" />);
    expect(scroller().scrollTop).toBe(300);
  });
});
