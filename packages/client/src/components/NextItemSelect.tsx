/**
 * **Change…**, below the name of what comes next in the dialog that ends an
 * agenda item (see `AdvanceAgendaConfirm`). It opens a list for the chair to
 * choose something else from: every item still to come, under its session, with
 * its estimate. Where the current item ends its session, the list
 * starts with that, "End of session", since nothing then starts until the
 * meeting resumes.
 *
 * The list is a `<select>`, for the platform to supply the keyboard, the
 * typeahead, and the semantics. Where browsers can style one, index.css draws
 * its list to match the app's menus. Elsewhere, and on devices with only touch,
 * the list is the browser's own, which shows the same text.
 *
 * A closed `<select>` shows its choice, cut short in most browsers, and can't
 * be made to show "Change…" in all of them. So it lies unseen over a button
 * that is only drawn, and takes the presses meant for that. A real button
 * couldn't open it, as Safari has no `showPicker()` for a `<select>`.
 */

import { useMemo } from 'react';
import {
  endsSession,
  formatShortDuration,
  isSession,
  itemsToCome,
  roundToMinutes,
  type AgendaItem,
  type MeetingState,
  type Session,
} from '@tcq/shared';
import { buttonClasses } from './ui/buttonStyles.js';
import { sectionHeading } from './ui/headingStyles.js';
import { placeName } from '../lib/moves.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';

/** The value of the option for ending the session. Every other option goes by the ID of its item. */
const END_OF_SESSION = '';

interface NextItemSelectProps {
  /** The meeting, with its agenda as it stands, whatever has been chosen. */
  meeting: MeetingState;
  /** The item chosen to come next, or undefined to leave that to the agenda. */
  chosen: AgendaItem | undefined;
  onChoose: (itemId: string | undefined) => void;
}

export function NextItemSelect({ meeting, chosen, onChoose }: NextItemSelectProps) {
  // Not drawn again for each letter of the conclusion, as an agenda can be long.
  const { next, options } = useMemo(
    () => ({
      next: endsSession(meeting) ? undefined : itemsToCome(meeting)[0],
      options: optionsFor(meeting),
    }),
    [meeting],
  );
  const byAgenda = next?.id ?? END_OF_SESSION;

  return (
    // Gives the button a line of its own, below whatever comes next.
    <div className="mt-2 flex">
      <div className={`${buttonClasses('neutral')} relative has-[>select:focus-visible]:focus-ring max-sm:py-2`}>
        <span aria-hidden="true">Change…</span>
        {/* Firefox gives its list the colours of the `<select>`, so it has some
            though it can't be seen. */}
        <select
          value={chosen?.id ?? byAgenda}
          onChange={({ target: { value } }) => onChoose(value === byAgenda ? undefined : value)}
          aria-label="Change what comes next"
          className="tcq-next-item-select absolute inset-0 h-full w-full cursor-pointer appearance-none bg-white
                     text-sm text-title opacity-0 dark:bg-stone-800"
        >
          {!next && <option value={END_OF_SESSION}>End of session</option>}
          {options}
        </select>
      </div>
    </div>
  );
}

/**
 * An option for each item to come in `meeting`, in a group for each session that
 * has any. A list that the browser draws itself names a group by its `label`. The
 * one that index.css draws shows the `<legend>` instead, which it can style. It is
 * hidden from assistive technology, which has the name from the `label` already.
 */
function optionsFor(meeting: MeetingState) {
  const toCome = new Set(itemsToCome(meeting));
  // The first group is for items above every session.
  const groups: { session?: Session; items: AgendaItem[] }[] = [{ items: [] }];
  for (const entry of meeting.agenda) {
    if (isSession(entry)) groups.push({ session: entry, items: [] });
    else if (toCome.has(entry)) groups[groups.length - 1].items.push(entry);
  }
  return groups
    .filter(({ items }) => items.length > 0)
    .map(({ session, items }) => {
      const options = items.map((item) => <ItemOption key={item.id} item={item} />);
      if (!session) return options;
      const name = plainDisplayText(session.name);
      return (
        <optgroup key={session.id} label={name}>
          <legend dir="auto" aria-hidden="true" className={`truncate ${sectionHeading}`}>
            {name}
          </legend>
          {options}
        </optgroup>
      );
    });
}

/**
 * An item, as in "Amount for Stage 2.7 · 45m". Browsers that can't style an
 * option show only its text, and those that can put the parts in columns, so
 * the dot isn't needed there.
 */
function ItemOption({ item }: { item: AgendaItem }) {
  return (
    <option value={item.id}>
      <span dir="auto" className="tcq-option-name">
        {placeName(item.name)}
      </span>
      {item.durationMs ? (
        <>
          <span className="tcq-option-dot"> · </span>
          <span className="tcq-option-estimate">{formatShortDuration(roundToMinutes(item.durationMs))}</span>
        </>
      ) : null}
    </option>
  );
}
