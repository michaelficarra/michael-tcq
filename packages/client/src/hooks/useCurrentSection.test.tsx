import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeReading } from '../test/fakeReading.js';
import { useCurrentSection } from './useCurrentSection.js';

/** A document of sections with the given IDs, reporting which one is being read. */
function Document({ ids = ['one', 'two', 'three', 'four'] }: { ids?: string[] }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const current = useCurrentSection(root, ids.join());
  return (
    <div ref={setRoot}>
      {ids.map((id) => (
        <section key={id} id={id} data-contents-section={id} />
      ))}
      <div data-contents-end />
      <output>{current ?? 'none'}</output>
    </div>
  );
}

/**
 * A document whose sections are runs of rows, as the agenda's sessions are:
 * each row names the section it belongs to, or none with an empty name.
 */
function Rows({ rows }: { rows: [id: string, section: string][] }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const current = useCurrentSection(root, rows.join());
  return (
    <ul ref={setRoot}>
      {rows.map(([id, section]) => (
        <li key={id} id={id} data-contents-section={section} />
      ))}
      <li data-contents-end />
      <output>{current ?? 'none'}</output>
    </ul>
  );
}

const section = (id: string) => document.getElementById(id)!;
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
  it('watches every section within the top of the screen', () => {
    render(<Document />);
    expect(reading.bandMargin()).toBe('0px 0px -70% 0px');
    expect(reading.sections()).toEqual(['one', 'two', 'three', 'four'].map(section));
  });

  it('finds none before a section reaches the top of the screen', () => {
    render(<Document />);
    expect(current()).toBe('none');
  });

  it('finds the first section within the top of the screen', () => {
    render(<Document />);
    reading.top([section('two'), true], [section('three'), true]);
    expect(current()).toBe('two');
    reading.top([section('two'), false]);
    expect(current()).toBe('three');
  });

  it('keeps the last one found while none is within the top of the screen', () => {
    render(<Document />);
    reading.top([section('two'), true]);
    reading.top([section('two'), false]);
    expect(current()).toBe('two');
  });

  it('watches the sections afresh when they change', () => {
    const { rerender } = render(<Document />);
    rerender(<Document ids={['zero', 'one']} />);
    expect(reading.sections()).toEqual(['zero', 'one'].map(section));
  });

  describe('once the end is in view', () => {
    it('finds the last section, which may be too short to reach the top of the screen', () => {
      render(<Document />);
      reading.top([section('two'), true]);
      reading.end(true);
      expect(current()).toBe('four');
      reading.end(false);
      expect(current()).toBe('two');
    });

    it('finds the first section while that is still at the top of the screen', () => {
      render(<Document />);
      reading.top([section('one'), true], [section('two'), true]);
      reading.end(true);
      expect(current()).toBe('one');
    });

    it('finds the section the URL names, when that is on the screen', () => {
      render(<Document />);
      reading.top([section('two'), true]);
      reading.end(true);
      follow('three');
      expect(current()).toBe('three');
      follow('two');
      expect(current()).toBe('two');
    });

    it('finds the section the URL names in a document that fits on the screen', () => {
      render(<Document />);
      reading.top([section('one'), true], [section('two'), true]);
      reading.end(true);
      follow('four');
      expect(current()).toBe('four');
    });

    it('ignores the section the URL names once that has scrolled off the screen', () => {
      render(<Document />);
      follow('one');
      reading.top([section('two'), true]);
      reading.end(true);
      expect(current()).toBe('four');
    });
  });

  describe('when a section is a run of elements', () => {
    const rows: [string, string][] = [
      ['preamble', ''],
      ['one', 'one'],
      ['one-a', 'one'],
      ['two', 'two'],
      ['two-a', 'two'],
      ['two-b', 'two'],
      ['three', 'three'],
    ];

    it('finds the section by any of its elements, whichever way the reader scrolls', () => {
      render(<Rows rows={rows} />);
      reading.top([section('two'), true]);
      expect(current()).toBe('two');
      reading.top([section('two'), false], [section('two-a'), true]);
      expect(current()).toBe('two');
      // Back up into the first section, whose first element is out of view.
      reading.top([section('two-a'), false], [section('one-a'), true]);
      expect(current()).toBe('one');
    });

    it('finds none while the reader is on an element that belongs to none', () => {
      render(<Rows rows={rows} />);
      reading.top([section('one'), true]);
      expect(current()).toBe('one');
      reading.top([section('preamble'), true]);
      expect(current()).toBe('none');
    });

    it('finds the section the URL names while any of it is on the last screenful', () => {
      render(<Rows rows={rows} />);
      follow('two');
      reading.top([section('two-b'), true]);
      reading.end(true);
      expect(current()).toBe('two');
      follow('three');
      expect(current()).toBe('three');
      follow('one');
      expect(current()).toBe('three');
    });
  });

  it('ignores the section the URL names while there is more to scroll to', () => {
    render(<Document />);
    reading.top([section('two'), true]);
    follow('three');
    expect(current()).toBe('two');
  });
});
