import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TabScroller, fakeReading } from '../test/fakeReading.js';
import { useCurrentSection } from './useCurrentSection.js';

/**
 * A document of rows, each an ID and the section it belongs to, if any,
 * reporting which section is being read.
 */
function Document({ rows }: { rows: [id: string, section?: string][] }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const current = useCurrentSection(root, rows.join(';'));
  return (
    <TabScroller>
      <div ref={setRoot}>
        {rows.map(([id, section]) => (
          <div key={id} id={id} data-contents-section={section} />
        ))}
      </div>
      <output>{current ?? 'none'}</output>
    </TabScroller>
  );
}

/** Sections of 1 element each, as in the guide and the Log. */
const SECTIONS: [string, string][] = ['one', 'two', 'three'].map((id) => [id, id]);

/** Sections that are runs of rows, after a row in no section, as in the agenda. */
const RUNS: [string, string?][] = [
  ['preamble'],
  ['one', 'one'],
  ['one-a', 'one'],
  ['two', 'two'],
  ['two-a', 'two'],
  ['two-b', 'two'],
  ['three', 'three'],
];

const row = (id: string) => document.getElementById(id)!;
const current = () => screen.getByRole('status').textContent;

/** Follow a link to a section's fragment, as the browser reports it. */
function follow(id: string) {
  act(() => {
    window.history.replaceState(null, '', `#${id}`);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

let reading: ReturnType<typeof fakeReading>;

beforeEach(() => {
  reading = fakeReading();
});

afterEach(() => {
  window.history.replaceState(null, '', window.location.pathname);
  vi.unstubAllGlobals();
});

describe('useCurrentSection', () => {
  it('finds the section being read as the document scrolls', () => {
    render(<Document rows={SECTIONS} />);
    expect(current()).toBe('none');
    reading.scrollTo([
      [row('one'), -300, 200],
      [row('two'), 200, 700],
    ]);
    expect(current()).toBe('two');
    reading.scrollTo([[row('one'), 0, 500]]);
    expect(current()).toBe('one');
  });

  it('finds it again as the document grows, or the window is resized, without scrolling', () => {
    render(<Document rows={SECTIONS} />);
    reading.resize(row('one').parentElement!, [[row('two'), 0, 500]]);
    expect(current()).toBe('two');
    reading.resize(screen.getByRole('main'), [[row('three'), 0, 500]]);
    expect(current()).toBe('three');
  });

  it('finds none once no section is on the screen', () => {
    render(<Document rows={SECTIONS} />);
    reading.scrollTo([[row('three'), 0, 500]]);
    expect(current()).toBe('three');
    reading.scrollTo([[row('three'), -600, -100]]);
    expect(current()).toBe('none');
  });

  it('takes a section to reach from its first element to its last', () => {
    render(<Document rows={RUNS} />);
    // The whole of the second section, after the end of the first.
    reading.scrollTo([
      [row('one-a'), 0, 100],
      [row('two'), 100, 200],
      [row('two-a'), 200, 300],
      [row('two-b'), 300, 400],
    ]);
    expect(current()).toBe('two');

    // All but the header of the second, and the whole of the third.
    reading.scrollTo([
      [row('two-a'), 0, 100],
      [row('two-b'), 100, 200],
      [row('three'), 200, 300],
    ]);
    expect(current()).toBe('three');

    // The second fills the screen, with neither its header nor its last row on it.
    reading.scrollTo([[row('two-a'), -100, 1100]]);
    expect(current()).toBe('two');
  });

  it('finds none while only elements in no section are on the screen', () => {
    render(<Document rows={RUNS} />);
    reading.scrollTo([[row('one'), 900, 1000]]);
    expect(current()).toBe('none');
  });

  it('finds the sections afresh when they change', () => {
    const { rerender } = render(<Document rows={SECTIONS} />);
    rerender(<Document rows={[['zero', 'zero'], ...SECTIONS]} />);
    expect(reading.watching()).toBe(1);
    reading.scrollTo([[row('zero'), 0, 500]]);
    expect(current()).toBe('zero');
  });

  describe('the section whose link was followed', () => {
    const lastScreenful = () =>
      [
        [row('one'), 200, 400],
        [row('two'), 400, 600],
        [row('three'), 600, 800],
      ] satisfies [Element, number, number][];

    it('is found at the end of the document, which can’t bring it to the top', () => {
      render(<Document rows={SECTIONS} />);
      reading.scrollTo(lastScreenful(), { atEnd: true });
      expect(current()).toBe('one');
      follow('three');
      expect(current()).toBe('three');
      follow('two');
      expect(current()).toBe('two');
    });

    it('gives way to the section being read while there is more to scroll to', () => {
      render(<Document rows={SECTIONS} />);
      reading.scrollTo(lastScreenful());
      follow('three');
      expect(current()).toBe('one');
    });
  });
});
