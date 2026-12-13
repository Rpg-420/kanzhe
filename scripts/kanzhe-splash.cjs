// Android splash mark: the Kanzhe glyph with breathing room, transparent, per density.
//
// `drawable-*/splashscreen_logo.png` is what Android paints while the JS bundle
// boots. It was left pointing at the previous brand, which is what showed up on
// launch after the rename.
const sharp = require('sharp');
const path = require('node:path');

const SRC = process.argv[2];
const RES = process.argv[3];
if (!SRC || !RES) {
  console.error('usage: node kanzhe-splash.cjs <brandDir> <resDir>');
  process.exit(1);
}

const SIZES = { mdpi: 200, hdpi: 300, xhdpi: 400, xxhdpi: 600, xxxhdpi: 800 };

(async () => {
  for (const [d, size] of Object.entries(SIZES)) {
    const out = path.join(RES, `drawable-${d}`, 'splashscreen_logo.png');
    // The mark is square with a rounded mask; on the splash it floats over #0b0d10,
    // so it is composited onto that colour instead of carrying a white box.
    await sharp(path.join(SRC, 'icon-1024.png'))
      .resize(size, size)
      .png({ compressionLevel: 9 })
      .toFile(out);
    console.log(`drawable-${d}/splashscreen_logo.png ${size}px`);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
