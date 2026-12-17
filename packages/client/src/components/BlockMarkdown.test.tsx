import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BlockMarkdown } from './BlockMarkdown.js';
import { formatLocalDateTime } from '../lib/timeFormat.js';

describe('BlockMarkdown', () => {
  it('numbers an ordered list from the number it starts with', () => {
    const { container } = render(<BlockMarkdown>{'3. Third\n4. Fourth'}</BlockMarkdown>);
    expect(container.querySelector('ol')).toHaveAttribute('start', '3');
  });

  it('draws a heading by itself as one, though it would be text in a name', () => {
    render(<BlockMarkdown>{'# Welcome'}</BlockMarkdown>);
    expect(screen.getByRole('heading', { name: 'Welcome' })).toBeInTheDocument();
  });

  it('shortens a bare link to a GitHub issue, as elsewhere', () => {
    const { container } = render(<BlockMarkdown>{'See https://github.com/tc39/ecma262/pull/3776.'}</BlockMarkdown>);
    expect(container.querySelector('a')?.textContent).toBe('tc39/ecma262#3776');
  });

  it('draws each supported block element with its attributes', () => {
    const { container } = render(
      <BlockMarkdown>
        {[
          '## Day 1',
          '> Quoted',
          '- one\n- two',
          '---',
          '| Who | When |\n| --- | ---: |\n| Alice | 10:00 |',
          '<details open><summary>More</summary>Hidden <abbr title="Ecma TC39">TC39</abbr></details>',
        ].join('\n\n')}
      </BlockMarkdown>,
    );
    const text = (selector: string) => container.querySelector(selector)?.textContent?.trim();
    expect(text('h2')).toBe('Day 1');
    expect(text('blockquote')).toBe('Quoted');
    expect(container.querySelectorAll('ul > li')).toHaveLength(2);
    expect(container.querySelector('hr')).not.toBeNull();
    expect(text('thead th')).toBe('Who');
    expect(container.querySelectorAll('tbody td')[1]).toHaveStyle({ textAlign: 'right' });
    expect(container.querySelector('details')).toHaveAttribute('open');
    expect(text('details > summary')).toBe('More');
    expect(container.querySelector('details abbr')).toHaveAttribute('title', 'Ecma TC39');
  });

  it('gives each block the direction of its own text, and what holds several that of its first', () => {
    const { container } = render(
      <BlockMarkdown>
        {[
          '# عنوان',
          'English',
          '- أول\n- second',
          '1. أول',
          '> اقتباس',
          '| من | متى |\n| --- | --- |\n| ليلى | 10:00 |',
          '<details><summary>المزيد</summary>مخفي</details>',
          '```\nf()\n```',
        ].join('\n\n')}
      </BlockMarkdown>,
    );
    for (const tag of ['h1', 'p', 'li', 'th', 'td', 'summary']) {
      const blocks = [...container.querySelectorAll(tag)];
      expect(blocks).not.toHaveLength(0);
      for (const block of blocks) {
        expect(block).toHaveClass('bidi-plaintext');
        // A browser looking for the first text of what holds it passes over anything that has a `dir`.
        expect(block).not.toHaveAttribute('dir');
      }
    }
    for (const tag of ['ul', 'ol', 'blockquote', 'table', 'details']) {
      expect(container.querySelector(tag)).toHaveAttribute('dir', 'auto');
    }
    expect(container.querySelector('pre')).toHaveAttribute('dir', 'ltr');
  });

  describe('zoned date-times', () => {
    // 2026-05-19T10:00 in Amsterdam, formatted for whoever runs the tests.
    const local = formatLocalDateTime(Date.UTC(2026, 4, 19, 8), { hasSeconds: false });

    it('shows a zoned date-time in local time, with the source in a tooltip', () => {
      const { container } = render(
        <BlockMarkdown>{'# Schedule\n\nThe meeting starts 2026-05-19T10:00[Europe/Amsterdam].'}</BlockMarkdown>,
      );
      const time = container.querySelector('p time');
      expect(time?.getAttribute('datetime')).toBe('2026-05-19T08:00:00.000Z');
      expect(time?.getAttribute('title')).toBe('2026-05-19T10:00[Europe/Amsterdam]');
      expect(time?.textContent).toBe(local);
    });

    it('leaves code blocks as typed', () => {
      // TC39 agenda prologues carry this snippet for converting the start
      // time by hand; rewriting it would break the code.
      const snippet = "Temporal.ZonedDateTime.from('2026-05-19T10:00[Europe/Amsterdam]')";
      const { container } = render(<BlockMarkdown>{'```js\n' + snippet + '\n```'}</BlockMarkdown>);
      expect(container.querySelector('time')).toBeNull();
      expect(container.querySelector('pre')?.textContent).toBe(snippet + '\n');
    });
  });
});
