import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Static contract guards. These need no database: they read the source tree so
 * a forgotten permission check or a renamed client path fails in CI before a
 * route ever ships.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return entry.name.endsWith('.ts') || entry.name.endsWith('.tsx') ? [full] : [];
  });
}

const API_SRC = path.join(ROOT, 'apps/api/src');
const apiFiles = walk(API_SRC).filter((f) => !f.endsWith('.test.ts'));
const clientFiles = [
  ...walk(path.join(ROOT, 'apps/web/app')),
  ...walk(path.join(ROOT, 'packages/core/src')),
];

const ROUTE_RE = /app\.(?:get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g;

test('every /api/v1/admin route has a permission gate', () => {
  const missing: string[] = [];
  let checked = 0;
  for (const file of apiFiles) {
    const source = fs.readFileSync(file, 'utf8');
    const starts = [...source.matchAll(/\bapp\.(?:get|post|put|patch|delete)\(/g)].map((m) => m.index!);
    for (const match of source.matchAll(ROUTE_RE)) {
      if (!match[1].startsWith('/api/v1/admin/')) continue;
      checked += 1;
      const next = Math.min(...starts.filter((s) => s > match.index), source.length);
      const handler = source.slice(match.index, next);
      // `hasAnyAdmin` is the deliberate gate on the ACL-description route itself.
      // `permit` (sourcer), `allowedRead` (webhooks) and `allowedWrite` (admin
      // workbench tasks) are local aliases that delegate to requirePermission;
      // all are set up in their register fn.
      if (!/requirePermission\(|requireAdmin\(|hasAnyAdmin\(|permit\(|allowedRead\(|allowedWrite\(/.test(handler)) {
        missing.push(`${path.relative(ROOT, file)}: ${match[1]}`);
      }
    }
  }
  assert.ok(checked > 50, `expected the full admin surface, found only ${checked} routes`);
  assert.deepEqual(missing, [], `admin routes without a permission gate: ${missing.join(', ')}`);
});

test('client API paths resolve to a registered server route', () => {
  const routes = new Set<string>();
  for (const file of apiFiles) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(ROUTE_RE)) routes.add(match[1]);
  }
  const CALL_RE = /\b(?:api|adminRequest)\.(?:get|post|put|patch|del)\s*(?:<[^>]*>)?\(\s*['"]([^'"`$]+)['"]/g;
  const missing: string[] = [];
  let checked = 0;
  for (const file of clientFiles) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(CALL_RE)) {
      const url = match[1].split('?')[0];
      const expected = `/api/v1${url}`;
      checked += 1;
      if (!routes.has(expected) && !routes.has(expected.replace(/\/$/, ''))) {
        missing.push(`${path.relative(ROOT, file)}: ${match[1]}`);
      }
    }
  }
  assert.ok(checked > 20, `expected real client usage, found only ${checked} calls`);
  assert.deepEqual(missing, [], `client paths with no server route: ${missing.join(', ')}`);
});
