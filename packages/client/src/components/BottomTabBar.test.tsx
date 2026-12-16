import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { BottomTabBar } from './BottomTabBar.js';
import { PreferencesProvider } from '../contexts/PreferencesContext.js';

/** The bar reads PreferencesContext, for More's Preferences item. */
function renderBar(ui: ReactElement) {
  return render(<PreferencesProvider>{ui}</PreferencesProvider>);
}

function openMore() {
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  return screen.getByRole('menu');
}

describe('BottomTabBar', () => {
  it('names its views as the top bar’s tabs do', () => {
    renderBar(<BottomTabBar activeTab="queue" onTabChange={() => {}} />);
    const bar = screen.getByRole('navigation', { name: 'Meeting sections' });
    const tablist = within(bar).getByRole('tablist', { name: 'Meeting views' });
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Agenda', 'Queue', 'Log']);
    expect(screen.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('aria-controls', 'panel-agenda');
    expect(screen.getByRole('tab', { name: 'Agenda' })).toHaveAttribute('href', '#agenda');
  });

  it('marks the active tab as selected', () => {
    renderBar(<BottomTabBar activeTab="log" onTabChange={() => {}} />);
    expect(screen.getByRole('tab', { name: 'Log' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Queue' })).toHaveAttribute('aria-selected', 'false');
  });

  it('switches tab on a click, but leaves a modified click to the browser', () => {
    const onTabChange = vi.fn();
    renderBar(<BottomTabBar activeTab="queue" onTabChange={onTabChange} />);

    fireEvent.click(screen.getByRole('tab', { name: 'Agenda' }), { metaKey: true });
    expect(onTabChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: 'Agenda' }));
    expect(onTabChange).toHaveBeenCalledWith('agenda');
  });

  it('holds Help and the top bar’s menu under More', () => {
    renderBar(<BottomTabBar activeTab="queue" onTabChange={() => {}} onShare={() => {}} onPresent={() => {}} />);
    const menu = openMore();
    expect(
      within(menu)
        .getAllByRole('menuitem')
        // Without its key, which CSS leaves out on a phone.
        .map((item) => item.textContent.replace(/F$/, '')),
    ).toEqual(['Help', 'Share', 'Present', 'Preferences', 'Report an issue', 'Sign out']);
    expect(within(menu).getByRole('menuitem', { name: 'Sign out' })).toHaveAttribute('href', '/auth/logout');
  });

  it('stows away as a tab scrolls down, staying in the tab order, and comes back on a switch of tab', () => {
    const { rerender } = renderBar(
      <>
        <div data-testid="scroller" data-tab-scroller="" />
        <BottomTabBar activeTab="queue" onTabChange={() => {}} />
      </>,
    );
    const scroller = screen.getByTestId('scroller');
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 600 });
    const scrollTo = (y: number) => {
      Object.defineProperty(scroller, 'scrollTop', { configurable: true, writable: true, value: y });
      fireEvent.scroll(scroller);
    };
    const holder = () => screen.getByRole('navigation', { name: 'Meeting sections' }).closest('[data-stowed]');

    scrollTo(0);
    scrollTo(400);
    expect(holder()).not.toBeNull();
    // Out of sight, but a keyboard can still reach it, which brings it back.
    expect(screen.getByRole('tab', { name: 'Agenda' })).not.toHaveAttribute('tabindex', '-1');
    expect(holder()?.closest('[inert]')).toBeNull();

    rerender(
      <PreferencesProvider>
        <div data-testid="scroller" data-tab-scroller="" />
        <BottomTabBar activeTab="agenda" onTabChange={() => {}} />
      </PreferencesProvider>,
    );
    expect(holder()).toBeNull();
  });

  it('works More by key, from its first item', () => {
    renderBar(<BottomTabBar activeTab="queue" onTabChange={() => {}} onShare={() => {}} />);
    openMore();
    expect(screen.getByRole('menuitem', { name: 'Help' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(screen.getByRole('menuitem', { name: 'Share' })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
  });

  it('offers no Share when the page provides none', () => {
    renderBar(<BottomTabBar activeTab="queue" onTabChange={() => {}} />);
    expect(within(openMore()).queryByRole('menuitem', { name: 'Share' })).not.toBeInTheDocument();
  });

  it('opens the Help tab from More, closing the menu', () => {
    const onTabChange = vi.fn();
    renderBar(<BottomTabBar activeTab="queue" onTabChange={onTabChange} />);
    fireEvent.click(within(openMore()).getByRole('menuitem', { name: 'Help' }));
    expect(onTabChange).toHaveBeenCalledWith('help');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('marks More while the Help tab is open, as no tab is selected then', () => {
    const { rerender } = renderBar(<BottomTabBar activeTab="queue" onTabChange={() => {}} />);
    expect(screen.getByRole('button', { name: 'More' })).not.toHaveAttribute('data-active');

    rerender(
      <PreferencesProvider>
        <BottomTabBar activeTab="help" onTabChange={() => {}} />
      </PreferencesProvider>,
    );
    expect(screen.getByRole('button', { name: 'More' })).toHaveAttribute('data-active');
    for (const tab of screen.getAllByRole('tab')) expect(tab).toHaveAttribute('aria-selected', 'false');
  });

  it('closes the menu and focuses More before calling onShare, so the dialog hands focus back to it', () => {
    const onShare = vi.fn(() => expect(screen.getByRole('button', { name: 'More' })).toHaveFocus());
    renderBar(<BottomTabBar activeTab="queue" onTabChange={() => {}} onShare={onShare} />);
    fireEvent.click(within(openMore()).getByRole('menuitem', { name: 'Share' }));
    expect(onShare).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});
