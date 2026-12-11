import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import sizes from '../assets/help/sizes.json';
import { fakeReading } from '../test/fakeReading.js';
import { HelpPanel } from './HelpPanel.js';

/** The guide's contents list. */
function contents(): HTMLElement {
  return screen.getByRole('navigation', { name: 'Contents' });
}

/** The minutes the contents list gives as the guide's reading time. */
function readingMinutes(): number {
  const match = /≈ (\d+) min read/.exec(contents().textContent ?? '');
  expect(match).not.toBeNull();
  return Number(match![1]);
}

/** The element of the guide's section with the given ID. */
function section(id: string): HTMLElement {
  const element = document.getElementById(`help/${id}`);
  expect(element).not.toBeNull();
  return element!;
}

let savedHash: string;

beforeEach(() => {
  savedHash = window.location.hash;
});

afterEach(() => {
  window.location.hash = savedHash;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('HelpPanel', () => {
  it('renders only an empty shell while hidden', () => {
    render(<HelpPanel showChairHelp hidden />);
    // Testing Library gives a hidden element no accessible name to find it by.
    const panel = screen.getByRole('tabpanel', { hidden: true });
    expect(panel).not.toBeVisible();
    expect(panel).toBeEmptyDOMElement();
  });

  it('numbers its parts and sections, and shows participants only the part for everyone', () => {
    render(<HelpPanel showChairHelp={false} />);
    expect(screen.getByRole('heading', { level: 3, name: '1 For Everyone' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 4, name: "1.4 What's Happening Now" })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 3, name: /For Chairs/ })).not.toBeInTheDocument();
    expect(within(contents()).queryByText(/For Chairs/)).not.toBeInTheDocument();
  });

  it('shows chairs the part for chairs too, numbered after the part for everyone', () => {
    render(<HelpPanel showChairHelp />);
    expect(screen.getByRole('heading', { level: 3, name: '2 For Chairs' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 4, name: '2.4 Running the Meeting' })).toBeInTheDocument();
  });

  it.each([false, true])('lists every section in the contents, linking to it (chairs: %s)', (showChairHelp) => {
    render(<HelpPanel showChairHelp={showChairHelp} />);
    const links = within(contents()).getAllByRole('link');
    const headings = screen.getAllByRole('heading', { level: 4 });
    expect(links.map((link) => link.textContent)).toEqual(headings.map((heading) => heading.textContent));
    for (const [i, link] of links.entries()) {
      const href = link.getAttribute('href')!;
      expect(href).toMatch(/^#help\//);
      expect(section(href.slice('#help/'.length))).toContainElement(headings[i]);
    }
  });

  // Participants see only the first part, so a cross-reference from it to the
  // second would lead nowhere.
  it.each([false, true])('links each cross-reference to a section shown (chairs: %s)', (showChairHelp) => {
    render(<HelpPanel showChairHelp={showChairHelp} />);
    const references = within(screen.getByRole('article'))
      .getAllByRole('link')
      .filter((link) => link.getAttribute('href')?.startsWith('#help/'));
    expect(references.length).toBeGreaterThan(0);
    for (const reference of references) {
      const id = reference.getAttribute('href')!.slice('#help/'.length);
      expect(section(id)).toBeInTheDocument();
      expect(reference).toHaveAccessibleName(expect.stringContaining(reference.textContent!));
    }
  });

  it('gives a reading time, shorter for participants than for chairs', () => {
    const { unmount } = render(<HelpPanel showChairHelp={false} />);
    const participantMinutes = readingMinutes();
    unmount();
    render(<HelpPanel showChairHelp />);
    expect(participantMinutes).toBeGreaterThan(0);
    expect(readingMinutes()).toBeGreaterThan(participantMinutes);
  });

  it('pictures the Queue tab in each theme, at the size of its picture', () => {
    render(<HelpPanel showChairHelp={false} />);
    const pictures = within(section('now')).getAllByRole('img', { name: /^The Queue tab during a meeting/ });
    expect(pictures.map((picture) => picture.getAttribute('src'))).toEqual([
      expect.stringContaining('queue-light'),
      expect.stringContaining('queue-dark'),
    ]);
    for (const picture of pictures) {
      expect(picture).toHaveAttribute('width', String(sizes.queue.width));
      expect(picture).toHaveAttribute('height', String(sizes.queue.height));
    }
  });

  it('scrolls to the section the URL names', () => {
    window.location.hash = '#help/polls';
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView');
    render(<HelpPanel showChairHelp={false} />);
    expect(scrollIntoView.mock.contexts).toContain(section('polls'));
  });

  it('marks the section being read in the contents list', () => {
    const reading = fakeReading();
    render(<HelpPanel showChairHelp={false} />);
    expect(reading.sections()).toEqual(
      screen.getAllByRole('heading', { level: 4 }).map((heading) => heading.closest('section')),
    );

    reading.top([section('agenda'), true]);
    const marked = within(contents())
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') === 'location');
    expect(marked.map((link) => link.textContent)).toEqual(['1.3 Reading the Agenda']);
  });

  it('marks its last section once the end of the guide shows', () => {
    const reading = fakeReading();
    render(<HelpPanel showChairHelp />);
    reading.top([section('running'), true]);
    reading.end(true);
    expect(within(contents()).getByRole('link', { name: '2.7 How Long Meetings Are Kept' })).toHaveAttribute(
      'aria-current',
      'location',
    );
  });
});
