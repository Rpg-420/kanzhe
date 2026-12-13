// Kanzhe mark, refined: a Persian "ک" whose bowl is a play wedge.
const path = require('node:path');
const fs = require('node:fs');
const sharp = require('sharp');
const BG = '#0b0d10'; const FG = '#1db9a3';

// C2 — stem + play wedge (K/ک + playback), one silhouette at any size
const c2 = `
  <rect x="352" y="272" width="120" height="480" rx="60" fill="${FG}"/>
  <path d="M520 512 L700 372 A26 26 0 0 1 740 396 V628 A26 26 0 0 1 700 652 Z" fill="${FG}"/>`;

// C3 — Persian ک: stem + horizontal bowl with the kashida hook, play hint as a notch
const c3 = `
  <rect x="460" y="272" width="120" height="480" rx="60" fill="${FG}"/>
  <path d="M520 470 H300 a54 54 0 0 1 0 -108 H420" fill="none" stroke="${FG}" stroke-width="104" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M640 512 L760 432 A20 20 0 0 1 790 450 V574 A20 20 0 0 1 760 592 Z" fill="${FG}"/>`;

const cell = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${BG}"/>${inner}</svg>`;

(async () => {
  const marks = [['C2', c2], ['C3', c3]];
  const tiles = [];
  const tmp = require('node:os').tmpdir();
  for (const [n, svg] of marks) {
    for (const size of [300, 48, 32, 24]) {
      const f = path.join(tmp, `kk-${n}-${size}.png`);
      await sharp(Buffer.from(cell(svg)), { density: 384 })
        .resize(size, size, { fit: 'contain', background: { r: 11, g: 13, b: 16, alpha: 1 } })
        .flatten({ background: BG }).png().toFile(f);
      tiles.push(fs.readFileSync(f));
    }
  }
  const W = 2 * 300 + 3 * 30 + 320;
  const H = 300 + 60 + 100;
  const comps = [];
  marks.forEach((_, i) => {
    const x = 30 + i * (300 + 30);
    comps.push({ input: tiles[i * 4], left: x, top: 20 });
    let cx = x + 40;
    for (let k = 1; k < 4; k += 1) {
      const t = tiles[i * 4 + k];
      comps.push({ input: t, left: cx, top: 340 });
      cx += [48, 32, 24][k - 1] + 16;
    }
  });
  await sharp({ create: { width: W, height: H, channels: 4, background: '#151a20' } })
    .composite(comps).png().toFile(process.argv[2]);
  console.log('ok');
})();
