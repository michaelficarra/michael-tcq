import { describe, it, expect } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import type { ReactNode } from 'react';
import { useKeepFocus } from './useKeepFocus.js';

/** The page that a test draws in: one open tab, and one hidden. */
function Page({ children }: { children?: ReactNode }) {
  useKeepFocus();
  return (
    <>
      <div role="tabpanel" aria-label="Agenda" hidden />
      <div role="tabpanel" aria-label="Queue">
        {children}
      </div>
    </>
  );
}

/** Draw `before`, focus its button called "Focused", then draw `after` in its place. */
async function change(before: ReactNode, after: ReactNode) {
  const { rerender } = render(<Page>{before}</Page>);
  act(() => screen.getByRole('button', { name: 'Focused' }).focus());
  // Awaited, as the hook hears of changes to the page just after they are made.
  await act(async () => rerender(<Page>{after}</Page>));
}

const focused = <button type="button">Focused</button>;

/** A list with a row for each of `names`, with the focused button in the row called "b". */
const list = (names: string) => (
  <ul aria-label="List" data-focus-home>
    {[...names].map((name) => (
      <li key={name} aria-label={name} data-focus-home>
        {name === 'b' ? focused : name}
      </li>
    ))}
  </ul>
);

describe('useKeepFocus', () => {
  it('moves the focus to what held the control that had it', async () => {
    const group = (children?: ReactNode) => (
      <div role="group" data-focus-home>
        <p>{children}</p>
      </div>
    );
    await change(group(focused), group());
    expect(screen.getByRole('group')).toHaveFocus();
  });

  it('moves it to the row that takes the place of the one that had it', async () => {
    await change(list('abc'), list('ac'));
    expect(screen.getByRole('listitem', { name: 'c' })).toHaveFocus();
  });

  it('moves it to the row before, once there is none after', async () => {
    await change(list('ab'), list('a'));
    expect(screen.getByRole('listitem', { name: 'a' })).toHaveFocus();
  });

  it('moves it to the home that replaces the one that had it', async () => {
    const replaced = (
      <button type="button" data-focus-home>
        Focused
      </button>
    );
    const around = (home: ReactNode) => (
      <>
        <div data-focus-home>before</div>
        {home}
        <div data-focus-home>after</div>
      </>
    );
    await change(around(replaced), around(<section aria-label="Replacement" data-focus-home />));
    expect(screen.getByRole('region', { name: 'Replacement' })).toHaveFocus();
  });

  it('moves it to the list, once it has no rows', async () => {
    await change(list('b'), list(''));
    expect(screen.getByRole('list')).toHaveFocus();
  });

  it('passes over a dialog that is closed, though it stays on the page', async () => {
    const closed = <dialog key="dialog" data-focus-home />;
    await change([<section key="queue" data-focus-home children={focused} />, closed], [closed]);
    expect(screen.getByRole('tabpanel', { name: 'Queue' })).toHaveFocus();
  });

  it('moves it to the open tab’s panel when nothing nearer is left', async () => {
    await change(<div data-focus-home>{focused}</div>, null);
    expect(screen.getByRole('tabpanel')).toHaveFocus();
  });

  it('leaves the focus where whatever changed the page put it', async () => {
    const other = (
      <input
        aria-label="Other"
        ref={(input) => {
          input?.focus();
        }}
      />
    );
    await change(focused, other);
    expect(screen.getByRole('textbox', { name: 'Other' })).toHaveFocus();
  });

  it('gives the focus to nothing once the user has left the control that goes', async () => {
    const { rerender } = render(<Page>{focused}</Page>);
    const button = screen.getByRole('button', { name: 'Focused' });
    await act(async () => button.focus());
    await act(async () => button.blur());
    await act(async () => rerender(<Page />));
    expect(document.body).toHaveFocus();
  });

  it('lets a home take the focus only this once', async () => {
    await change(list('abc'), list('ac'));
    const row = screen.getByRole('listitem', { name: 'c' });
    expect(row).toHaveAttribute('tabindex', '-1');
    act(() => row.blur());
    expect(row).not.toHaveAttribute('tabindex');
  });
});
