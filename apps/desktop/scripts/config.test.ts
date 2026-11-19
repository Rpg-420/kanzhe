import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

const confPath = path.join(ROOT, 'src-tauri/tauri.conf.json');
const conf = JSON.parse(fs.readFileSync(confPath, 'utf8')) as {
  build: { frontendDist: string; beforeDevCommand?: { cwd?: string } };
  app: { security?: { csp?: string } };
};

test('frontendDist points at a real directory', () => {
  const dist = path.resolve(path.dirname(confPath), conf.build.frontendDist);
  assert.ok(fs.existsSync(dist), `missing frontend build output: ${dist}`);
});

test('beforeDevCommand resolves to the repository root', () => {
  const cwd = conf.build.beforeDevCommand?.cwd;
  assert.ok(cwd, 'beforeDevCommand.cwd must be set');
  const resolved = path.resolve(path.dirname(confPath), cwd!);
  assert.ok(fs.existsSync(path.join(resolved, 'package.json')), `cwd is not the repo root: ${resolved}`);
});

test('the Tauri CSP blocks framing and restricts origins', () => {
  const csp = conf.app.security?.csp ?? '';
  for (const directive of ["default-src 'self'", "frame-ancestors 'none'", "base-uri 'self'", "connect-src 'self'"]) {
    assert.ok(csp.includes(directive), `CSP is missing ${directive}`);
  }
});

test('capabilities are declared explicitly', () => {
  const dir = path.join(ROOT, 'src-tauri/capabilities');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  assert.ok(files.length > 0, 'no capability files');
  for (const file of files) {
    const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as { permissions?: unknown[] };
    assert.ok(Array.isArray(parsed.permissions) && parsed.permissions.length > 0, `${file} has no permissions`);
  }
});
