import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { generate } from 'lean-qr';
import { QrCode } from './QrCode.js';

const URL_A = 'https://example.com/meeting/brave-otters-swim-quickly';
const URL_B = 'https://example.com/meeting/calm-dodos-notice-politely';

describe('QrCode', () => {
  it('is an image named by its label', () => {
    render(<QrCode value={URL_A} label="QR code for the meeting link" />);
    expect(screen.getByRole('img', { name: 'QR code for the meeting link' })).toBeInTheDocument();
  });

  it('frames the code in a 4-module quiet zone', () => {
    render(<QrCode value={URL_A} label="QR code" />);
    const size = generate(URL_A).size;
    expect(screen.getByRole('img')).toHaveAttribute('viewBox', `-4 -4 ${size + 8} ${size + 8}`);
  });

  it('draws dark modules on a white ground whatever the theme', () => {
    render(<QrCode value={URL_A} label="QR code" />);
    const svg = screen.getByRole('img');
    expect(svg.querySelector('rect')).toHaveAttribute('fill', '#fff');
    const path = svg.querySelector('path');
    expect(path).toHaveAttribute('fill', '#000');
    expect(path?.getAttribute('d')).toMatch(/^M/);
  });

  it('draws a different code for a different value', () => {
    const { rerender } = render(<QrCode value={URL_A} label="QR code" />);
    const first = screen.getByRole('img').querySelector('path')?.getAttribute('d');
    rerender(<QrCode value={URL_B} label="QR code" />);
    const second = screen.getByRole('img').querySelector('path')?.getAttribute('d');
    expect(second).not.toBe(first);
  });
});
