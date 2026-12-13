// Rewrite the Android launcher mipmaps from the Kanzhe brand mark.
//
// Expo only applies `app.json` icon on prebuild; this project's android/ folder is
// checked in, so the mipmaps (and strings.xml label) have to be replaced here or the
// launcher keeps showing the previous brand.
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const SRC = process.argv[2];
const RES = process.argv[3];
if (!SRC || !RES) {
  console.error('usage: node kanzhe-android-icons.cjs <brandDir> <resDir>');
  process.exit(1);
}

const ICON = path.join(SRC, 'icon-1024.png');
const FG = path.join(SRC, 'adaptive-foreground.png');

const DENSITIES = {
  mdpi: 48,
  hdpi: 72,
  xhdpi: 96,
  xxhdpi: 144,
  xxxhdpi: 192,
};
// A 108dp adaptive foreground is 2.25x the 48dp launcher badge.
const FG_DENSITIES = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 };

(async () => {
  for (const [d, size] of Object.entries(DENSITIES)) {
    const dir = path.join(RES, `mipmap-${d}`);
    await sharp(ICON).resize(size, size).webp({ quality: 92 }).toFile(path.join(dir, 'ic_launcher.webp'));
    await sharp(ICON).resize(size, size).webp({ quality: 92 }).toFile(path.join(dir, 'ic_launcher_round.webp'));
    console.log(`mipmap-${d}: ${size}px launcher`);
  }
  for (const [d, size] of Object.entries(FG_DENSITIES)) {
    const dir = path.join(RES, `mipmap-${d}`);
    await sharp(FG).resize(size, size).webp({ quality: 92 }).toFile(path.join(dir, 'ic_launcher_foreground.webp'));
    console.log(`mipmap-${d}: ${size}px foreground`);
  }

  // The label lives in strings.xml, not in app.json.
  const stringsPath = path.join(RES, 'values', 'strings.xml');
  const xml = fs.readFileSync(stringsPath, 'utf8').replace(
    /<string name="app_name">[^<]*<\/string>/,
    '<string name="app_name">کانژه</string>',
  );
  fs.writeFileSync(stringsPath, xml);
  console.log('strings.xml label -> کانژه');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
