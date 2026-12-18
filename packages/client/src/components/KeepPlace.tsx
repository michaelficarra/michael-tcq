/**
 * Keeps what the viewer is reading of a list where it is on the screen as
 * others add, move, change, and delete rows.
 *
 * Browsers with scroll anchoring do this for rows that come and go, by holding
 * on to the first row in view. They follow that row if it is the one that
 * moved, taking the viewer along, and they also lose hold of it when React
 * takes it out of the page and puts it back, which it does to each row that
 * another moves up past, and to one that moves down. Nor can they tell that a
 * row is hidden behind something pinned, or which end of a tall one is being
 * read as its height changes.
 *
 * That would also close a menu that the viewer has open in such a row, and take
 * the keyboard focus from the row itself, so this puts both back.
 *
 * While a row is being dragged, it is that row that stays where it is, and the
 * rows around it with it, whatever changes, even outside the list. Browsers may
 * hold on to another row, or to none.
 */

import { Component, type ReactNode, type RefObject } from 'react';
import { useDndContext } from '@dnd-kit/core';
import { measureDraggedAgain, unscrolledTop, useSteadyDrag } from '../hooks/useSteadyDrag.js';
import { focusOnce } from '../lib/focusOnce.js';
import { isPartlyInView } from '../lib/isPartlyInView.js';
import { refocusInPlace } from '../lib/refocusInPlace.js';
import { unmoved } from '../lib/unmoved.js';

interface KeepPlaceProps {
  /**
   * The list, whose rows are its children. One that only heads or divides the
   * others, and so moves about as they do, is marked `data-list-divider`.
   */
  listRef: RefObject<HTMLElement | null>;
  /** Whatever the rows come, go, or move with, always as many of them: each is compared, as a hook's dependencies are. */
  order: readonly unknown[];
  /** What the list scrolls in, if that isn't its tab. */
  scrollerRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

/**
 * Wrap a list in this, within its `DndContext` if its rows can be dragged, which
 * then measures with `STEADY_MEASURING`. Picking a row up changes nothing, and
 * dropping it nothing that the drag hadn't already shown.
 */
export function KeepPlace(props: KeepPlaceProps) {
  const { active, activeNode, measureDroppableContainers } = useDndContext();
  useSteadyDrag();
  return (
    <PlaceKeeper {...props} held={active ? activeNode : null} measureRows={() => measureDroppableContainers([])} />
  );
}

interface PlaceKeeperProps extends KeepPlaceProps {
  /** The row being dragged, if one is. */
  held: HTMLElement | null;
  /** Has dnd-kit measure every row again, which tells it where the dragged row can go. */
  measureRows: () => void;
}

/** Where each row was on the screen before an update, in pixels from the top, in the order they had. */
type Places = ReadonlyMap<Element, number>;

/** Where a list can be seen, in pixels from the top of the screen. */
interface View {
  top: number;
  bottom: number;
}

/** How things were before an update while a row was being dragged. */
interface BeforeHeld {
  held: HTMLElement;
  /** Its `unscrolledTop`. */
  unscrolled: number;
  /** How far the scroller was scrolled. */
  scrollTop: number;
}

/** Before the update that drops a row: the list it was dropped in. */
interface BeforeDrop {
  dropped: HTMLElement;
}

/** How things were before an update. */
interface Before {
  /** What in the list had the keyboard focus, if anything did. */
  focused: Element | null;
  /** Whether the viewer was writing in a field that was in view, and not one that they had scrolled away from. */
  writingInView: boolean;
  places: Places;
  view: View;
  /** The row that took up most of the view, if it started above that, and where it ended. */
  main?: { row: Element; bottom: number };
  /** How far the scroller was scrolled, and how far down its content the list started, if the list's top was in view. */
  top?: { scrollTop: number; listStart: number };
  /** Ends what `refocusInPlace` does. */
  refocused: () => void;
}

/**
 * The part of the screen that a list in `scroller` is read in, below whatever is
 * pinned over the scroller's top, which is beside it and marked `data-pinned`.
 * The scroller's padding for that won't do, as it allows for what may yet be.
 */
function viewOf(scroller: HTMLElement): View {
  const { top, bottom } = scroller.getBoundingClientRect();
  const pinned = scroller.parentElement?.querySelector(':scope > [data-pinned]');
  return { top: pinned?.getBoundingClientRect().bottom ?? top, bottom };
}

/** How far down the content of `scroller` the list starts, wherever it is scrolled to. */
function startOf(list: HTMLElement, scroller: HTMLElement): number {
  return list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

/** A class, as hooks have no counterpart to `getSnapshotBeforeUpdate`, which runs just before the page changes. */
class PlaceKeeper extends Component<PlaceKeeperProps> {
  private scroller(): HTMLElement | null {
    const { listRef, scrollerRef } = this.props;
    if (scrollerRef) return scrollerRef.current;
    return listRef.current?.closest<HTMLElement>('[data-tab-scroller]') ?? null;
  }

  override getSnapshotBeforeUpdate(prev: PlaceKeeperProps): Before | BeforeHeld | BeforeDrop | null {
    const { held } = this.props;
    const scroller = this.scroller();
    const list = this.props.listRef.current;
    // While a row is held, after every update, and not only to the list, as
    // whatever changed may have moved it.
    if (held && held === prev.held) {
      return scroller && { held, unscrolled: unscrolledTop(held), scrollTop: scroller.scrollTop };
    }
    if (held) return null;
    // Dropping a row moves those between where it was and where it goes in the
    // page, but not on the screen, as the drag had drawn them there already. So
    // the browser mustn't follow one of them as it scrolls to keep its anchor in
    // place, which would take the list with it.
    if (prev.held) {
      list?.style.setProperty('overflow-anchor', 'none');
      return list && { dropped: list };
    }
    if (prev.order.every((it, i) => Object.is(it, this.props.order[i]))) return null;
    if (!list || !scroller) return null;
    const places = new Map(
      [...list.children]
        .filter((row) => !row.matches('[data-list-divider]'))
        .map((row) => [row, row.getBoundingClientRect().top]),
    );
    const { scrollTop } = scroller;
    const listStart = startOf(list, scroller);
    const view = viewOf(scroller);
    return {
      focused: list.contains(document.activeElement) ? document.activeElement : null,
      writingInView: isTextField() && isPartlyInView(document.activeElement!, scroller),
      places,
      view,
      main: [...places]
        .map(([row, top]) => ({ row, top, bottom: row.getBoundingClientRect().bottom }))
        .find(({ top, bottom }) => top < view.top && bottom > (view.top + view.bottom) / 2),
      top: list.getBoundingClientRect().top >= view.top ? { scrollTop, listStart } : undefined,
      refocused: refocusInPlace(),
    };
  }

  override componentDidUpdate(_props: unknown, _state: unknown, before: Before | BeforeHeld | BeforeDrop | null) {
    const scroller = this.scroller();
    if (before && 'held' in before) {
      if (scroller) keepHeld(before, scroller, this.props.measureRows);
      return;
    }
    if (before && 'dropped' in before) {
      // Once the page is laid out with the row where it was dropped.
      void before.dropped.offsetTop;
      before.dropped.style.removeProperty('overflow-anchor');
      return;
    }
    before?.refocused();
    const list = this.props.listRef.current;
    if (!before || !list || !scroller) return;
    const { focused, writingInView, places, view, main, top } = before;
    reopenPopovers(list);
    if (focused) giveFocusBack(focused);

    // A row being written in stays put, if that was in view, even if it is the
    // one that moved. One that has only just appeared, for the viewer to write
    // in, scrolls itself into view.
    const writingIn = [...list.children].find((row) => row.contains(document.activeElement) && isTextField());
    if (writingIn && !places.has(writingIn)) return;

    // While the top of the list is in view, what is added there should be too,
    // so the scroller stays where it is, or is scrolled only by as much as what is
    // above the list has grown. Otherwise, the browser followed a row that moved.
    if (top) {
      const grownAbove = startOf(list, scroller) - top.listStart;
      const scrolledBy = scroller.scrollTop - top.scrollTop;
      if (scrolledBy !== 0 && Math.abs(scrolledBy - grownAbove) >= 1) scroller.scrollTop = top.scrollTop + grownAbove;
      return;
    }

    const kept = unmoved([...places.keys()], [...list.children]);
    const mainRow = main && kept.has(main.row) ? main.row : undefined;
    const row = (writingInView && writingIn) || mainRow || firstInView(places, kept, view);
    if (!row) return;
    const { top: rowTop, height } = row.getBoundingClientRect();
    let place = places.get(row)!;
    if (row === mainRow && row !== writingIn) {
      // Its end stays where it was, along with what is below that. If that wasn't
      // in view, its start does instead, unless it has become too short to fill the
      // view from there, or even to reach it. Then as much of it is in view as can be.
      const now = viewOf(scroller);
      if (main!.bottom <= view.bottom) place = main!.bottom - height;
      else place = Math.min(now.top, Math.max(place, now.bottom - height));
    }
    if (rowTop !== place) scroller.scrollTop += rowTop - place;
  }

  override render() {
    return this.props.children;
  }
}

/**
 * Scroll the row being dragged back to where it was on the screen, if what is
 * above it changed size. dnd-kit must then measure it again, as it must if the
 * browser's scroll anchoring scrolled it back first: either way, the row moved
 * other than by the reader's scrolling (see `STEADY_MEASURING`). It must measure
 * the other rows again as well, as it moves them all with each scroll, and by
 * itself measures them again only as one of them changes size, and not as
 * something above the list does.
 */
function keepHeld({ held, unscrolled, scrollTop }: BeforeHeld, scroller: HTMLElement, measureRows: () => void) {
  const moved = unscrolledTop(held) - unscrolled;
  if (moved === 0) return;
  measureDraggedAgain();
  scroller.scrollTop = scrollTop + moved;
  measureRows();
}

/**
 * Show the popovers in `list` again that went as their rows were taken out of
 * the page. They are in the page only while they are open, and nothing tells
 * whatever opened them that they have gone.
 */
function reopenPopovers(list: HTMLElement) {
  for (const popover of list.querySelectorAll<HTMLElement>('[popover]')) {
    try {
      popover.showPopover();
    } catch {
      /* already showing */
    }
  }
}

/**
 * Give `focused` the focus back if it lost it as its row was taken out of the
 * page. React does so itself, but not to something in a popover, which is still
 * hidden then, nor to a row, which can take the focus only from `focusOnce`.
 */
function giveFocusBack(focused: Element) {
  if (!(focused instanceof HTMLElement) || !focused.isConnected || document.activeElement !== document.body) return;
  if (focused.matches('[data-focus-home]')) focusOnce(focused);
  else focused.focus({ preventScroll: true });
}

/** Whether the viewer is typing in a text field. */
function isTextField(): boolean {
  return document.activeElement?.matches('input, textarea') ?? false;
}

/** The first of the rows `kept` that started in view, or the last of them if none did, nor after it. */
function firstInView(places: Places, kept: ReadonlySet<Element>, view: View): Element | undefined {
  // Less a pixel, as a row that has been scrolled to the top can be a fraction of 1 above it.
  const top = view.top - 1;
  // A row's bottom before the update is no longer known, so this goes by tops.
  const rows = [...places].filter(([row]) => kept.has(row));
  return (rows.find(([, rowTop]) => rowTop >= top) ?? rows.at(-1))?.[0];
}
