#!/usr/bin/env node
/**
 * docs/STATUS.md generator.
 *
 * Everything below is DERIVED from the filesystem — no counts are hardcoded, so
 * the document cannot drift from the code. Run `npm run status` after changing
 * routes, env vars or i18n keys.
 *
 * Dependency-free on purpose: node:fs / node:path only. It never executes the
 * test suite, never imports the app, and never touches git.
 *
 * Output is deterministic: same tree -> byte-identical file, except the
 * "Generated" date line.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'docs', 'STATUS.md');

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.turbo',
  'dist',
  'build',
  'coverage',
  '.expo',
  'test-results',
  'playwright-report',
]);

const TEST_RE = /\.(?:test|spec)\.(?:ts|tsx|mjs)$/;
const ROUTE_RE = /\bapp\.(get|post|put|patch|delete)\(\s*(['"])([^'"]*)\2/g;

/* ── io helpers ─────────────────────────────────────────────────────────── */

function die(message) {
  process.stderr.write(`status: ${message}\n`);
  process.exit(1);
}

function readText(abs) {
  try {
    return fs.readFileSync(abs, 'utf8');
  } catch (err) {
    die(`cannot read ${rel(abs)} (${err.code ?? err.message})`);
  }
}

function readJson(abs) {
  const text = readText(abs);
  try {
    return JSON.parse(text);
  } catch (err) {
    die(`cannot parse ${rel(abs)} as JSON (${err.message})`);
  }
}

function isDir(abs) {
  try {
    return fs.statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

function isFile(abs) {
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
}

function rel(abs) {
  return path.relative(ROOT, abs).split(path.sep).join('/');
}

function listDir(abs) {
  try {
    return fs.readdirSync(abs).sort();
  } catch (err) {
    die(`cannot list ${rel(abs)} (${err.code ?? err.message})`);
  }
}

/** Walk a directory tree, returning repo-relative paths of files matching `test`. */
function walk(absDir, test, out = []) {
  for (const entry of listDir(absDir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const abs = path.join(absDir, entry);
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (stat.isDirectory()) walk(abs, test, out);
    else if (stat.isFile() && test(entry)) out.push(rel(abs));
  }
  return out;
}

/* ── markdown helpers ───────────────────────────────────────────────────── */

function cell(value) {
  return String(value).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

function table(headers, rows) {
  const widths = headers.map((h, i) =>
    Math.max(String(h).length, ...rows.map((r) => cell(r[i] ?? '').length)),
  );
  const line = (cells) =>
    `| ${cells.map((c, i) => cell(c).padEnd(widths[i])).join(' | ')} |`;
  const sep = `| ${widths.map((w) => '-'.repeat(w)).join(' | ')} |`;
  return [line(headers), sep, ...rows.map(line)].join('\n');
}

function bullets(items) {
  return items.length ? items.map((i) => `- ${cell(i)}`).join('\n') : '_none_';
}

/* ── 1. workspaces ──────────────────────────────────────────────────────── */

function expandWorkspacePattern(pattern) {
  if (!pattern.endsWith('/*')) return [pattern];
  const parent = pattern.slice(0, -2);
  const absParent = path.join(ROOT, parent);
  if (!isDir(absParent)) die(`workspace pattern "${pattern}" points at a missing directory`);
  return listDir(absParent)
    .filter((name) => isDir(path.join(absParent, name)))
    .map((name) => `${parent}/${name}`);
}

function collectWorkspaces(rootPkg) {
  const patterns = Array.isArray(rootPkg.workspaces) ? rootPkg.workspaces : [];
  if (patterns.length === 0) die('root package.json declares no workspaces');

  const dirs = [...new Set(patterns.flatMap(expandWorkspacePattern))].sort();
  return dirs.map((dir) => {
    const abs = path.join(ROOT, dir);
    const pkgPath = path.join(abs, 'package.json');
    if (!isFile(pkgPath)) die(`workspace "${dir}" has no package.json`);
    const pkg = readJson(pkgPath);
    return {
      dir,
      name: pkg.name ?? '(unnamed)',
      version: pkg.version ?? '—',
      scripts: Object.keys(pkg.scripts ?? {}).sort(),
      hasSrc: isDir(path.join(abs, 'src')),
      hasDockerfile: listDir(abs).some((f) => /^Dockerfile(\..+)?$/i.test(f)),
      testFiles: [],
    };
  });
}

/* ── 2. test inventory ──────────────────────────────────────────────────── */

function collectTests(workspaces) {
  const files = walk(ROOT, (name) => TEST_RE.test(name)).sort();
  for (const file of files) {
    const owner = workspaces.find(
      (w) => file === `${w.dir}/` || file.startsWith(`${w.dir}/`),
    );
    if (owner) owner.testFiles.push(file);
  }
  return files;
}

/* ── 3. API routes ──────────────────────────────────────────────────────── */

function collectRoutes() {
  const srcDir = path.join(ROOT, 'apps', 'api', 'src');
  if (!isDir(srcDir)) die('apps/api/src is missing — cannot inventory routes');

  const routes = [];
  for (const file of walk(srcDir, (name) => name.endsWith('.ts') && !TEST_RE.test(name))) {
    const text = readText(path.join(ROOT, file));
    for (const match of text.matchAll(ROUTE_RE)) {
      routes.push({
        file,
        method: match[1].toUpperCase(),
        route: match[3],
      });
    }
  }
  routes.sort(
    (a, b) =>
      a.file.localeCompare(b.file, 'en') ||
      a.route.localeCompare(b.route, 'en') ||
      a.method.localeCompare(b.method, 'en'),
  );
  return routes;
}

/* ── 4. migrations ──────────────────────────────────────────────────────── */

function firstCommentBlock(text) {
  const lines = text.split(/\r?\n/);
  const title = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '' && title.length === 0) continue;
    if (!trimmed.startsWith('--')) break;
    title.push(trimmed.replace(/^-+\s?/, ''));
  }
  const joined = title.join(' ').replace(/\s+/g, ' ').trim();
  return joined === '' ? '(no leading comment)' : joined;
}

function collectMigrations() {
  const dir = path.join(ROOT, 'apps', 'api', 'prisma', 'migrations');
  if (!isDir(dir)) die('apps/api/prisma/migrations is missing — cannot inventory migrations');

  return listDir(dir)
    .filter((name) => isDir(path.join(dir, name)))
    .map((name) => {
      const file = path.join(dir, name, 'migration.sql');
      if (!isFile(file)) return { name, title: '(no migration.sql)', empty: true };
      const text = readText(file);
      return {
        name,
        title: firstCommentBlock(text),
        lines: text.split(/\r?\n/).length,
        empty: false,
      };
    });
}

/* ── 5. env inventory ───────────────────────────────────────────────────── */

function collectEnv() {
  const examplePath = path.join(ROOT, 'apps', 'api', '.env.example');
  if (!isFile(examplePath)) die('apps/api/.env.example is missing — cannot inventory env vars');

  const documented = new Map(); // name -> 'active' | 'commented'
  for (const line of readText(examplePath).split(/\r?\n/)) {
    const match = /^\s*(#\s*)?([A-Z][A-Z0-9_]*)\s*=/.exec(line);
    if (!match) continue;
    const [, hash, name] = match;
    // An active assignment always wins over a commented example of the same key.
    if (hash) {
      if (documented.get(name) !== 'active') documented.set(name, 'commented');
    } else {
      documented.set(name, 'active');
    }
  }

  const code = new Map(); // name -> sorted list of files
  const srcDir = path.join(ROOT, 'apps', 'api', 'src');
  if (!isDir(srcDir)) die('apps/api/src is missing — cannot inventory env vars');
  // scripts/ is a first-class consumer too: `SOURCE_DB_URL` (seed.ts) and
  // `TELEGRAM_BOT_TOKEN` (telegram-bot.ts) are read only there. Scanning just
  // src/ used to report both as "example only (unused)" in STATUS.md.
  const scanDirs = [srcDir, path.join(ROOT, 'apps', 'api', 'scripts')];

  const patterns = [
    /\bprocess\.env\.([A-Za-z_][A-Za-z0-9_]*)/g,
    /\bprocess\.env\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g,
    /\benvNumber\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]/g,
    // Parameterised readers: `function seal(env = process.env) { env.KANZHE_SECRET_KEY }`
    // (lib/secrets.ts, lib/config-cache.ts). Without this the inventory reported
    // KANZHE_SECRET_KEY as "example only (unused)".
    /\benv\.([A-Z_][A-Z0-9_]*)/g,
  ];
  for (const dir of scanDirs) {
    if (!isDir(dir)) continue;
    for (const file of walk(dir, (name) => /\.(ts|tsx|mjs)$/.test(name) && !TEST_RE.test(name))) {
      const text = readText(path.join(ROOT, file));
      for (const re of patterns) {
        for (const match of text.matchAll(re)) {
          if (!code.has(match[1])) code.set(match[1], new Set());
          code.get(match[1]).add(file);
        }
      }
      // Dynamic readers: const NAME = 'SOME_ENV'; process.env[NAME].
      const literalConsts = new Map();
      for (const m of text.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*['"]([A-Z][A-Z0-9_]+)['"]/g)) {
        literalConsts.set(m[1], m[2]);
      }
      if (literalConsts.size > 0) {
        for (const m of text.matchAll(/\bprocess\.env\[\s*([A-Za-z_$][\w$]*)\s*\]/g)) {
          const resolved = literalConsts.get(m[1]);
          if (!resolved) continue;
          if (!code.has(resolved)) code.set(resolved, new Set());
          code.get(resolved).add(file);
        }
      }
    }
  }

  // Prisma reads DATABASE_URL itself (`url = env("DATABASE_URL")`), so a variable
  // that appears only there is consumed, not stale — count the schema as a reader.
  const prismaDir = path.join(ROOT, 'apps', 'api', 'prisma');
  if (isDir(prismaDir)) {
    for (const file of walk(prismaDir, (name) => name.endsWith('.prisma'))) {
      const text = readText(path.join(ROOT, file));
      for (const match of text.matchAll(/\benv\(\s*"([A-Z_][A-Z0-9_]*)"\s*\)/g)) {
        if (!code.has(match[1])) code.set(match[1], new Set());
        code.get(match[1]).add(file);
      }
    }
  }

  const names = [...new Set([...documented.keys(), ...code.keys()])].sort();
  return names.map((name) => {
    const example = documented.get(name);
    const files = [...(code.get(name) ?? [])].sort();
    let status;
    if (example === 'active' && files.length) status = 'documented';
    else if (example === 'commented' && files.length) status = 'documented (optional)';
    else if (example && !files.length) status = 'example only (unused)';
    else status = 'code-only';
    return { name, example: example ?? '—', status, files };
  });
}

/* ── 6. i18n parity ─────────────────────────────────────────────────────── */

function catalogKeys(source, startMarker, endMarker, label) {
  const start = source.indexOf(startMarker);
  if (start === -1) die(`packages/core/src/messages.ts: cannot find ${label} catalog`);
  const end = source.indexOf(endMarker, start + startMarker.length);
  if (end === -1) die(`packages/core/src/messages.ts: cannot find the end of the ${label} catalog`);

  const block = source.slice(start + startMarker.length, end);
  const keys = [];
  for (const line of block.split(/\r?\n/)) {
    const match = /^ {2}(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:/.exec(line);
    if (match) keys.push(match[1] ?? match[2] ?? match[3]);
  }
  if (keys.length === 0) die(`packages/core/src/messages.ts: ${label} catalog parsed to zero keys`);
  const seen = new Set();
  const duplicates = new Set();
  for (const key of keys) {
    if (seen.has(key)) duplicates.add(key);
    seen.add(key);
  }
  if (duplicates.size) {
    die(`packages/core/src/messages.ts: duplicate ${label} catalog key(s): ${[...duplicates].join(', ')}`);
  }
  return keys;
}

function collectI18n() {
  const file = path.join(ROOT, 'packages', 'core', 'src', 'messages.ts');
  if (!isFile(file)) die('packages/core/src/messages.ts is missing — cannot check i18n parity');
  const source = readText(file);

  const fa = catalogKeys(source, 'const fa = {', 'export type MessageKey', 'fa');
  const en = catalogKeys(source, 'const en: Record<MessageKey, string> = {', 'export const messages', 'en');

  const faSet = new Set(fa);
  const enSet = new Set(en);
  return {
    fa,
    en,
    missingInEn: fa.filter((k) => !enSet.has(k)),
    missingInFa: en.filter((k) => !faSet.has(k)),
  };
}

/* ── render ─────────────────────────────────────────────────────────────── */

function localDate() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function render({ workspaces, tests, routes, migrations, env, i18n }) {
  const routeFiles = new Set(routes.map((r) => r.file));
  const codeOnly = env.filter((e) => e.status === 'code-only');
  const docOptional = env.filter((e) => e.status === 'documented (optional)');
  const unused = env.filter((e) => e.status === 'example only (unused)');
  const clean = !i18n.missingInEn.length && !i18n.missingInFa.length;

  const out = [];
  out.push('<!-- GENERATED — do not edit by hand. Run `npm run status` to refresh. -->');
  out.push('');
  out.push('# Status');
  out.push('');
  // No date in the file: a freshness gate in CI diffs the generated file, and a
  // timestamp would make it fail every midnight. The date is printed to stdout.
  out.push('');
  out.push('');
  out.push(
    'This file is generated by `scripts/status.mjs` from the repository itself — every count below is',
    'read off disk, never typed by hand. Do not edit it; run `npm run status` instead.',
  );
  out.push('');
  out.push(table(
    ['Section', 'Count'],
    [
      ['Workspaces', workspaces.length],
      ['Test files', tests.length],
      ['API routes', routes.length],
      ['Route source files', routeFiles.size],
      ['Migrations', migrations.length],
      ['Env var names', env.length],
      ['i18n keys (fa)', i18n.fa.length],
      ['i18n keys (en)', i18n.en.length],
      ['i18n drift', clean ? 0 : i18n.missingInEn.length + i18n.missingInFa.length],
    ],
  ));
  out.push('');

  // ── workspaces
  out.push('## Workspaces');
  out.push('');
  out.push('From the root `package.json` `workspaces` globs.');
  out.push('');
  out.push(table(
    ['Path', 'Package', 'Version', 'src/', 'tests/', 'Dockerfile', 'Test files', 'Scripts'],
    workspaces.map((w) => [
      `\`${w.dir}\``,
      `\`${w.name}\``,
      w.version,
      w.hasSrc ? 'yes' : 'no',
      w.testFiles.length ? 'yes' : 'no',
      w.hasDockerfile ? 'yes' : 'no',
      w.testFiles.length,
      w.scripts.length ? w.scripts.map((s) => `\`${s}\``).join(', ') : '—',
    ]),
  ));
  out.push('');

  // ── tests
  out.push('## Test inventory');
  out.push('');
  out.push(
    `Files matching \`*.test.ts\`, \`*.test.tsx\`, \`*.test.mjs\` or \`*.spec.ts\` outside dependency, build and`,
    `test-output directories. Listed, not executed — \`${tests.length}\` file(s) in total, including Playwright E2E specs.`,
  );
  out.push('');
  out.push(table(
    ['Workspace', 'Test files'],
    [
      ...workspaces.map((w) => [`\`${w.dir}\``, w.testFiles.length]),
      ['_repo root / other_', tests.filter((t) => !workspaces.some((w) => w.testFiles.includes(t))).length],
    ],
  ));
  out.push('');
  for (const w of workspaces) {
    if (!w.testFiles.length) continue;
    out.push(`<details><summary><code>${w.dir}</code> — ${w.testFiles.length} file(s)</summary>`);
    out.push('');
    out.push(bullets(w.testFiles));
    out.push('');
    out.push('</details>');
    out.push('');
  }
  const orphans = tests.filter((t) => !workspaces.some((w) => w.testFiles.includes(t)));
  if (orphans.length) {
    out.push('Tests outside any workspace:');
    out.push('');
    out.push(bullets(orphans));
    out.push('');
  }

  // ── routes
  out.push('## API routes');
  out.push('');
  out.push(
    `Declarations of the form \`app.<method>('<path>'\` under \`apps/api/src\` — ${routes.length} route(s)`,
    `across ${routeFiles.size} file(s).`,
  );
  out.push('');
  out.push(table(
    ['Source file', 'Method', 'Path'],
    routes.map((r) => [`\`${r.file}\``, r.method, `\`${r.route}\``]),
  ));
  out.push('');

  // ── migrations
  out.push('## Migrations');
  out.push('');
  out.push('`apps/api/prisma/migrations/*/migration.sql`, in apply order. The title is the file\'s first SQL comment.');
  out.push('');
  out.push(table(
    ['Migration', 'Lines', 'First comment'],
    migrations.map((m) => [`\`${m.name}\``, m.empty ? '—' : m.lines, m.title]),
  ));
  out.push('');

  // ── env
  out.push('## Environment variables');
  out.push('');
  out.push(
    'Union of the `KEY=` lines in `apps/api/.env.example` and every `process.env.X` / `envNumber(\'X\')`',
    'reference under `apps/api/src` **or** `apps/api/scripts` (tests excluded), plus `env("X")` reads',
    'in `apps/api/prisma`.',
  );
  out.push('');
  out.push(table(
    ['Variable', '.env.example', 'Status', 'Read by'],
    env.map((e) => [
      `\`${e.name}\``,
      e.example,
      e.status,
      e.files.length ? e.files.map((f) => `\`${f}\``).join(', ') : '—',
    ]),
  ));
  out.push('');
  out.push(
    `- documented: ${env.length - codeOnly.length - unused.length} · ` +
      `code-only: ${codeOnly.length} · ` +
      `optional (commented in the example): ${docOptional.length} · ` +
      `example-only/unused: ${unused.length}`,
  );
  out.push('');
  if (codeOnly.length) {
    out.push('Code-only variables (referenced but missing from `.env.example`):');
    out.push('');
    out.push(bullets(codeOnly.map((e) => `\`${e.name}\``)));
    out.push('');
  }
  if (unused.length) {
    out.push('Documented but never read by the API or its scripts (Prisma-invisible or stale):');
    out.push('');
    out.push(bullets(unused.map((e) => `\`${e.name}\` (${e.example})`)));
    out.push('');
  }
  if (env.some((e) => e.name === 'KANZHE_NO_LISTEN')) {
    out.push('Notes on individual variables:');
    out.push('');
    out.push(
      '- `KANZHE_NO_LISTEN` (`apps/api/src/server.ts:283`): set to `1` to skip the',
    );
    out.push('  `start()` call when the server module is imported by tests/tooling. It is');
    out.push('  off by default (documented, commented out in `.env.example`) and is not a');
    out.push('  setting an operator needs for a normal deployment.');
    out.push('');
  }

  // ── i18n
  out.push('## i18n parity');
  out.push('');
  out.push(
    '`packages/core/src/messages.ts`. Persian is the source of truth (`MessageKey = keyof typeof fa`);',
    'the English catalog must match it key-for-key.',
  );
  out.push('');
  out.push(table(
    ['Catalog', 'Keys'],
    [
      ['`fa` (source of truth)', i18n.fa.length],
      ['`en`', i18n.en.length],
    ],
  ));
  out.push('');
  if (clean) {
    out.push(`Parity: **clean** — both catalogs hold the same ${i18n.fa.length} keys.`);
  } else {
    out.push(`Parity: **${i18n.missingInEn.length + i18n.missingInFa.length} key(s) out of sync**`);
    out.push('');
    if (i18n.missingInEn.length) {
      out.push('Missing from `en` (present in `fa`):');
      out.push('');
      out.push(bullets(i18n.missingInEn.map((k) => `\`${k}\``)));
      out.push('');
    }
    if (i18n.missingInFa.length) {
      out.push('Missing from `fa` (present in `en`):');
      out.push('');
      out.push(bullets(i18n.missingInFa.map((k) => `\`${k}\``)));
      out.push('');
    }
  }
  out.push('');

  return { text: out.join('\n'), stats: { codeOnly: codeOnly.length, unused: unused.length, clean } };
}

/* ── main ───────────────────────────────────────────────────────────────── */

function main() {
  const rootPkgPath = path.join(ROOT, 'package.json');
  if (!isFile(rootPkgPath)) die(`not a Kanzhe checkout: ${rel(rootPkgPath)} is missing`);
  if (!isDir(path.join(ROOT, 'apps')) || !isDir(path.join(ROOT, 'packages'))) {
    die('not a Kanzhe checkout: expected both apps/ and packages/ at the repository root');
  }

  const rootPkg = readJson(rootPkgPath);
  const workspaces = collectWorkspaces(rootPkg);
  const tests = collectTests(workspaces);
  const routes = collectRoutes();
  const migrations = collectMigrations();
  const env = collectEnv();
  const i18n = collectI18n();

  const { text, stats } = render({ workspaces, tests, routes, migrations, env, i18n });

  const outDir = path.dirname(OUT);
  try {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(OUT, text.endsWith('\n') ? text : `${text}\n`, 'utf8');
  } catch (err) {
    die(`cannot write ${rel(OUT)} (${err.code ?? err.message})`);
  }

  process.stdout.write(
    `status: wrote ${rel(OUT)} at ${localDate()} — ` +
      `${workspaces.length} workspaces, ${tests.length} test files, ` +
      `${routes.length} routes in ${new Set(routes.map((r) => r.file)).size} files, ` +
      `${migrations.length} migrations, ${env.length} env vars ` +
      `(${stats.codeOnly} code-only, ${stats.unused} unused), ` +
      `i18n ${i18n.fa.length} fa / ${i18n.en.length} en ` +
      `(${stats.clean ? 'in sync' : 'DRIFT'})\n`,
  );
  return 0;
}

process.exit(main());
