import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { DropdownMenu, type DropdownMenuEntry } from './DropdownMenu.js';
import { expectExplained, expectUnavailable } from '../../test/availability.js';

function renderMenu(items: DropdownMenuEntry[], onParentKeyDown = vi.fn(), onParentPointerDown = vi.fn()) {
  render(
    // Stands in for a draggable row, whose drag listeners must not see
    // keys or pointer presses meant for the menu.
    <div onKeyDown={onParentKeyDown} onPointerDown={onParentPointerDown}>
      <DropdownMenu label="Actions for Item" items={items}>
        ⋯
      </DropdownMenu>
    </div>,
  );
  return screen.getByRole('button', { name: 'Actions for Item' });
}

const items = (onEdit = vi.fn(), onDelete = vi.fn()): DropdownMenuEntry[] => [
  { label: 'Edit', onSelect: onEdit },
  { label: 'Move to…', onSelect: vi.fn(), unavailable: 'Not now' },
  'separator',
  { label: 'Delete', onSelect: onDelete, variant: 'danger' },
];

describe('DropdownMenu', () => {
  it('marks its trigger as a closed menu button until clicked', () => {
    const trigger = renderMenu(items());
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menu')).toBeNull();

    fireEvent.click(trigger);

    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const menu = screen.getByRole('menu', { name: 'Actions for Item' });
    expect(trigger).toHaveAttribute('aria-controls', menu.id);
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Edit', 'Move to…', 'Delete']);
    expect(screen.getByRole('separator')).toBeInTheDocument();
  });

  it('focuses the first item on opening', () => {
    fireEvent.click(renderMenu(items()));
    expect(screen.getByRole('menuitem', { name: 'Edit' })).toHaveFocus();
  });

  it('moves focus between items with the arrow keys, Home, and End, wrapping at the ends', () => {
    fireEvent.click(renderMenu(items()));
    const edit = screen.getByRole('menuitem', { name: 'Edit' });
    const move = screen.getByRole('menuitem', { name: 'Move to…' });
    const del = screen.getByRole('menuitem', { name: 'Delete' });

    // "Move to…" can't be used, but can still say why.
    fireEvent.keyDown(edit, { key: 'ArrowDown' });
    expect(move).toHaveFocus();
    fireEvent.keyDown(move, { key: 'ArrowDown' });
    expect(del).toHaveFocus();
    fireEvent.keyDown(del, { key: 'ArrowDown' });
    expect(edit).toHaveFocus();
    fireEvent.keyDown(edit, { key: 'ArrowUp' });
    expect(del).toHaveFocus();
    fireEvent.keyDown(del, { key: 'Home' });
    expect(edit).toHaveFocus();
    fireEvent.keyDown(edit, { key: 'End' });
    expect(del).toHaveFocus();
  });

  it('stays open, and says why, when an item that can’t be used is chosen', () => {
    const onMove = vi.fn();
    fireEvent.click(renderMenu([{ label: 'Move to…', onSelect: onMove, unavailable: 'Not now' }]));
    const move = screen.getByRole('menuitem', { name: 'Move to…' });
    expectUnavailable(move, 'Not now');
    fireEvent.click(move);
    expectExplained('Not now');
    expect(onMove).not.toHaveBeenCalled();

    // Escape closes what opened last first.
    fireEvent.keyDown(move, { key: 'Escape' });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('closes on Escape and returns focus to the trigger', () => {
    const trigger = renderMenu(items());
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Edit' }), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('closes, refocuses the trigger, and runs the item when one is chosen', () => {
    const onDelete = vi.fn();
    const trigger = renderMenu(items(vi.fn(), onDelete));
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it('closes when clicked again while open', () => {
    const trigger = renderMenu(items());
    fireEvent.click(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('keeps key and pointer presses inside it from reaching its ancestors', () => {
    const onParentKeyDown = vi.fn();
    const onParentPointerDown = vi.fn();
    const trigger = renderMenu(items(), onParentKeyDown, onParentPointerDown);
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    const edit = screen.getByRole('menuitem', { name: 'Edit' });
    fireEvent.keyDown(edit, { key: 'Enter' });
    fireEvent.pointerDown(edit);
    expect(onParentKeyDown).not.toHaveBeenCalled();
    expect(onParentPointerDown).not.toHaveBeenCalled();
  });
});
