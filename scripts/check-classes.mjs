#!/usr/bin/env node
/**
 * Guards the mistake that broke the redesign: JSX written against `jm-*` class
 * names whose CSS was never written. 117 of 159 classes had no rule, so the
 * rails collapsed into vertical lists and every page rendered as raw markup.
 *
 * Every `jm-*` token used in a `className` must resolve to a rule in the app's
 * CSS. Run it before shipping; it exits 1 with the offenders listed.
 *
 *   node scripts/check-classes.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const APP = 'apps/web/app';
const CSS_FILES = ['apps/web/app/globals.css', 'apps/web/app/components/pulse-heart.css'];

/** Files whose markup is not shipped (a backup of a replaced screen). */
const IGNORED = [/\.BACKUP\.tsx$/];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '.next') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

const css = CSS_FILES.map((f) => readFileSync(f, 'utf8')).join('\n');
const defined = new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]));

const used = new Map();
for (const file of walk(APP)) {
  if (!/\.tsx?$/.test(file) || IGNORED.some((re) => re.test(file))) continue;
  const source = readFileSync(file, 'utf8');
  for (const match of source.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
    for (const token of (match[1] ?? match[2] ?? '').match(/[a-zA-Z][\w-]*/g) ?? []) {
      if (!token.startsWith('jm-')) continue;
      if (!used.has(token)) used.set(token, new Set());
      used.get(token).add(relative(APP, file));
    }
  }
}

const missing = [];
for (const cls of [...used.keys()].sort()) {
  if (defined.has(cls)) continue;
  // A className built as a template literal (`jm-chip--${state}`) leaves a
  // trailing `-`/`--`: require that the concrete variants exist instead.
  if (/[-_]$/.test(cls)) {
    const prefix = cls.replace(/[-_]+$/, '');
    if ([...defined].some((c) => c.startsWith(prefix + '-'))) continue;
  }
  missing.push(cls);
}

if (missing.length === 0) {
  console.log(`check-classes: OK — ${used.size} jm-* classes used, all defined in CSS.`);
  process.exit(0);
}

console.error(`check-classes: ${missing.length} of ${used.size} jm-* classes have no CSS rule:\n`);
for (const cls of missing) {
  console.error(`  .${cls}  ← ${[...used.get(cls)].join(', ')}`);
}
console.error('\nAdd the rules to apps/web/app/globals.css before shipping.');
process.exit(1);
