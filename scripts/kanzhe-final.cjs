// Kanzhe app icon: a thick "ک" cut out of the squircle so it survives 32px.
const fs = require('node:fs'); const path = require('node:path'); const sharp = require('sharp');
const BG = '#0b0d10'; const FG = '#1db9a3';
const cut = `
  <rect x="586" y="300" width="170" height="424" rx="85"/>
  <path d="M586 470 H388 a80 80 0 0 1 0 -160 H586" fill="none" stroke-width="170" stroke-linejoin="round"/>`;
const icon = `<rect x="96" y="96" width="832" height="832" rx="212" fill="${FG}"/><g fill="${BG}" stroke="${BG}">${cut}</g>`;
const small = `<g fill="${FG}" stroke="${FG}">${cut.replace(/x="586"/g,'x="586"')}</g>`;
const cell = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${BG}"/>${inner}</svg>`;
(async () => {
  const tiles = []; const tmp = require('node:os').tmpdir();
  for (const [n, svg] of [['icon', icon], ['small', small]]) for (const size of [320, 48, 32, 24]) {
    const f = path.join(tmp, `e-${n}-${size}.png`);
    await sharp(Buffer.from(cell(svg)), { density: 384 })
      .resize(size, size, { fit: 'contain', background: { r: 11, g: 13, b: 16, alpha: 1 } })
      .flatten({ background: BG }).png().toFile(f);
    tiles.push(fs.readFileSync(f));
  }
  const comps = [];
  [0,1].forEach((i) => {
    const x = 30 + i * 350;
    comps.push({ input: tiles[i*4], left: x, top: 20 });
    let cx = x + 40;
    for (let k = 1; k < 4; k += 1) { comps.push({ input: tiles[i*4+k], left: cx, top: 360 }); cx += [48,32,24][k-1] + 16; }
  });
  await sharp({ create: { width: 730, height: 470, channels: 4, background: '#151a20' } }).composite(comps).png().toFile(process.argv[2]);
  console.log('ok');
})();
