/**
 * What an agenda step does, at the top of the dialog that asks a chair to
 * confirm it: the item it ends, the one it starts, or both, each beside a label
 * (see `AdvanceAgendaConfirm` and `StartMeetingDialog`). The tinted band and
 * small uppercase labels are the now card's, which names the current item the
 * same way.
 */

import { useId, type ReactNode } from 'react';
import type { AgendaItem, User, UserKey } from '@tcq/shared';
import { nameIn } from '../lib/userNames.js';
import { InlineMarkdown } from './InlineMarkdown.js';

/** The look of what a row of the summary names, above the details of it. */
const NAME = 'font-semibold text-stone-800 dark:text-stone-100';

/** The band around the summary's rows, which are its children. */
export function AgendaStepSummary({ children }: { children: ReactNode }) {
  return (
    <div
      className="mb-4 flex flex-col gap-3 rounded-lg border border-stone-200 dark:border-stone-700 bg-stone-50
                 dark:bg-stone-800/60 px-4 py-3 text-sm"
    >
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-4 gap-y-3">{children}</dl>
    </div>
  );
}

/**
 * A row of the summary, in the enclosing `<dl>`'s grid: a label, and what it
 * names. The label names that in turn, so that a screen reader says which row a
 * control in it, such as **Change…**, is in, and a test can find the row by its
 * label. A group within the `<dd>` has the name, as a name on a `<dd>` itself
 * isn't reliably given (Playwright, for one, ignores it).
 */
export function SummaryRow({ term, children }: { term: string; children: ReactNode }) {
  const termId = useId();
  return (
    <>
      <dt
        id={termId}
        className="text-xs font-bold uppercase tracking-wider text-stone-500 dark:text-stone-400 select-none"
      >
        {term}
      </dt>
      <dd className="min-w-0">
        <div role="group" aria-labelledby={termId}>
          {children}
        </div>
      </dd>
    </>
  );
}

/** Names something that isn't an agenda item, such as the end of a session, as `SummaryItem` does an item. */
export function SummaryName({ children }: { children: ReactNode }) {
  return <span className={NAME}>{children}</span>;
}

interface SummaryItemProps {
  item: AgendaItem;
  /** The item's number on the agenda, to give before its name. */
  number?: number;
  /** The meeting's users, to name the item's presenters. */
  users: Readonly<Record<UserKey, User>>;
}

/** Names an agenda item, above who presents it, if anybody does. */
export function SummaryItem({ item, number, users }: SummaryItemProps) {
  return (
    <>
      {number !== undefined && <SummaryName>{`${number} · `}</SummaryName>}
      <InlineMarkdown className={NAME}>{item.name}</InlineMarkdown>
      {item.presenterIds.length > 0 && (
        <p className="text-stone-600 dark:text-stone-300">
          {item.presenterIds.map((id) => nameIn(users, id)).join(', ')}
        </p>
      )}
    </>
  );
}
