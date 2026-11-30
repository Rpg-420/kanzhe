import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

/**
 * Admin authorization is hand-written per route: `requirePermission(req, module,
 * action)` (or a file-local wrapper such as `requireAdmin`/`allowedRead`). With
 * 111 admin routes across 20 files, a forgotten guard is a silent privilege
 * escalation — exactly the shape of the POST /discover/import-user-playlist hole.
 *
 * This scans the source rather than the route table because a guard is a call
 * inside the handler, not a route option. It is a cheap invariant: it costs no
 * database, no network and no startup.
 */
const SRC_DIR = path.join(process.cwd(), 'src');

const DECLARATION = /app\.(get|post|put|patch|delete)\(\s*['"](\/api\/v1\/admin[^'"]*)['"]/g;

/** Every helper that resolves to "this caller may touch admin data". */
const GUARDS = [
  'requirePermission(',
  'requireAdmin(',
  'hasAnyAdmin(',
  'requireSuperadmin(',
  'allowedRead(',
  'allowedWrite(',
];

/** A route may answer without a guard only for a documented reason. */
const ALLOWED_WITHOUT_GUARD = new Map<string, string>([
  // 'GET /api/v1/admin/example', 'public by design: serves the login banner',
]);

interface Declaration {
  file: string;
  method: string;
  route: string;
  body: string;
}

function adminRoutes(): Declaration[] {
  assert.ok(existsSync(SRC_DIR), `expected the API source at ${SRC_DIR}`);
  const found: Declaration[] = [];
  for (const file of readdirSync(SRC_DIR)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    const source = readFileSync(path.join(SRC_DIR, file), 'utf8');
    const matches = [...source.matchAll(DECLARATION)];
    for (let i = 0; i < matches.length; i += 1) {
      const start = matches[i].index ?? 0;
      // A handler runs until the next declaration in the same file, which is the
      // only reliable boundary without a parser.
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? source.length) : source.length;
      found.push({
        file,
        method: matches[i][1].toUpperCase(),
        route: matches[i][2],
        body: source.slice(start, end),
      });
    }
  }
  return found;
}

test('the scanner still sees the admin surface', () => {
  const routes = adminRoutes();
  // Guards against regex drift: if the routes are ever registered another way
  // (app.route({...})), this test must fail loudly instead of passing over an
  // empty list.
  assert.ok(routes.length >= 100, `expected ~111 admin routes, scanned ${routes.length}`);
});

test('every /api/v1/admin route checks a permission in its own handler', () => {
  const unguarded = adminRoutes()
    .filter((route) => !GUARDS.some((guard) => route.body.includes(guard)))
    .filter((route) => !ALLOWED_WITHOUT_GUARD.has(`${route.method} ${route.route}`))
    .map((route) => `${route.file}: ${route.method} ${route.route}`);
  assert.deepEqual(unguarded, [], `admin routes without a permission call:\n${unguarded.join('\n')}`);
});

test('no admin mutation is guarded by a read-only helper alone', () => {
  // A write route that only calls allowedRead()/hasAnyAdmin() is a mutation
  // behind a read check. requirePermission(..., 'write'), requireAdmin() and
  // allowedWrite() all imply a write path.
  const WRITE_GUARDS = ['requirePermission(', 'requireAdmin(', 'allowedWrite('];
  const suspicious = adminRoutes()
    .filter((route) => route.method !== 'GET')
    .filter((route) => !WRITE_GUARDS.some((guard) => route.body.includes(guard)))
    .filter((route) => !ALLOWED_WITHOUT_GUARD.has(`${route.method} ${route.route}`))
    .map((route) => `${route.file}: ${route.method} ${route.route}`);
  assert.deepEqual(suspicious, [], `mutations behind a read-only guard:\n${suspicious.join('\n')}`);
});
