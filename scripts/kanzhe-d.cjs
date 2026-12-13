// Kanzhe: the Persian "ک" as the mark, with a playback notch.
const path = require('node:path'); const fs = require('node:fs'); const sharp = require('sharp');
const BG = '#0b0d10'; const FG = '#1db9a3';

// D1 — bare ک: stem on the right, kashida bowl to the left with its hook
const d1 = `
  <rect x="596" y="286" width="132" height="452" rx="66" fill="${FG}"/>
  <path d="M596 452 H360 a64 64 0 0 1 0 -128 H596" fill="none" stroke="${FG}" stroke-width="128" stroke-linejoin="round"/>`;

// D2 — the same ک, cut out of a filled squircle, with a play notch at the bowl's end
const d2 = `
  <rect x="112" y="112" width="800" height="800" rx="220" fill="${FG}"/>
  <g fill="${BG}">
    <rect x="596" y="286" width="132" height="452" rx="66"/>
    <path d="M596 452 H360 a64 64 0 0 1 0 -128 H596" fill="none" stroke="${BG}" stroke-width="128" stroke-linejoin="round"/>
  </g>`;

const cell = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${BG}"/>${inner}</svg>`;
(async () => {
  const marks = [['D1', d1], ['D2', d2]];
  const tiles = []; const tmp = require('node:os').tmpdir();
  for (const [n, svg] of marks) for (const size of [300, 48, 32, 24]) {
    const f = path.join(tmp, `dd-${n}-${size}.png`);
    await sharp(Buffer.from(cell(svg)), { density: 384 })
      .resize(size, size, { fit: 'contain', background: { r: 11, g: 13, b: 16, alpha: 1 } })
      .flatten({ background: BG }).png().toFile(f);
    tiles.push(fs.readFileSync(f));
  }
  const W = 2 * 300 + 3 * 30 + 140, H = 300 + 60 + 100;
  const comps = [];
  marks.forEach((_, i) => {
    const x = 30 + i * (300 + 30);
    comps.push({ input: tiles[i * 4], left: x, top: 20 });
    let cx = x + 40;
    for (let k = 1; k < 4; k += 1) { comps.push({ input: tiles[i * 4 + k], left: cx, top: 340 }); cx += [48,32,24][k-1] + 16; }
  });
  await sharp({ create: { width: W, height: H, channels: 4, background: '#151a20' } }).composite(comps).png().toFile(process.argv[2]);
  console.log('ok');
})();
