// Kanzhe mark candidates — rendered side by side so one can be judged, not guessed.
const path = require('node:path');
const sharp = require('sharp');

const BG = '#0b0d10';
const FG = '#1db9a3';

// A — a K whose arms are audio bars (one long, one short, like a level meter)
const kBar = `
  <rect x="286" y="300" width="104" height="424" rx="52" fill="${FG}"/>
  <rect x="470" y="352" width="96" height="200" rx="48" fill="${FG}" transform="rotate(-38 518 452)"/>
  <rect x="470" y="472" width="96" height="160" rx="48" fill="${FG}" transform="rotate(38 518 552)"/>`;

// B — a record ring with the K cut out of it (music at 32px, letter at large sizes)
const kRing = `
  <circle cx="512" cy="512" r="344" fill="${FG}"/>
  <circle cx="512" cy="512" r="286" fill="${BG}"/>
  <circle cx="512" cy="512" r="250" fill="${FG}"/>
  <circle cx="512" cy="512" r="186" fill="${BG}"/>
  <path d="M404 372 h72 v150 l120 -150 h92 l-132 162 140 190 h-96 l-124 -172 v172 h-72 Z" fill="${BG}"/>`;

// C — a Persian "ک" bowl over a play triangle (name + playback)
const kPersian = `
  <rect x="300" y="300" width="104" height="424" rx="52" fill="${FG}"/>
  <path d="M470 380 h130 a56 56 0 0 1 0 112 h-130" fill="none" stroke="${FG}" stroke-width="96" stroke-linecap="round"/>
  <path d="M470 556 l150 86 -150 86 Z" fill="${FG}"/>`;

const cell = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${BG}"/>${inner}</svg>`;

(async () => {
  const marks = [['A', kBar], ['B', kRing], ['C', kPersian]];
  const tiles = [];
  const fs = require('node:fs');
  const tmp = require('node:os').tmpdir();
  for (const [name, svg] of marks) {
    for (const size of [280, 34]) {
      const f = path.join(tmp, `k-${name}-${size}.png`);
      await sharp(Buffer.from(cell(svg)), { density: 384 })
        .resize(size, size, { fit: 'contain', background: { r: 11, g: 13, b: 16, alpha: 1 } })
        .flatten({ background: BG }).png().toFile(f);
      tiles.push(fs.readFileSync(f));
    }
  }
  const W = 3 * 280 + 4 * 30;
  const H = 280 + 40 + 120;
  const comps = [];
  marks.forEach((_, i) => {
    comps.push({ input: tiles[i * 2], left: 30 + i * (280 + 30), top: 20 });
    comps.push({ input: tiles[i * 2 + 1], left: 30 + i * (280 + 30) + 120, top: 320 });
  });
  await sharp({ create: { width: W, height: H, channels: 4, background: '#151a20' } })
    .composite(comps).png().toFile(process.argv[2]);
  console.log('ok');
})();
