import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react';
import { useState } from 'react';
import type { User } from '@tcq/shared';
import { MAX_USER_HANDLE_LENGTH } from '@tcq/shared';
import { UserCombobox, type SelectedUser } from './UserCombobox.js';

/** Build a directory `User` for a GitHub-style account. */
function ghUser(handle: string, name = handle, avatarUrl = `${handle}.png`): User {
  return {
    provider: 'github',
    // GitHub's accountId is a numeric id string; derive a stable fake one
    // from the handle so userKey() values stay distinct per handle.
    accountId: `id-${handle}`,
    handle,
    name,
    organisation: '',
    avatarUrl,
  };
}

/** A committed `{ user }` selection wrapping a GitHub account. */
function userSel(handle: string): SelectedUser {
  return { user: ghUser(handle) };
}

/**
 * Stub /api/users/autocomplete. Accepts plain GitHub-style users and wraps
 * each in a `DirectorySuggestion` ({ user }), returning the new
 * `{ suggestions }` response shape.
 */
function stubSuggestions(users: User[]) {
  return vi.fn(
    async (_url: string) =>
      new Response(JSON.stringify({ suggestions: users.map((user) => ({ user })) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
}

describe('UserCombobox (single)', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    // Use fake timers so we can flush the 250ms debounce deterministically.
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  it('commits the typed value as a handle on Enter even with no suggestion match (free-text fallback)', () => {
    globalThis.fetch = stubSuggestions([]) as unknown as typeof fetch;
    const onCommit = vi.fn();

    render(<UserCombobox mode="single" onCommit={onCommit} ariaLabel="Username" />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'no-such-user' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onCommit).toHaveBeenCalledWith({ handle: 'no-such-user' });
  });

  it('debounces fetches by 250ms', async () => {
    const fetchMock = stubSuggestions([]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(<UserCombobox mode="single" onCommit={vi.fn()} ariaLabel="Username" />);
    const input = screen.getByRole('combobox');

    // Three quick keystrokes — only the final value should hit the network.
    fireEvent.change(input, { target: { value: 'a' } });
    fireEvent.change(input, { target: { value: 'al' } });
    fireEvent.change(input, { target: { value: 'ali' } });

    // Before the debounce window elapses, no call has been made.
    // (The mount-time effect also schedules a fetch, so just make sure the
    // *most recent* state is the one queried after timers flush.)
    act(() => {
      vi.advanceTimersByTime(249);
    });
    expect(fetchMock).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = fetchMock.mock.calls[0][0];
    expect(url).toContain('q=ali');
  });

  it('does NOT auto-select the first suggestion — Enter without ArrowDown commits the typed text', async () => {
    vi.useRealTimers();
    const fetchMock = stubSuggestions([ghUser('alice', 'Alice'), ghUser('allison', 'Allison')]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const onCommit = vi.fn();

    render(<UserCombobox mode="single" onCommit={onCommit} ariaLabel="Username" />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'al' } });

    await waitFor(() => screen.getByRole('option', { name: /alice/i }));

    // Even though suggestions are visible, Enter alone commits the typed
    // text as a free-text handle — no suggestion is highlighted yet.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith({ handle: 'al' });
  });

  it('does not fetch suggestions until the user types at least one character', async () => {
    const fetchMock = stubSuggestions([]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(<UserCombobox mode="single" onCommit={vi.fn()} ariaLabel="Username" autoFocus />);

    // The input mounts focused, but no fetch should fire from focus alone.
    // Advance past the debounce window to be sure.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // First user-driven edit unlocks the fetch.
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'a' } });
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not fetch suggestions when an initialValue pre-fills the input', () => {
    const fetchMock = stubSuggestions([]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(<UserCombobox mode="single" onCommit={vi.fn()} ariaLabel="Username" initialValue="admin" autoFocus />);

    // Pre-filled, focused, debounce window elapsed — still no fetch, because
    // the user hasn't actually edited the value.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not show the dropdown when the input is empty (focus alone is not a query)', async () => {
    vi.useRealTimers();
    const fetchMock = stubSuggestions([ghUser('alice', 'Alice')]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(<UserCombobox mode="single" onCommit={vi.fn()} ariaLabel="Username" autoFocus />);

    // Even after the focus + debounce + would-be-network roundtrip, no
    // listbox renders because the input is empty.
    await new Promise((r) => setTimeout(r, 350));
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('tells apart 2 people without handles who share a name and an organisation, and nobody else', async () => {
    vi.useRealTimers();
    const orcidUser = (accountId: string, name: string, organisation: string): User => ({
      provider: 'orcid',
      accountId,
      handle: undefined,
      name,
      organisation,
      avatarUrl: '',
    });
    globalThis.fetch = stubSuggestions([
      orcidUser('0000-0000-0000-0001', 'Alice Anderson', 'Example University'),
      orcidUser('0000-0000-0000-0002', 'Alice Anderson', 'Example University'),
      orcidUser('0000-0000-0000-0003', 'Alice Anderson', 'Example Institute'),
    ]) as unknown as typeof fetch;

    render(<UserCombobox mode="single" onCommit={vi.fn()} ariaLabel="Username" />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'alice' } });

    const options = await screen.findAllByRole('option');
    expect(options[0]).toHaveTextContent('0000-0000-0000-0001');
    expect(options[1]).toHaveTextContent('0000-0000-0000-0002');
    expect(options[2]).not.toHaveTextContent('0000-0000-0000-0003');
  });

  it('only commits a suggestion on a primary-button click', async () => {
    vi.useRealTimers();
    const fetchMock = stubSuggestions([ghUser('alice', 'Alice')]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const onCommit = vi.fn();

    render(<UserCombobox mode="single" onCommit={onCommit} ariaLabel="Username" />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'al' } });
    const option = await screen.findByRole('option', { name: /alice/i });

    // Right-click (button 2) and middle-click (button 1) must NOT commit —
    // those are context-menu / paste gestures, not selections.
    fireEvent.mouseDown(option, { button: 2 });
    fireEvent.mouseDown(option, { button: 1 });
    expect(onCommit).not.toHaveBeenCalled();

    // Primary click (button 0) commits the picked user.
    fireEvent.mouseDown(option, { button: 0 });
    expect(onCommit).toHaveBeenCalledWith({ user: ghUser('alice', 'Alice') });
  });

  it('ignores the suggestions for what was typed before, however late they arrive', async () => {
    /** Answers to the searches made so far, in order, each waiting to be sent. */
    const answers: ((users: User[]) => void)[] = [];
    globalThis.fetch = vi.fn(
      () =>
        new Promise<Response>((resolve) =>
          answers.push((users) => resolve(Response.json({ suggestions: users.map((user) => ({ user })) }))),
        ),
    ) as unknown as typeof fetch;
    const onCommit = vi.fn();

    render(<UserCombobox mode="single" onCommit={onCommit} ariaLabel="Username" />);
    const input = screen.getByRole('combobox');
    for (const text of ['a', 'alice']) {
      fireEvent.change(input, { target: { value: text } });
      act(() => vi.advanceTimersByTime(250));
    }
    expect(answers).toHaveLength(2);
    await act(async () => answers[1]([ghUser('alice', 'Alice')]));
    await act(async () => answers[0]([ghUser('aaron', 'Aaron')]));

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      expect.stringContaining('Alice'),
    ]);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith({ user: ghUser('alice', 'Alice') });
  });

  it('selects the first suggestion after ArrowDown + Enter', async () => {
    vi.useRealTimers();
    const fetchMock = stubSuggestions([ghUser('alice', 'Alice'), ghUser('allison', 'Allison')]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const onCommit = vi.fn();

    render(<UserCombobox mode="single" onCommit={onCommit} ariaLabel="Username" />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'al' } });

    await waitFor(() => screen.getByRole('option', { name: /alice/i }));

    // ArrowDown moves the highlight from "nothing" to the first suggestion;
    // Enter then commits it as a picked user.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith({ user: ghUser('alice', 'Alice') });
  });

  it('marks the suggestion under the keyboard as selected', async () => {
    vi.useRealTimers();
    const fetchMock = stubSuggestions([ghUser('alice', 'Alice'), ghUser('allison', 'Allison')]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(<UserCombobox mode="single" onCommit={vi.fn()} ariaLabel="Username" />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'al' } });
    const [first, second] = await screen.findAllByRole('option');
    fireEvent.keyDown(input, { key: 'ArrowDown' });

    expect(first).toHaveAttribute('aria-selected', 'true');
    expect(second).toHaveAttribute('aria-selected', 'false');
  });
});

describe('UserCombobox (multi)', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
  });

  it('commits a free-text token on Enter when no suggestion is selected', () => {
    globalThis.fetch = stubSuggestions([]) as unknown as typeof fetch;

    function Host() {
      const [values, setValues] = useState<SelectedUser[]>([]);
      return (
        <UserCombobox mode="multi" values={values} onChange={setValues} onTypedChange={() => {}} ariaLabel="Tokens" />
      );
    }
    render(<Host />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'plain-text' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(screen.getByText('plain-text')).toBeInTheDocument();
  });

  it('treats comma as a commit key for tokens', () => {
    globalThis.fetch = stubSuggestions([]) as unknown as typeof fetch;

    function Host() {
      const [values, setValues] = useState<SelectedUser[]>([]);
      return (
        <UserCombobox mode="multi" values={values} onChange={setValues} onTypedChange={() => {}} ariaLabel="Tokens" />
      );
    }
    render(<Host />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: '@alice' } });
    fireEvent.keyDown(input, { key: ',' });

    // The leading @ is normalised away by normaliseGithubUsername.
    expect(screen.getByText('alice')).toBeInTheDocument();
  });

  it('does not duplicate an existing token', () => {
    globalThis.fetch = stubSuggestions([]) as unknown as typeof fetch;
    const onChange = vi.fn();

    render(
      <UserCombobox
        mode="multi"
        values={[{ handle: 'alice' }]}
        onChange={onChange}
        onTypedChange={() => {}}
        ariaLabel="Tokens"
      />,
    );
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'Alice' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onChange).not.toHaveBeenCalled();
  });

  it('does NOT commit on blur — typed draft stays put for the user to commit explicitly', () => {
    vi.useRealTimers();
    globalThis.fetch = stubSuggestions([]) as unknown as typeof fetch;
    const onChange = vi.fn();

    render(<UserCombobox mode="multi" values={[]} onChange={onChange} onTypedChange={() => {}} ariaLabel="Tokens" />);
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'alice' } });

    // Blurring the input must not turn the draft into a chip; the user
    // explicitly presses Enter / comma / clicks a suggestion to commit.
    fireEvent.blur(input);
    return new Promise<void>((r) =>
      setTimeout(() => {
        expect(onChange).not.toHaveBeenCalled();
        r();
      }, 200),
    );
  });

  // As when its form is drawn again elsewhere on the page.
  it('starts with the text given, without suggestions for it until it is edited', async () => {
    const fetchMock = stubSuggestions([ghUser('alice')]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    render(<UserCombobox mode="multi" values={[]} initialText="ali" onChange={vi.fn()} onTypedChange={() => {}} />);
    expect(screen.getByRole('combobox')).toHaveValue('ali');
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('renders a picked user chip with that user’s avatar', () => {
    globalThis.fetch = stubSuggestions([]) as unknown as typeof fetch;

    const { container } = render(
      <UserCombobox
        mode="multi"
        values={[{ user: ghUser('alice', 'Alice', 'https://example.test/alice.png') }]}
        onChange={vi.fn()}
        onTypedChange={vi.fn()}
        ariaLabel="Tokens"
      />,
    );

    // The chip's <img> renders the picked user's own avatarUrl — never a
    // synthesised github.com/<login>.png URL.
    const sources = Array.from(container.querySelectorAll('img')).map((img) => img.getAttribute('src'));
    expect(sources).toContain('https://example.test/alice.png');
    expect(sources.some((s) => s?.includes('github.com/'))).toBe(false);
    // The chip shows the handle.
    expect(screen.getByText('alice')).toBeInTheDocument();
  });

  it('renders a free-text handle chip with the fallback silhouette (no GitHub URL)', () => {
    globalThis.fetch = stubSuggestions([]) as unknown as typeof fetch;

    const { container } = render(
      <UserCombobox
        mode="multi"
        values={[{ handle: 'someone' }]}
        onChange={vi.fn()}
        onTypedChange={() => {}}
        ariaLabel="Tokens"
      />,
    );

    const sources = Array.from(container.querySelectorAll('img')).map((img) => img.getAttribute('src') ?? '');
    // The silhouette fallback is a data: URI; never a github.com URL.
    expect(sources.some((s) => s.startsWith('data:'))).toBe(true);
    expect(sources.some((s) => s.includes('github.com/'))).toBe(false);
    expect(screen.getByText('someone')).toBeInTheDocument();
  });

  it('removes the last token on Backspace into an empty input', () => {
    globalThis.fetch = stubSuggestions([]) as unknown as typeof fetch;

    function Host() {
      const [values, setValues] = useState<SelectedUser[]>([userSel('alice'), userSel('bob')]);
      return (
        <UserCombobox mode="multi" values={values} onChange={setValues} onTypedChange={() => {}} ariaLabel="Tokens" />
      );
    }
    render(<Host />);
    const input = screen.getByRole('combobox');
    fireEvent.keyDown(input, { key: 'Backspace' });

    expect(screen.queryByText('bob')).not.toBeInTheDocument();
    expect(screen.getByText('alice')).toBeInTheDocument();
  });
});

describe('UserCombobox — its suggestion list', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it.each(['single', 'multi'] as const)(
    'says it is expanded, and keeps Escape to itself, only while suggestions show (%s)',
    async (mode) => {
      globalThis.fetch = stubSuggestions([ghUser('alice')]) as unknown as typeof fetch;
      const onFormKeyDown = vi.fn((e: { defaultPrevented: boolean }) => e.defaultPrevented);
      render(
        <form onKeyDown={onFormKeyDown}>
          {mode === 'single' ? (
            <UserCombobox mode="single" onCommit={vi.fn()} ariaLabel="Username" />
          ) : (
            <UserCombobox mode="multi" values={[]} onChange={vi.fn()} onTypedChange={() => {}} ariaLabel="Username" />
          )}
        </form>,
      );
      const input = screen.getByRole('combobox');

      // Focused and empty, there is nothing to expand or to close.
      fireEvent.focus(input);
      expect(input).toHaveAttribute('aria-expanded', 'false');
      expect(input).not.toHaveAttribute('aria-controls');
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(onFormKeyDown).toHaveLastReturnedWith(false);

      fireEvent.change(input, { target: { value: 'al' } });
      expect(await screen.findByRole('listbox')).toHaveAttribute('id', input.getAttribute('aria-controls'));
      expect(input).toHaveAttribute('aria-expanded', 'true');
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(onFormKeyDown).toHaveLastReturnedWith(true);
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
      expect(input).toHaveAttribute('aria-expanded', 'false');
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(onFormKeyDown).toHaveLastReturnedWith(false);
    },
  );
});

describe('UserCombobox — while an input method composes text', () => {
  it.each(['single', 'multi'] as const)('leaves Enter and Escape to it (%s)', (mode) => {
    const onCommit = vi.fn();
    const onCancel = vi.fn();
    render(
      mode === 'single' ? (
        <UserCombobox mode="single" onCommit={onCommit} onCancel={onCancel} ariaLabel="Username" />
      ) : (
        <UserCombobox mode="multi" values={[]} onChange={onCommit} onTypedChange={() => {}} ariaLabel="Username" />
      ),
    );
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'alice' } });
    for (const key of ['Enter', 'Escape']) fireEvent.keyDown(input, { key, isComposing: true });
    expect(onCommit).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();
    expect(input).toHaveValue('alice');
  });
});

describe('UserCombobox — where its suggestions go', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** The part of an 800px tall page that is in view, which a phone's keyboard covers the rest of. */
  class FakeViewport extends EventTarget {
    height = 800;
    offsetTop = 0;
  }

  it('stays clear of a phone’s keyboard, above the field if there is no room below, as it comes and goes', async () => {
    const viewport = new FakeViewport();
    vi.stubGlobal('visualViewport', viewport);
    vi.stubGlobal('innerHeight', 800);
    // jsdom lays nothing out, so every element has the field's place, and its height.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(16, 400, 300, 40));
    globalThis.fetch = stubSuggestions([ghUser('alice')]) as unknown as typeof fetch;
    render(<UserCombobox mode="multi" values={[]} onChange={vi.fn()} onTypedChange={() => {}} ariaLabel="People" />);
    const input = screen.getByRole('combobox');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'al' } });
    const list = await screen.findByRole('listbox');
    expect(parseFloat(list.style.top)).toBeGreaterThan(440);

    act(() => {
      viewport.height = 460;
      viewport.dispatchEvent(new Event('resize'));
    });
    expect(parseFloat(list.style.top) + 40).toBeLessThan(400);

    // Safari moves the view down the page as well, over what was above the field.
    act(() => {
      Object.assign(viewport, { height: 420, offsetTop: 380 });
      viewport.dispatchEvent(new Event('scroll'));
    });
    expect(parseFloat(list.style.top)).toBeGreaterThan(440);
  });
});

describe('UserCombobox limits', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    globalThis.fetch = stubSuggestions([]) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('caps the typed text in both modes', () => {
    render(
      <>
        <UserCombobox mode="single" onCommit={vi.fn()} ariaLabel="One" />
        <UserCombobox mode="multi" values={[]} onChange={vi.fn()} onTypedChange={() => {}} ariaLabel="Many" />
      </>,
    );
    expect(screen.getByLabelText('One')).toHaveAttribute('maxLength', String(MAX_USER_HANDLE_LENGTH));
    expect(screen.getByLabelText('Many')).toHaveAttribute('maxLength', String(MAX_USER_HANDLE_LENGTH));
  });

  it('accepts no more than maxValues selections, but still allows removing them', () => {
    function Harness() {
      const [values, setValues] = useState<SelectedUser[]>([{ handle: 'alice' }]);
      return (
        <UserCombobox
          mode="multi"
          values={values}
          onChange={setValues}
          onTypedChange={() => {}}
          ariaLabel="Tokens"
          maxValues={2}
        />
      );
    }
    render(<Harness />);
    const input = screen.getByRole('combobox');

    fireEvent.change(input, { target: { value: 'bob' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(input).toHaveAttribute('readOnly');
    expect(input).toHaveAttribute('placeholder', 'At most 2');

    fireEvent.change(input, { target: { value: 'carol' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByText('carol')).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(screen.queryByText('bob')).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute('readOnly');
  });
});
