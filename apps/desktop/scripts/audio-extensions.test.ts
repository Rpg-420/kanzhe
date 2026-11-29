import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, '..');

const main = fs.readFileSync(path.join(DESKTOP, 'src-tauri/src/main.rs'), 'utf8');

// Documented desktop copy of AUDIO_EXT in apps/api/src/admin.ts:
//   const AUDIO_EXT = /\.(mp3|m4a|aac|ogg|oga|opus|wav|flac|weba)$/i;
// The shell cannot import the API's TypeScript constant, so both lists are
// maintained by hand. Adding/removing a container means editing BOTH places.
const DOCUMENTED_AUDIO_EXTENSIONS = [
  'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'wav', 'flac', 'weba',
];

test('AUDIO_EXTENSIONS matches the documented mirror of the API AUDIO_EXT regex', () => {
  const match = main.match(/const AUDIO_EXTENSIONS: \[&str; \d+\] = \[([^\]]*)\];/);
  assert.ok(match, 'main.rs has no AUDIO_EXTENSIONS array to check');
  const actual = [...match[1].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]);
  assert.deepEqual(actual, DOCUMENTED_AUDIO_EXTENSIONS);
  assert.equal(
    main.match(/const AUDIO_EXTENSIONS/g)?.length,
    1,
    'there must be exactly one source-of-truth list in main.rs',
  );
});

test('the AUDIO_EXTENSIONS comment keeps the update-both note pointing at the API', () => {
  assert.ok(
    main.includes('apps/api/src/admin.ts') && main.includes('AUDIO_EXT'),
    'keep the "update both" note next to AUDIO_EXTENSIONS',
  );
});
