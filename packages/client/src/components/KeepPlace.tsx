/**
 * Keeps what the viewer is reading of a list where it is on the screen as
 * others add, move, and delete rows.
 *
 * Browsers with scroll anchoring do this for rows that come and go, by holding
 * on to the first row in view. They follow that row if it is the one that
 * moved, taking the viewer along, and they also lose hold of it when React
 * takes it out of the page and puts it back, which it does to each row that
 * another moves up past.
 */

import { Component, type ReactNode, type RefObject } from 'react';
import { useDndContext } from '@dnd-kit/core';
import { unmoved } from '../lib/unmoved.js';

interface KeepPlaceProps {
  /**
   * The list, whose rows are its children. One that only heads or divides the
   * others, and so moves about as they do, is marked `data-list-divider`.
   */
  listRef: RefObject<HTMLElement | null>;
  /** Anything that changes whenever the rows come, go, or move. */
  order: unknown;
  children: ReactNode;
}

/**
 * Wrap a list in this, within its `DndContext`. Rows being dragged are left
 * alone, as the list then follows the pointer, and dropping one changes
 * nothing that the drag hadn't already shown.
 */
export function KeepPlace(props: KeepPlaceProps) {
  const { active } = useDndContext();
  return <PlaceKeeper {...props} dragging={active !== null} />;
}

/** Where each row was on the screen before an update, in pixels from the top, in the order they had. */
type Places = ReadonlyMap<Element, number>;

/** How things were before an update. */
interface Before {
  places: Places;
  /** How far the tab was scrolled, and how far down its content the list started, if the top of the list was in view. */
  top?: { scrollTop: number; listStart: number };
}

/** How far down the content of `scroller` the list starts, wherever it is scrolled to. */
function startOf(list: HTMLElement, scroller: HTMLElement): number {
  return list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

/** A class, as hooks have no counterpart to `getSnapshotBeforeUpdate`, which runs just before the page changes. */
class PlaceKeeper extends Component<KeepPlaceProps & { dragging: boolean }> {
  private scroller(): HTMLElement | null {
    return this.props.listRef.current?.closest<HTMLElement>('[data-tab-scroller]') ?? null;
  }

  override getSnapshotBeforeUpdate(prev: KeepPlaceProps & { dragging: boolean }): Before | null {
    if (prev.order === this.props.order || prev.dragging || this.props.dragging) return null;
    const list = this.props.listRef.current;
    const scroller = this.scroller();
    if (!list || !scroller) return null;
    const places = new Map(
      [...list.children]
        .filter((row) => !row.matches('[data-list-divider]'))
        .map((row) => [row, row.getBoundingClientRect().top]),
    );
    const { scrollTop } = scroller;
    const listStart = startOf(list, scroller);
    return listStart >= scrollTop ? { places, top: { scrollTop, listStart } } : { places };
  }

  override componentDidUpdate(_props: unknown, _state: unknown, before: Before | null) {
    const list = this.props.listRef.current;
    const scroller = this.scroller();
    if (!before || !list || !scroller) return;
    const { places, top } = before;

    // A row being written in stays put, even if it is the one that moved. One
    // that has only just appeared, for the viewer to write in, scrolls itself
    // into view.
    const writingIn = [...list.children].find((row) => row.contains(document.activeElement) && isTextField());
    if (writingIn && !places.has(writingIn)) return;

    // While the top of the list is in view, what is added there should be too,
    // so the tab stays where it is. If it has been scrolled, though everything
    // above the list is as tall as it was, the browser followed a row that moved.
    if (top) {
      if (Math.abs(startOf(list, scroller) - top.listStart) < 1) scroller.scrollTop = top.scrollTop;
      return;
    }

    const row = writingIn ?? firstInView(places, unmoved([...places.keys()], [...list.children]), scroller);
    if (!row) return;
    const moved = row.getBoundingClientRect().top - places.get(row)!;
    if (moved !== 0) scroller.scrollTop += moved;
  }

  override render() {
    return this.props.children;
  }
}

/** Whether the viewer is typing in a text field. */
function isTextField(): boolean {
  return document.activeElement?.matches('input, textarea') ?? false;
}

/** The first of the rows `kept` that was on the screen, or the first after it if none was. */
function firstInView(places: Places, kept: ReadonlySet<Element>, scroller: HTMLElement): Element | undefined {
  const top = scroller.getBoundingClientRect().top;
  // A row's bottom before the update is no longer known, so this goes by tops.
  const rows = [...places].filter(([row]) => kept.has(row));
  return (rows.find(([, rowTop]) => rowTop >= top) ?? rows.at(-1))?.[0];
}
