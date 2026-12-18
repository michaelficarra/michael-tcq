import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { userKey, type User, type UserKey } from '@tcq/shared';
import { LEAVE_GRACE_MS } from '../hooks/useLeaveGrace.js';
import { AvatarStack } from './AvatarStack.js';

/** A GitHub user called `name`, whose login is its lower-case form. */
function person(name: string, organisation = ''): User {
  const login = name.toLowerCase();
  return { provider: 'github', accountId: login, handle: login, name, organisation, avatarUrl: '' };
}

const PEOPLE = [
  person('Alice', 'ACME'),
  person('Carol', 'Initech'),
  person('Dave'),
  person('Erin', 'Globex'),
  person('Frank'),
  person('Grace', 'Hooli'),
];
const USERS: Record<UserKey, User> = Object.fromEntries(PEOPLE.map((user) => [userKey(user), user]));
const keyOf = (login: string) => `github:${login}` as UserKey;

function renderStack(
  logins: string[],
  { viewer = null, pressable }: { viewer?: string | null; pressable?: boolean } = {},
) {
  return render(
    <AvatarStack
      userKeys={logins.map(keyOf)}
      users={USERS}
      viewerKey={viewer === null ? null : keyOf(viewer)}
      ariaLabel="+1s"
      size={18}
      maxVisible={4}
      pressable={pressable}
    />,
  );
}

const stack = () => screen.getByRole('group', { name: '+1s' });
// Found only while it shows, as a closed popover is hidden from everyone.
const list = () => screen.queryByRole('list', { name: '+1s' });
const lines = () =>
  within(list()!)
    .getAllByRole('listitem')
    .map((line) => line.textContent);

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

afterEach(() => {
  vi.useRealTimers();
});

describe('AvatarStack', () => {
  it('is a button named for the faces it shows, and how many more there are', () => {
    renderStack(['carol', 'dave', 'erin', 'frank', 'grace', 'alice'], { viewer: 'alice' });
    const button = within(stack()).getByRole('button');
    expect(button).toHaveAccessibleName('Alice, Carol, Dave, Erin, and 2 more');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(list()).not.toBeInTheDocument();
  });

  it('lists everyone when pressed, 1 per line, with their organisations, the viewer first', () => {
    renderStack(['carol', 'dave', 'erin', 'frank', 'grace', 'alice'], { viewer: 'alice' });
    fireEvent.click(within(stack()).getByRole('button'));

    expect(within(stack()).getByRole('button')).toHaveAttribute('aria-expanded', 'true');
    expect(lines()).toEqual(['Alice (ACME)', 'Carol (Initech)', 'Dave', 'Erin (Globex)', 'Frank', 'Grace (Hooli)']);
  });

  it('lists them when "and N more" is pressed too, and closes when pressed again', () => {
    renderStack(['carol', 'dave', 'erin', 'frank', 'grace']);
    fireEvent.click(screen.getByText('and 1 more'));
    expect(lines()).toHaveLength(5);

    fireEvent.click(screen.getByText('and 1 more'));
    expect(list()).not.toBeInTheDocument();
  });

  it('closes on a click on the list, as nothing in it can be pressed', () => {
    renderStack(['carol', 'dave']);
    fireEvent.click(within(stack()).getByRole('button'));
    fireEvent.click(within(list()!).getByText('Carol'));
    expect(list()).not.toBeInTheDocument();
  });

  it('closes once the mouse has left both the faces and the list, giving it time to cross between them', () => {
    vi.useFakeTimers();
    renderStack(['carol', 'dave']);
    fireEvent.click(within(stack()).getByRole('button'));

    // The list is inside the stack, so reaching it is coming back.
    fireEvent.pointerLeave(stack(), { pointerType: 'mouse' });
    wait(LEAVE_GRACE_MS - 1);
    fireEvent.pointerEnter(stack(), { pointerType: 'mouse' });
    wait(LEAVE_GRACE_MS);
    expect(list()).toBeInTheDocument();

    fireEvent.pointerLeave(stack(), { pointerType: 'mouse' });
    wait(LEAVE_GRACE_MS);
    expect(list()).not.toBeInTheDocument();
  });

  it('stays open as the finger that opened it lifts, which browsers count as leaving', () => {
    vi.useFakeTimers();
    renderStack(['carol', 'dave']);
    fireEvent.click(within(stack()).getByRole('button'));
    fireEvent.pointerLeave(stack(), { pointerType: 'touch' });
    wait(LEAVE_GRACE_MS);
    expect(list()).toBeInTheDocument();
  });

  it('leaves the focus where it is when the list is pressed', () => {
    renderStack(['carol', 'dave']);
    fireEvent.click(within(stack()).getByRole('button'));
    expect(fireEvent.mouseDown(within(list()!).getByText('Carol'))).toBe(false);
  });

  it('lists somebody the meeting has no record of as unknown', () => {
    renderStack(['carol', 'nobody']);
    fireEvent.click(within(stack()).getByRole('button'));
    expect(lines()).toEqual(['Carol (Initech)', 'unknown']);
  });

  it('drops the hover text of its faces while the list is open, as the list says more', () => {
    renderStack(['carol', 'dave']);
    const titles = () =>
      within(within(stack()).getByRole('button'))
        .getAllByRole('img')
        .map((img) => img.getAttribute('title'));
    expect(titles()).toEqual(['Carol (@carol · github)', 'Dave (@dave · github)']);

    fireEvent.click(within(stack()).getByRole('button'));
    expect(titles()).toEqual([null, null]);
  });

  it('can be left unpressable, where there is nothing to act on', () => {
    renderStack(['carol', 'dave', 'erin', 'frank', 'grace'], { pressable: false });
    expect(within(stack()).queryByRole('button')).toBeNull();
    expect(within(stack()).getAllByRole('img')).toHaveLength(4);
    expect(stack()).toHaveTextContent('and 1 more');
  });
});
