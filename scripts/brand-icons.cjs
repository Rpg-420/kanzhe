// Rasterise the Kanzhe brand mark at every size the app and web need.
// The geometry lives here (one source of truth) so the SVGs and PNGs can never drift.
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const OUT = process.argv[2] || path.join(__dirname, 'brand');
fs.mkdirSync(OUT, { recursive: true });

const BG = '#0b0d10';
const FG = '#1db9a3';

/**
 * The mark: a record ring whose centre is a three-bar waveform.
 *
 * The ring says "music/record" at a glance and the bars say "playing now"; both are
 * a single thickness, so nothing turns to mush at 32px. The previous mark was the
 * brand's name (a cup), which read as a bar or a trophy on a phone's home screen.
 */
const mark = ({ small = false } = {}) => {
  // Four bars, mirrored around the centre: [low, high, high, low]. Equal outer pairs
  // and equal gaps are what make the mark read as deliberate at small sizes instead
  // of "three random bars": every distance is the same on both sides.
  // 24–32px gets three bars, not four: below ~32px four bars plus their gaps start
  // to fuse, and a simpler equalizer is what the eye can still separate.
  const barW = small ? 92 : 74;
  const gap = small ? 18 : 14;
  const heights = small ? [184, 300, 184] : [176, 300, 300, 176];
  const inner = small ? 252 : 264;
  const total = heights.length * barW + (heights.length - 1) * gap;
  const left = 512 - total / 2;
  const bars = heights
    .map((h, i) => {
      const x = left + i * (barW + gap);
      return `<rect x="${x}" y="${512 - h / 2}" width="${barW}" height="${h}" rx="${barW / 2}" fill="${FG}"/>`;
    })
    .join('');
  return `<circle cx="512" cy="512" r="344" fill="${FG}"/><circle cx="512" cy="512" r="${inner}" fill="${BG}"/>${bars}`;
};

const svg = (inner, { bg = true, pad = 0 } = {}) => {
  const base = bg ? `<rect width="1024" height="1024" fill="${BG}"/>` : '';
  const wrap = pad
    ? `<g transform="translate(${1024 * pad},${1024 * pad}) scale(${1 - 2 * pad})">${inner}</g>`
    : inner;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${base}${wrap}</svg>`;
};

const files = [
  ['icon.svg', svg(mark()), null, true],
  ['icon-1024.png', svg(mark()), 1024],
  ['icon-512.png', svg(mark()), 512],
  ['icon-192.png', svg(mark()), 192],
  ['apple-touch-icon.png', svg(mark()), 180],
  ['icon-small-48.png', svg(mark({ small: true })), 48],
  ['icon-small-32.png', svg(mark({ small: true })), 32],
  ['icon-small-24.png', svg(mark({ small: true })), 24],
  // Android adaptive icon: the mark must sit inside the 66% safe circle.
  ['adaptive-foreground.png', svg(mark(), { bg: false, pad: 0.18 }), 1024, false],
];

(async () => {
  for (const [name, markup, size, opaque] of files) {
    const out = path.join(OUT, name);
    if (name.endsWith('.svg')) {
      fs.writeFileSync(out, `${markup.trim()}\n`);
      console.log('svg ', name);
      continue;
    }
    let img = sharp(Buffer.from(markup), { density: 384 }).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } });
    if (opaque) img = img.flatten({ background: BG });
    await img.png({ compressionLevel: 9 }).toFile(out);
    console.log('png ', name, fs.statSync(out).size, 'bytes');
  }

  // Splash: the mark on the app's own background, sized for the Expo splash slot.
  const splash = `<svg xmlns="http://www.w3.org/2000/svg" width="1242" height="2436" viewBox="0 0 1242 2436">
    <rect width="1242" height="2436" fill="${BG}"/>
    <g transform="translate(371,968) scale(0.488)">${mark()}</g>
  </svg>`;
  await sharp(Buffer.from(splash), { density: 200 })
    .png({ compressionLevel: 9 })
    .toFile(path.join(OUT, 'splash.png'));
  console.log('png  splash.png', fs.statSync(path.join(OUT, 'splash.png')).size, 'bytes');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
