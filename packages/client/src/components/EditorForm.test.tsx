/**
 * The frame that the editors of the Agenda and Log tabs share, drawn in place.
 * What it does in the phone's sheet is tested with the editors themselves, in
 * `FormSheet.test.tsx`.
 */

import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { EditorForm } from './EditorForm.js';
import { dialogAutoFocusAtEnd } from '../hooks/useNativeDialog.js';
import { makeMeeting } from '../test/makeMeeting.js';
import { TestMeetingProvider } from '../test/TestMeetingProvider.js';

/** An editor of 1 field, for a text of several lines or of 1. */
function Editor({ multiline = false, onSubmit = () => {}, onCancel = () => {} }) {
  const [text, setText] = useState('As saved');
  const Field = multiline ? 'textarea' : 'input';
  return (
    <TestMeetingProvider meeting={makeMeeting()}>
      <EditorForm
        title="Edit Something"
        label="Something"
        submitLabel="Save"
        multiline={multiline}
        error={null}
        grownBy={text}
        onSubmit={onSubmit}
        onCancel={onCancel}
      >
        <Field
          ref={dialogAutoFocusAtEnd}
          value={text}
          onChange={(e: { target: { value: string } }) => setText(e.target.value)}
        />
      </EditorForm>
    </TestMeetingProvider>
  );
}

describe('EditorForm, in place', () => {
  const form = () => screen.getByRole('form', { name: 'Something' });
  const field = () => screen.getByRole('textbox');

  it.each([
    [false, 'Enter to save · Esc to cancel'],
    [true, 'Ctrl/Cmd+Enter to save'],
  ])('says which keys do the same as its buttons (multiline: %s)', (multiline, hint) => {
    render(<Editor multiline={multiline} />);
    expect(form()).toHaveTextContent(hint);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('is cancelled by Esc when it takes 1 line', () => {
    const onCancel = vi.fn();
    render(<Editor onCancel={onCancel} />);
    // For an input method, to discard the text that it is composing.
    fireEvent.keyDown(field(), { key: 'Escape', isComposing: true });
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('is saved by Ctrl+Enter or Cmd+Enter, but neither by Enter nor cancelled by Esc, when it takes more', () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    render(<Editor multiline onSubmit={onSubmit} onCancel={onCancel} />);
    fireEvent.keyDown(field(), { key: 'Escape' });
    fireEvent.keyDown(field(), { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(field(), { key: 'Enter', metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onCancel).not.toHaveBeenCalled();
  });

  describe('keeping all of itself in view', () => {
    let scrollIntoView: Mock<Element['scrollIntoView']>;
    const original = Element.prototype.scrollIntoView;
    beforeEach(() => {
      // Browsers have begun to return a promise, which mustn't reach React as an effect's cleanup.
      scrollIntoView = vi.fn(() => Promise.resolve() as unknown as void);
      Element.prototype.scrollIntoView = scrollIntoView;
    });
    afterEach(() => {
      Element.prototype.scrollIntoView = original;
    });

    it('scrolls to the whole form, buttons and all, as it opens and as its text grows', () => {
      const { unmount } = render(<Editor />);
      expect(scrollIntoView.mock.contexts).toEqual([form()]);
      expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'nearest' });
      fireEvent.change(field(), { target: { value: 'As saved, and more' } });
      expect(scrollIntoView).toHaveBeenCalledTimes(2);
      unmount();
    });

    it('leaves the page where it is once its user is elsewhere', () => {
      render(<Editor />);
      field().blur();
      scrollIntoView.mockClear();
      fireEvent.change(field(), { target: { value: 'As saved, and more' } });
      expect(scrollIntoView).not.toHaveBeenCalled();
    });
  });
});
