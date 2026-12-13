// Kanzhe brand assets.
//
// Two tiers, on purpose: the app icon is a squircle with the Persian «ک» cut out
// (thick strokes, safe area for Android/iOS masks), while the 16–32px favicon uses
// the solid silhouette — a cut-out letter closes up below ~32px.
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const OUT = process.argv[2] || path.join(__dirname, 'kanzhe');
fs.mkdirSync(OUT, { recursive: true });
const BG = '#0b0d10';
const FG = '#1db9a3';

/**
 * The letter, drawn the way «ک» actually is: a baseline kashida with a hook at its
 * left end and the rising stroke at its right end. (An abstract stem-plus-bowl read
 * as a Latin "q" — the letter has to keep its own skeleton to be worth drawing.)
 */
const letter = (color, w = 132) => `
  <rect x="322" y="648" width="420" height="${w}" rx="${w / 2}" fill="${color}"/>
  <rect x="610" y="392" width="${w}" height="388" rx="${w / 2}" fill="${color}"/>
  <rect x="322" y="540" width="${w}" height="240" rx="${w / 2}" fill="${color}"/>`;

const squircleIcon = `
  <rect x="112" y="112" width="800" height="800" rx="210" fill="${FG}"/>
  <g>${letter(BG)}</g>`;

const solidLetter = letter(FG);

const svgDoc = (inner, { bg = true, pad = 0 } = {}) => {
  const base = bg ? `<rect width="1024" height="1024" fill="${BG}"/>` : '';
  const body = pad
    ? `<g transform="translate(${1024 * pad},${1024 * pad}) scale(${1 - 2 * pad})">${inner}</g>`
    : inner;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${base}${body}</svg>`;
};

const files = [
  ['icon.svg', svgDoc(squircleIcon), null, true],
  ['icon-1024.png', svgDoc(squircleIcon), 1024],
  ['icon-512.png', svgDoc(squircleIcon), 512],
  ['icon-192.png', svgDoc(squircleIcon), 192],
  ['apple-touch-icon.png', svgDoc(squircleIcon), 180],
  // Android adaptive: only the glyph, inside the 66% safe circle.
  ['adaptive-foreground.png', svgDoc(solidLetter, { bg: false, pad: 0.2 }), 1024, false],
  ['icon-small-48.png', svgDoc(solidLetter), 48],
  ['icon-small-32.png', svgDoc(solidLetter), 32],
  ['icon-small-24.png', svgDoc(solidLetter), 24],
];

(async () => {
  for (const [name, markup, size, opaque] of files) {
    const out = path.join(OUT, name);
    if (name.endsWith('.svg')) {
      fs.writeFileSync(out, `${markup}\n`);
      continue;
    }
    let img = sharp(Buffer.from(markup), { density: 384 })
      .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } });
    if (opaque) img = img.flatten({ background: BG });
    await img.png({ compressionLevel: 9 }).toFile(out);
    console.log('png ', name, fs.statSync(out).size, 'bytes');
  }

  const splash = `<svg xmlns="http://www.w3.org/2000/svg" width="1242" height="2436" viewBox="0 0 1242 2436">
    <rect width="1242" height="2436" fill="${BG}"/>
    <g transform="translate(371,968) scale(0.488)"><rect x="112" y="112" width="800" height="800" rx="210" fill="${FG}"/>${letter(BG)}</g>
  </svg>`;
  await sharp(Buffer.from(splash), { density: 200 }).png({ compressionLevel: 9 }).toFile(path.join(OUT, 'splash.png'));
  console.log('png  splash.png', fs.statSync(path.join(OUT, 'splash.png')).size, 'bytes');
})();
