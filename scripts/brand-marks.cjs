// Build a comparison sheet of music-first mark candidates.
const path = require('node:path');
const sharp = require('sharp');

const BG = '#0b0d10';
const FG = '#1db9a3';

// A — vinyl record with a play-triangle label
const record = `
  <circle cx="512" cy="512" r="330" fill="${FG}"/>
  <circle cx="512" cy="512" r="300" fill="${BG}"/>
  <circle cx="512" cy="512" r="268" fill="${FG}"/>
  <circle cx="512" cy="512" r="196" fill="${BG}"/>
  <circle cx="512" cy="512" r="168" fill="${FG}"/>
  <path d="M462 440 L600 512 L462 584 Z" fill="${BG}"/>`;

// B — cassette tape
const cassette = `
  <rect x="196" y="352" width="632" height="336" rx="54" fill="${FG}"/>
  <rect x="268" y="424" width="488" height="150" rx="26" fill="${BG}"/>
  <circle cx="382" cy="499" r="52" fill="${FG}"/>
  <circle cx="642" cy="499" r="52" fill="${FG}"/>
  <rect x="330" y="612" width="364" height="46" rx="23" fill="${BG}"/>`;

// C — a record whose label is a waveform: the ring says "music", the bars say
// "playing now", and both survive at 32px because everything is one thickness.
const bars = `
  <circle cx="512" cy="512" r="344" fill="${FG}"/>
  <circle cx="512" cy="512" r="264" fill="${BG}"/>
  <rect x="382" y="392" width="80" height="240" rx="40" fill="${FG}"/>
  <rect x="472" y="342" width="80" height="340" rx="40" fill="${FG}"/>
  <rect x="562" y="422" width="80" height="180" rx="40" fill="${FG}"/>`;

const cell = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="${BG}"/>${inner}</svg>`;

const marks = [
  ['A', record],
  ['B', cassette],
  ['C', bars],
];

(async () => {
  const fs = require('node:fs');
  const tmpDir = require('node:os').tmpdir();
  const tiles = [];
  for (const [name, svg] of marks) {
    for (const size of [300, 40]) {
      const file = path.join(tmpDir, `mark-${name}-${size}.png`);
      await sharp(Buffer.from(cell(svg)), { density: 384 })
        .resize(size, size, { fit: 'contain', background: { r: 11, g: 13, b: 16, alpha: 1 } })
        .flatten({ background: BG })
        .png()
        .toFile(file);
      tiles.push(fs.readFileSync(file));
    }
  }
  const W = 3 * 300 + 4 * 40;
  const H = 300 + 40 + 60;
  const sheet = sharp({ create: { width: W, height: H, channels: 4, background: '#151a20' } });
  const comps = [];
  marks.forEach((_, i) => {
    comps.push({ input: tiles[i * 2], left: 40 + i * (300 + 40), top: 20 });
    comps.push({ input: tiles[i * 2 + 1], left: 40 + i * (300 + 40) + 130, top: 340 });
  });
  await sheet.composite(comps).png().toFile(process.argv[2] || path.join(process.cwd(), 'marks.png'));

  // Larger preview of the waveform-label record at two sizes, for a close look.
  for (const size of [420, 64, 32]) {
    await sharp(Buffer.from(cell(bars)), { density: 384 })
      .resize(size, size, { fit: 'contain', background: { r: 11, g: 13, b: 16, alpha: 1 } })
      .flatten({ background: BG })
      .png()
      .toFile(path.join(path.dirname(process.argv[2]), `wave-${size}.png`));
  }
  console.log('ok');
})();
