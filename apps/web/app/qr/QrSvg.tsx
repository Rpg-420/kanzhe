'use client';

/**
 * Local, dependency-free QR renderer for TOTP enrolment.
 *
 * The encoder in ./QRCode is a verbatim copy of the MIT-licensed QRCode.js by
 * Kazuhiko Arase (shipped in node_modules/qrcode-terminal/vendor/QRCode). It is
 * pure JavaScript with no DOM or network access, so the otpauth URI — which
 * contains the one-time TOTP secret — is encoded entirely inside the browser
 * and never sent to a third-party QR service.
 */
import { useMemo } from 'react';
import QRCode from './QRCode';
import QRErrorCorrectLevel from './QRCode/QRErrorCorrectLevel';

type Level = keyof typeof QRErrorCorrectLevel;

export interface QrSvgProps {
  /** The value to encode (e.g. an otpauth:// provisioning URI). */
  value: string;
  /** Rendered width/height in CSS pixels. Defaults to 192. */
  size?: number;
  /** Optional accessible label; also emitted as an SVG <title>. */
  title?: string;
  className?: string;
}

interface QrMatrix {
  path: string;
  /** Full canvas size in modules, including the quiet zone. */
  dimension: number;
}

/** Quiet zone (in modules) required by the QR spec for reliable scanning. */
const QUIET_ZONE = 4;

/**
 * Build a compact SVG path (one sub-path per dark module) from the encoder's
 * boolean matrix. Returns null when the input cannot be encoded.
 */
function buildMatrix(value: string): QrMatrix | null {
  try {
    const level: Level = 'M';
    const qr = new QRCode(-1, QRErrorCorrectLevel[level]);
    qr.addData(value);
    qr.make();

    const modules = qr.modules as boolean[][];
    const count = modules.length;
    if (!count) return null;

    let path = '';
    for (let y = 0; y < count; y += 1) {
      const row = modules[y];
      for (let x = 0; x < row.length; x += 1) {
        if (row[x]) {
          // A 1x1 closed rectangle: right, down, left, close (back up).
          path += `M${x + QUIET_ZONE},${y + QUIET_ZONE}h1v1h-1z`;
        }
      }
    }

    return { path, dimension: count + QUIET_ZONE * 2 };
  } catch {
    return null;
  }
}

/**
 * Renders `value` as a real QR code (SVG, no <img>, no remote service).
 * If encoding fails it renders nothing — callers keep the copyable URI as a
 * usable fallback.
 */
export default function QrSvg({ value, size = 192, title, className }: QrSvgProps) {
  const matrix = useMemo(() => buildMatrix(value), [value]);
  if (!matrix) return null;

  const label = title ?? 'QR code';
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={`0 0 ${matrix.dimension} ${matrix.dimension}`}
      width={size}
      height={size}
      className={className}
      shapeRendering="crispEdges"
      role="img"
      aria-label={label}
    >
      <title>{label}</title>
      <rect width={matrix.dimension} height={matrix.dimension} fill="#ffffff" />
      <path d={matrix.path} fill="#000000" />
    </svg>
  );
}
