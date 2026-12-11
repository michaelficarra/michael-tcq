import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { BlockMarkdown } from './BlockMarkdown.js';
import { formatLocalDateTime } from '../lib/timeFormat.js';

describe('BlockMarkdown', () => {
  it('numbers an ordered list from the number it starts with', () => {
    const { container } = render(<BlockMarkdown>{'3. Third\n4. Fourth'}</BlockMarkdown>);
    expect(container.querySelector('ol')).toHaveAttribute('start', '3');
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
