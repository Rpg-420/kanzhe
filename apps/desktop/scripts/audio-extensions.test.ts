import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, '..');
const REPO = path.resolve(HERE, '../../..');

const main = fs.readFileSync(path.join(DESKTOP, 'src-tauri/src/main.rs'), 'utf8');
// The shell cannot import the API's TypeScript constant, so read the actual
// regex from apps/api/src/admin.ts and compare: the old test compared two
// hand-copied lists inside this repo folder and could never catch drift.
const adminSource = fs.readFileSync(path.join(REPO, 'apps/api/src/admin.ts'), 'utf8');
const apiExt = /const AUDIO_EXT = \/\\\.\(([a-z0-9|]+)\)\$\/i;/.exec(adminSource);

test('AUDIO_EXTENSIONS matches the API AUDIO_EXT regex in apps/api/src/admin.ts', () => {
  assert.ok(apiExt, 'apps/api/src/admin.ts has no AUDIO_EXT regex to compare');
  if (!apiExt) return;
  const expected = apiExt[1]!.split('|');
  const match = main.match(/const AUDIO_EXTENSIONS: \[&str; \d+\] = \[([^\]]*)\];/);
  assert.ok(match, 'main.rs has no AUDIO_EXTENSIONS array to check');
  const actual = [...match[1].matchAll(/"([^"]+)"/g)].map((entry) => entry[1]);
  assert.deepEqual(actual, expected);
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
