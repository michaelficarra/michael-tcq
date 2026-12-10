/**
 * A QR code for `value`, drawn as an inline SVG from `lean-qr`'s module
 * matrix. It scales to whatever box it's given, so callers size it with CSS
 * alone.
 *
 * The code is always dark on white, with the 4-module quiet zone the QR spec
 * requires, so phone cameras can read it in dark mode too.
 */

import { useMemo } from 'react';
import { generate } from 'lean-qr';
import { toSvgPath } from 'lean-qr/extras/svg';

/** Width of the blank margin around the code, in modules. */
const QUIET_ZONE = 4;

interface QrCodeProps {
  value: string;
  /** Accessible name for the image. */
  label: string;
  className?: string;
}

export function QrCode({ value, label, className }: QrCodeProps) {
  const { size, path } = useMemo(() => {
    const code = generate(value);
    return { size: code.size, path: toSvgPath(code) };
  }, [value]);
  const extent = size + 2 * QUIET_ZONE;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`${-QUIET_ZONE} ${-QUIET_ZONE} ${extent} ${extent}`}
      // Modules must stay sharp-edged squares at any scale; anti-aliased
      // seams between them make codes harder to scan.
      shapeRendering="crispEdges"
      role="img"
      aria-label={label}
      className={className}
    >
      <rect x={-QUIET_ZONE} y={-QUIET_ZONE} width={extent} height={extent} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
