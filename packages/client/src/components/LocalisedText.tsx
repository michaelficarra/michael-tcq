/**
 * Plain user text with every recognised zoned date-time (see
 * `lib/zonedDateTime.ts`) shown in the viewer's own locale and time zone.
 * The markdown renderers use it for each text node they emit, and plain-text
 * fields (poll option labels, for instance) use it directly.
 */

import { useMemo } from 'react';
import { findZonedDateTimes } from '../lib/zonedDateTime.js';
import { formatLocalDateTime } from '../lib/timeFormat.js';

export function LocalisedText({ children }: { children: string }) {
  // Most text has no date-times, so return the string itself and skip
  // the extra elements. The scan is memoised because the markdown renderers
  // re-render every text node on each meeting update.
  const matches = useMemo(() => findZonedDateTimes(children), [children]);
  if (matches.length === 0) return children;

  const pieces = [];
  let last = 0;
  for (const { index, source, epochMs, hasSeconds } of matches) {
    if (index > last) pieces.push(children.slice(last, index));
    // The dotted underline hints that the text was converted. The tooltip
    // gives the source as typed, so the original zone is never lost. The
    // converted text is isolated, as it is TCQ's own, and right-to-left text
    // around it would put its parts out of order.
    pieces.push(
      <time
        key={index}
        dir="auto"
        dateTime={new Date(epochMs).toISOString()}
        title={source}
        className="underline decoration-dotted underline-offset-2 cursor-help"
      >
        {formatLocalDateTime(epochMs, { hasSeconds })}
      </time>,
    );
    last = index + source.length;
  }
  if (last < children.length) pieces.push(children.slice(last));
  return <>{pieces}</>;
}
