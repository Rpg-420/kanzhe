// Env parity guard: every environment variable named in API source/scripts,
// the root `scripts/` helpers or any workspace package must also be documented
// in .env.example (active or commented example). CI runs this beside
// `npm run status` so a new secret/flag cannot ship undocumented.
//
// Run: npm run lint:env
import { readFileSync } from 'node:fs';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXAMPLE = path.join(ROOT, '.env.example');

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (['node_modules', '.next', 'dist', 'build', 'android', 'ios'].includes(entry)) continue;
      walk(full, out);
    } else if (/\.(ts|tsx|mjs)$/.test(entry) && !/\.test\./.test(entry)) out.push(full);
  }
  return out;
}

export function documentedVars(exampleText) {
  const documented = new Set();
  for (const line of exampleText.split(/\r?\n/)) {
    const m = /^\s*(?:#\s*)?([A-Z][A-Z0-9_]*)\s*=/.exec(line);
    if (m) documented.add(m[1]);
  }
  return documented;
}

// System/platform variables are not app configuration.
export const SYSTEM_ENV = new Set([
  'NODE_ENV', 'TZ', 'DST', 'LOCALAPPDATA', 'NODE_TEST_CONTEXT', 'ANDROID_HOME', 'ANDROID_SDK_ROOT',
]);
const patterns = [
  /\bprocess\.env\.([A-Z][A-Z0-9_]*)/g,
  /\bprocess\.env\[\s*['"]([A-Z][A-Z0-9_]*)['"]\s*\]/g,
  /\benvNumber\(\s*['"]([A-Z][A-Z0-9_]*)['"]/g,
];

/** Variable names a source file reads; comments are stripped first because
 *  prose like `process.env.NEXT_PUBLIC_*` or `process.env.X` is not code. */
export function usedVars(text) {
  const stripped = text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  const found = new Set();
  for (const re of patterns) {
    for (const m of stripped.matchAll(re)) {
      if (!SYSTEM_ENV.has(m[1])) found.add(m[1]);
    }
  }
  return found;
}

/** Scans the listed roots under `root`; returns Map(name -> relative file). */
export function collectUsed(root) {
  const used = new Map();
  for (const dir of ['apps/api/src', 'apps/api/scripts', 'scripts', 'packages']) {
    for (const file of walk(path.join(root, dir))) {
      for (const name of usedVars(readFileSync(file, 'utf8'))) {
        if (!used.has(name)) used.set(name, path.relative(root, file));
      }
    }
  }
  return used;
}

export function findMissing(used, documented) {
  return [...used.entries()]
    .filter(([name]) => !documented.has(name))
    .sort(([a], [b]) => a.localeCompare(b));
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  const documented = documentedVars(readFileSync(EXAMPLE, 'utf8'));
  const used = collectUsed(ROOT);
  const missing = findMissing(used, documented);
  if (missing.length > 0) {
    console.error(`env-parity FAILED — ${missing.length} env var(s) used but not documented in .env.example:`);
    for (const [name, file] of missing) console.error(`  - ${name} (${file})`);
    process.exit(1);
  }
  console.log(`env-parity OK — ${used.size} used env vars are documented in .env.example.`);
}
