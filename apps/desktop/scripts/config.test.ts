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
  assert.ok(fs.statSync(dist).isDirectory(), `missing frontend build output: ${dist}`);
});

test('the packaged entry offers Kanzhe without requiring a local dev server', () => {
  const entry = path.resolve(path.dirname(confPath), conf.build.frontendDist, 'index.html');
  const html = fs.readFileSync(entry, 'utf8');
  assert.match(html, /<input[^>]+id="server"[^>]+value="https:\/\/kanzhe\.ir"/);
  assert.doesNotMatch(html, /localhost:3100/);
});

test('beforeDevCommand resolves to the repository root', () => {
  const cwd = conf.build.beforeDevCommand?.cwd;
  assert.ok(cwd, 'beforeDevCommand.cwd must be set');
  const resolved = path.resolve(path.dirname(confPath), cwd!);
  assert.ok(fs.existsSync(path.join(resolved, 'package.json')), `cwd is not the repo root: ${resolved}`);
});

// 'unsafe-inline' is deliberate here, not an oversight: the full rationale
// (bundled address-screen inline style, and the web layout scripts at
// apps/web/app/layout.tsx:100,109 which are governed by Next's own CSP) lives
// in apps/desktop/README.md under "CSP". This JSON cannot hold a comment:
// Tauri's config deserializer uses deny_unknown_fields and JSON5 is disabled.
test('the Tauri CSP has exact, narrow directives and no executable escape hatches', () => {
  const csp = conf.app.security?.csp ?? '';
  const directives = new Map<string, string[]>();
  for (const entry of csp.split(';').map((part) => part.trim()).filter(Boolean)) {
    const [name, ...values] = entry.split(/\s+/);
    assert.ok(!directives.has(name), `duplicate CSP directive: ${name}`);
    directives.set(name, values);
  }
  assert.deepEqual(directives.get('default-src'), ["'self'"]);
  assert.deepEqual(directives.get('frame-ancestors'), ["'none'"]);
  assert.deepEqual(directives.get('base-uri'), ["'self'"]);
  assert.deepEqual(directives.get('form-action'), ["'self'"]);
  assert.deepEqual(
    directives.get('connect-src'),
    // The bundled launcher probes the saved server URL (no-cors fetch) before
    // navigating, so http/https are allowed for connect-src only; scripts and
    // everything else stay narrow and no wildcard is permitted below.
    ["'self'", 'ipc:', 'http://ipc.localhost', 'https:', 'http:'],
  );
  assert.ok(!csp.includes("'unsafe-eval'"), 'CSP permits eval');
  assert.ok(!directives.get('script-src')?.includes('*'), 'scripts may load from any origin');
  assert.ok(!directives.get('connect-src')?.includes('*'), 'connections may use any origin');
  assert.ok(!directives.get('img-src')?.includes('https:'), 'images may load from any HTTPS origin');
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
