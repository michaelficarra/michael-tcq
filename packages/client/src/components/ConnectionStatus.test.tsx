import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ConnectionStatus } from './ConnectionStatus.js';

describe('ConnectionStatus', () => {
  it('says "Live" when connected', () => {
    render(<ConnectionStatus connected={true} activeConnections={3} />);
    expect(screen.getByRole('status')).toHaveTextContent(/^Live$/);
  });

  it('gives the connection count in its tooltip and to screen readers, outside the live region', () => {
    const { container } = render(<ConnectionStatus connected={true} activeConnections={3} />);
    const label = container.firstElementChild!;
    expect(label).toHaveAttribute('title', 'Connected — 3 active participant connections');
    expect(label).toHaveTextContent('Live — 3 active participant connections');
    // The live region holds only the word, so joins and leaves aren't announced.
    expect(screen.getByRole('status')).not.toHaveTextContent(/connections/);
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
    expect(container).not.toHaveTextContent(/connections?$/);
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
