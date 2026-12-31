import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'tokens-check.mjs');
const GLOBALS = join(ROOT, 'apps', 'web', 'app', 'globals.css');

function run(cssPath) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [SCRIPT, cssPath], { cwd: ROOT, encoding: 'utf8' }) };
  } catch (err) {
    return { code: err.status ?? 1, out: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

test('tokens-check flags a drifted theme token', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tok-'));
  const css = readFileSync(GLOBALS, 'utf8').replace('--bg: #0a0a0a;', '--bg: #0b0b0e;');
  const file = join(dir, 'globals.css');
  writeFileSync(file, css);
  const res = run(file);
  rmSync(dir, { recursive: true, force: true });
  assert.equal(res.code, 1);
  assert.match(res.out, /:root --bg: globals\.css=#0b0b0e but kanzhe\.ts=#0a0a0a/);
});

test('tokens-check flags a missing palette block and a missing light override', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tok-'));
  const original = readFileSync(GLOBALS, 'utf8');
  const lines = original.split('\n').filter(
    (l) => !l.startsWith("html[data-palette='sand']") && !l.startsWith("html[data-theme='light'][data-palette='sand']"),
  );
  const file = join(dir, 'globals.css');
  writeFileSync(file, lines.join('\n'));
  const res = run(file);
  rmSync(dir, { recursive: true, force: true });
  assert.equal(res.code, 1);
  assert.match(res.out, /html\[data-palette='sand'\] block not found/);
  assert.match(res.out, /html\[data-theme='light'\]\[data-palette='sand'\] block not found/);
});

test('tokens-check flags a palette block whose accent does not match the canonical value', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tok-'));
  const css = readFileSync(GLOBALS, 'utf8').replace(
    "html[data-palette='crimson'] { --accent: #d33646;",
    "html[data-palette='crimson'] { --accent: #d93c4c;",
  );
  const file = join(dir, 'globals.css');
  writeFileSync(file, css);
  const res = run(file);
  rmSync(dir, { recursive: true, force: true });
  assert.equal(res.code, 1);
  assert.match(res.out, /html\[data-palette='crimson'\] --accent: globals\.css=#d93c4c but kanzhe\.ts=#d33646/);
});
