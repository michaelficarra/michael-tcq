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
        <section key={id} id={id} data-contents-section />
      ))}
      <div data-contents-end />
      <output>{current ?? 'none'}</output>
    </div>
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

  it('ignores the section the URL names while there is more to scroll to', () => {
    render(<Document />);
    reading.top([section('two'), true]);
    follow('three');
    expect(current()).toBe('two');
  });
});
