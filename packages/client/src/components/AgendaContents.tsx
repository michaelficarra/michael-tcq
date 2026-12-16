/**
 * The agenda's table of contents: a link to each of its sessions, with the
 * numbers of the items in it. It marks the session being read, and says which
 * one the meeting is in, and at which item. It lists only the sessions, as the
 * panel beside the queue already lists items.
 *
 * AgendaPanel shows it beside the agenda, in a window with room for both.
 */

import { memo, useMemo } from 'react';
import type { AgendaEntry, AgendaItem } from '@tcq/shared';
import { isSession } from '@tcq/shared';
import { useCurrentSection } from '../hooks/useCurrentSection.js';
import { sessionSectionId } from '../lib/agendaSections.js';
import type { Containment } from '../lib/containment.js';
import { plainDisplayText } from '../lib/zonedDateTime.js';
import { ContentsGroup, ContentsLink, ContentsList, ContentsNow } from './ContentsList.js';

interface AgendaContentsProps {
  agenda: readonly AgendaEntry[];
  /** The items of each session (see `computeContainment`). */
  runItems: Containment['runItems'];
  /** Each item's number (see `agendaItemNumbers`). */
  itemNumbers: ReadonlyMap<string, number>;
  /** The current item's id, if there is one. */
  currentItemId: string | undefined;
  /** The element that holds the agenda's rows, once rendered. */
  root: HTMLElement | null;
}

/**
 * Memoised, and the only component that follows the reader's scrolling, so
 * that neither the meeting's other changes draw it again, nor scrolling the
 * agenda's rows.
 */
export const AgendaContents = memo(function AgendaContents({
  agenda,
  runItems,
  itemNumbers,
  currentItemId,
  root,
}: AgendaContentsProps) {
  // Naming every row, in order, says which session each is in too.
  const rendered = useMemo(() => agenda.map((entry) => entry.id).join(), [agenda]);
  const current = useCurrentSection(root, rendered);

  // Memoised because plain names take parsing markdown.
  const sessions = useMemo(
    () =>
      agenda
        .filter(isSession)
        .map(({ id, name }) => ({ id, name: plainDisplayText(name), items: runItems.get(id) ?? [] })),
    [agenda, runItems],
  );

  return (
    // Lowered to bring its heading level with that of the chairs, whose avatars
    // make for a taller row. It is hidden as soon as there is no room for it, a
    // moment before AgendaPanel takes it away.
    <ContentsList current={current} className="pt-1 max-lg:hidden">
      <ContentsGroup heading="Sessions">
        {sessions.map(({ id, name, items }) => {
          const sectionId = sessionSectionId(id);
          return (
            <ContentsLink key={id} sectionId={sectionId} current={current === sectionId}>
              <span className="flex items-baseline justify-between gap-2">
                {/* Names that carry a date or time often differ only at the
                    end, so they have a second line before they are cut short. */}
                <span className="line-clamp-2 min-w-0 wrap-break-word" title={name}>
                  {name}
                </span>{' '}
                <ItemNumbers items={items} itemNumbers={itemNumbers} />
              </span>
              {items.some((item) => item.id === currentItemId) && (
                <>
                  {' '}
                  <span className="block text-xs">
                    <ContentsNow>
                      : <span className="sr-only">item </span>
                      <span className="tabular-nums">{itemNumbers.get(currentItemId!)}</span>
                    </ContentsNow>
                  </span>
                </>
              )}
            </ContentsLink>
          );
        })}
      </ContentsGroup>
    </ContentsList>
  );
});

/** The numbers of a session's items, which follow on from each other, as a range. Nothing for a session without items. */
function ItemNumbers({ items, itemNumbers }: { items: AgendaItem[]; itemNumbers: ReadonlyMap<string, number> }) {
  if (items.length === 0) return null;
  const first = itemNumbers.get(items[0].id);
  const last = itemNumbers.get(items.at(-1)!.id);
  return (
    <span className="shrink-0 font-normal tabular-nums text-stone-500 dark:text-stone-400">
      <span className="sr-only">{items.length === 1 ? 'Item' : 'Items'} </span>
      {first === last ? first : `${first}–${last}`}
    </span>
  );
}
