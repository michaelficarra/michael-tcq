/**
 * Keeps the section of the Log that the viewer is reading, or whose conclusion
 * they are writing, where it is on the screen as the sections turn round, newest
 * first to oldest first or back, which they do as the meeting concludes or
 * resumes. The browser loses its own hold on a section when React moves it.
 *
 * `KeepPlace` does the same for lists in which a few rows move, by holding on to
 * one that didn't. Here they all move, and one can be taller than the screen.
 */

import { Component, type ReactNode } from 'react';
import type { LogOrder } from '../lib/logSections.js';
import { sectionInView } from '../lib/sectionInView.js';
import { isFormField } from '../lib/typing.js';

interface KeepSectionInPlaceProps {
  /** The element that holds the sections, each marked `data-contents-section`, once rendered. */
  minutes: HTMLElement | null;
  order: LogOrder;
  children: ReactNode;
}

/** Where a section was on the screen before an update. */
interface Place {
  section: HTMLElement;
  /** How far down the window it started, in CSS pixels. */
  top: number;
}

/**
 * Something in the section whose conclusion is being written: the field, if it
 * has the focus, or on phones, where it is in the sheet rather than the section,
 * the section's heading. Nothing but the sheet can be used while it is open, so
 * there the focus doesn't matter.
 */
function writtenIn(): Element | null {
  const inSheet = document.querySelector<HTMLElement>('dialog[open] [data-section-heading]');
  if (inSheet) return document.getElementById(inSheet.dataset.sectionHeading!);
  return isFormField(document.activeElement) ? document.activeElement : null;
}

/** A class, as hooks have no counterpart to `getSnapshotBeforeUpdate`, which runs just before the page changes. */
export class KeepSectionInPlace extends Component<KeepSectionInPlaceProps> {
  private scroller(): HTMLElement | null {
    return this.props.minutes?.closest<HTMLElement>('[data-tab-scroller]') ?? null;
  }

  override getSnapshotBeforeUpdate(prev: KeepSectionInPlaceProps): Place | null {
    const { minutes, order } = this.props;
    const view = this.scroller()?.getBoundingClientRect();
    if (prev.order === order || !minutes || !view) return null;
    // Whoever is at the top stays there, to see what has become of the minutes.
    if (minutes.getBoundingClientRect().top >= view.top) return null;

    const boxes = [...minutes.querySelectorAll<HTMLElement>('[data-contents-section]')].map((section) => {
      const { top, bottom } = section.getBoundingClientRect();
      return { id: section.id, section, top, bottom };
    });
    const written = writtenIn();
    const readId = sectionInView(boxes, view);
    return (
      (written && boxes.find(({ section }) => section.contains(written))) ??
      boxes.find(({ id }) => id === readId) ??
      null
    );
  }

  override componentDidUpdate(_props: unknown, _state: unknown, place: Place | null) {
    const scroller = this.scroller();
    if (!place || !scroller) return;
    scroller.scrollTop += place.section.getBoundingClientRect().top - place.top;
  }

  override render() {
    return this.props.children;
  }
}
