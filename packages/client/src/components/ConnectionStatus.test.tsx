import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ConnectionStatus, MeetingLiveStatus } from './ConnectionStatus.js';

describe('ConnectionStatus', () => {
  it('says "Live" when connected', () => {
    render(<ConnectionStatus connected={true} activeConnections={3} />);
    expect(screen.getByRole('status')).toHaveTextContent(/^Live$/);
  });

  it('shows the connection count in parentheses after the word, outside the live region', () => {
    const { rerender } = render(<ConnectionStatus connected={true} activeConnections={3} />);
    expect(screen.getByRole('status').nextElementSibling).toHaveTextContent(/^\(3\)$/);
    // The live region holds only the word, so joins and leaves aren't announced.
    expect(screen.getByRole('status')).toHaveTextContent(/^Live$/);

    rerender(<ConnectionStatus connected={true} activeConnections={4} />);
    expect(screen.getByText('(4)')).toBeInTheDocument();
    expect(screen.queryByText('(3)')).not.toBeInTheDocument();
  });

  it('says what the count means in its tooltip and, in place of the bare number, to screen readers', () => {
    const { container } = render(<ConnectionStatus connected={true} activeConnections={3} />);
    expect(container.firstElementChild).toHaveAttribute('title', 'Connected — 3 active participant connections');
    expect(screen.getByText('(3)')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('— 3 active participant connections')).toHaveClass('sr-only');
  });

  it('gives no count until the server has sent one', () => {
    const { container } = render(<ConnectionStatus connected={true} activeConnections={0} />);
    expect(container).toHaveTextContent(/^Live$/);
    expect(container.firstElementChild).toHaveAttribute('title', 'Connected');
  });

  it('uses the singular for one connection', () => {
    const { container } = render(<ConnectionStatus connected={true} activeConnections={1} />);
    expect(container.firstElementChild).toHaveAttribute('title', 'Connected — 1 active participant connection');
  });

  it('says "Disconnected", without a count, when the connection drops', () => {
    const { container, rerender } = render(<ConnectionStatus connected={true} activeConnections={2} />);
    rerender(<ConnectionStatus connected={false} activeConnections={2} />);

    expect(screen.getByRole('status')).toHaveTextContent(/^Disconnected$/);
    expect(container.firstElementChild).toHaveAttribute('title', 'Disconnected from server');
    expect(container).toHaveTextContent(/^Disconnected$/);
  });

  it('says "Connecting…" before the first connection', () => {
    render(<ConnectionStatus connected={false} activeConnections={0} connecting />);
    expect(screen.getByRole('status')).toHaveTextContent(/^Connecting…$/);
  });

  it('says "Live" once connected, even while still loading', () => {
    render(<ConnectionStatus connected={true} activeConnections={1} connecting />);
    expect(screen.getByRole('status')).toHaveTextContent(/^Live$/);
  });

  it('keeps the dot decorative, so colour never carries the meaning alone', () => {
    const { container } = render(<ConnectionStatus connected={false} activeConnections={0} />);
    const dot = container.querySelector('[aria-hidden="true"]');
    expect(dot).toBeInTheDocument();
    expect(dot).toBeEmptyDOMElement();
  });
});

describe('ConnectionStatus, short', () => {
  it('lets the count stand for "Live", without parentheses, keeping the word for screen readers', () => {
    const { container } = render(<ConnectionStatus connected={true} activeConnections={3} short />);
    const word = screen.getByRole('status');
    expect(word).toHaveTextContent(/^Live$/);
    expect(word).toHaveClass('sr-only');
    expect(word.nextElementSibling).toHaveTextContent(/^3$/);
    expect(container.firstElementChild).toHaveAttribute('title', 'Connected — 3 active participant connections');
    expect(screen.getByText('— 3 active participant connections')).toHaveClass('sr-only');
  });

  it('keeps the word whenever there is no count to stand for it, so that the dot is never alone', () => {
    const { rerender } = render(<ConnectionStatus connected={true} activeConnections={0} short />);
    expect(screen.getByText('Live')).not.toHaveClass('sr-only');

    rerender(<ConnectionStatus connected={false} activeConnections={3} short />);
    expect(screen.getByText('Disconnected')).not.toHaveClass('sr-only');

    rerender(<ConnectionStatus connected={false} activeConnections={0} connecting short />);
    expect(screen.getByText('Connecting…')).not.toHaveClass('sr-only');
  });
});

describe('MeetingLiveStatus', () => {
  it('reads as the connection status of someone in the meeting does', () => {
    const inMeeting = render(<ConnectionStatus connected={true} activeConnections={3} />).container;
    const outside = render(<MeetingLiveStatus connections={3} />).container;
    expect(outside.textContent).toBe(inMeeting.textContent);
  });

  it("describes the meeting's connections, without claiming the viewer is connected", () => {
    const { container } = render(<MeetingLiveStatus connections={1} />);
    expect(container.firstElementChild).toHaveAttribute('title', '1 active participant connection');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
