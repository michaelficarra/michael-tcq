import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import type { MeetingState } from '@tcq/shared';
import { MeetingTab } from './MeetingTab.js';
import { useTabDraft, useTabHidden } from '../contexts/TabDraftsContext.js';
import { makeMeeting } from '../test/makeMeeting.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';

/** The Agenda tab, `hidden` or shown, holding `contents`, in `meeting` once it has loaded, and presented as `stage` if given. */
function tab(hidden: boolean, contents: ReactNode, meeting: MeetingState | null = makeMeeting(), stage?: ReactNode) {
  return (
    <TestMeetingProvider meeting={meeting}>
      <MeetingTab tab="agenda" hidden={hidden} stage={stage} className="p-4">
        {contents}
      </MeetingTab>
    </TestMeetingProvider>
  );
}

/** Something to show in the tab, which counts as a draft while `draft`, and calls `onMount` as it mounts. */
function Contents({ draft = false, onMount }: { draft?: boolean; onMount?: () => void }) {
  useTabDraft(draft);
  useEffect(() => {
    onMount?.();
  }, [onMount]);
  return <p>Contents</p>;
}

// Testing Library gives a hidden element no accessible name to find it by.
const panel = () => screen.getByRole('tabpanel', { hidden: true });

describe('MeetingTab', () => {
  it('is a panel named for its tab, holding its contents while shown', () => {
    render(tab(false, <Contents />));
    expect(screen.getByRole('tabpanel', { name: 'Agenda' })).toHaveAttribute('id', 'panel-agenda');
    expect(screen.getByRole('tabpanel', { name: 'Agenda' })).toHaveTextContent('Contents');
  });

  it('is an empty panel while hidden, and while the meeting loads', () => {
    const { rerender } = render(tab(true, <Contents />));
    expect(panel()).not.toBeVisible();
    expect(panel()).toBeEmptyDOMElement();

    rerender(tab(false, <Contents />, null));
    expect(panel()).toBeVisible();
    expect(panel()).toBeEmptyDOMElement();
  });

  it('keeps its contents while hidden for as long as they hold a draft', () => {
    let mounts = 0;
    const onMount = () => void mounts++;
    const { rerender } = render(tab(false, <Contents draft onMount={onMount} />));
    rerender(tab(true, <Contents draft onMount={onMount} />));
    expect(panel()).toHaveTextContent('Contents');
    expect(panel()).not.toBeVisible();

    rerender(tab(false, <Contents draft onMount={onMount} />));
    expect(mounts).toBe(1);

    rerender(tab(true, <Contents onMount={onMount} />));
    expect(panel()).toBeEmptyDOMElement();
  });

  it('tells its contents whether it is hidden', () => {
    const seen: boolean[] = [];
    // A draft keeps it mounted throughout.
    function Watcher() {
      const hidden = useTabHidden();
      useTabDraft(true);
      useEffect(() => void seen.push(hidden), [hidden]);
      return null;
    }
    const { rerender } = render(tab(false, <Watcher />));
    rerender(tab(true, <Watcher />));
    rerender(tab(false, <Watcher />));
    expect(seen).toEqual([false, true, false]);
  });

  describe('while the meeting is presented', () => {
    const presented = (hidden: boolean, contents: ReactNode) =>
      tab(hidden, contents, makeMeeting(), <p>For the room</p>);

    it('shows its stage in place of its contents, only while it is the tab on show', () => {
      const { rerender } = render(presented(false, <Contents />));
      expect(panel()).toHaveTextContent(/^For the room$/);

      rerender(presented(true, <Contents />));
      expect(panel()).toBeEmptyDOMElement();
    });

    it('keeps its contents, out of sight, for as long as they hold a draft', () => {
      let mounts = 0;
      const onMount = () => void mounts++;
      const { rerender } = render(tab(false, <Contents draft onMount={onMount} />));
      rerender(presented(false, <Contents draft onMount={onMount} />));
      expect(screen.getByText('For the room')).toBeVisible();
      expect(screen.getByText('Contents')).not.toBeVisible();

      rerender(tab(false, <Contents draft onMount={onMount} />));
      expect(screen.getByText('Contents')).toBeVisible();
      expect(mounts).toBe(1);
    });
  });

  describe('with contents that fail to render', () => {
    // React reports every caught error to the console.
    beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
    afterEach(() => void vi.restoreAllMocks());

    function Failing(): never {
      throw new Error('Failed to render');
    }

    it('says so in its panel', () => {
      render(tab(false, <Failing />));
      expect(screen.getByRole('tabpanel', { name: 'Agenda' })).toContainElement(screen.getByRole('alert'));
      expect(screen.getByRole('alert')).toHaveTextContent('This tab can’t be shown');
    });
  });
});
