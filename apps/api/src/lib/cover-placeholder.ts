import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';

/**
 * Deterministic artwork tile for a catalogue row whose mirrored file was lost.
 * It is a valid opaque PNG (not a redirect to an external service), so native
 * cover loaders and the web image pipeline keep working while an operator can
 * still re-mirror the real artwork to the same immutable cover URL later.
 */
export function fallbackCoverPng(seed: string, size = 256): Buffer {
  const side = Math.max(16, Math.min(512, Math.floor(size)));
  const digest = createHash('sha256').update(seed).digest();
  const hue = digest[0] / 255;
  const second = digest[1] / 255;
  const top = [28 + Math.round(hue * 100), 34 + Math.round(second * 90), 47 + Math.round((1 - hue) * 100)];
  const bottom = [12 + Math.round(second * 55), 16 + Math.round(hue * 55), 29 + Math.round(hue * 70)];
  const row = Buffer.allocUnsafe(1 + side * 3);
  const rows: Buffer[] = [];
  for (let y = 0; y < side; y += 1) {
    row[0] = 0; // PNG filter: None
    const t = y / Math.max(1, side - 1);
    for (let x = 0; x < side; x += 1) {
      const glow = Math.max(0, 1 - Math.hypot(x / side - 0.5, y / side - 0.46) * 2.1) * 32;
      const at = 1 + x * 3;
      row[at] = Math.min(255, Math.round(top[0] * (1 - t) + bottom[0] * t + glow));
      row[at + 1] = Math.min(255, Math.round(top[1] * (1 - t) + bottom[1] * t + glow));
      row[at + 2] = Math.min(255, Math.round(top[2] * (1 - t) + bottom[2] * t + glow));
    }
    rows.push(Buffer.from(row));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(side, 0);
  ihdr.writeUInt32BE(side, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const chunk = (type: string, data: Buffer) => {
    const name = Buffer.from(type, 'ascii');
    const body = Buffer.concat([name, data]);
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
