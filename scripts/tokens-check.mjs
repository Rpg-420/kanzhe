// Design-token parity guard for the Kanzhe shell.
//
// packages/design-tokens/src/kanzhe.ts is the CANONICAL source for the colour
// tokens of the matte Kanzhe design. apps/web/app/globals.css is the single CSS
// place those tokens are declared; kanzhe.css and kanzhe-pro.css must only
// consume them (a declaration there would be a conflicting definition).
//
// This script parses kanzhe.ts text (no TS loader needed) and compares it with
// globals.css, checks that the six palettes + light overrides are complete,
// that the legacy palette ids still resolve, and that every text/surface pair
// clears WCAG AA. Exit 0 = in sync, 1 = drift.
//
//   node scripts/tokens-check.mjs [cssPath] [tsPath]
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = new URL('..', import.meta.url);
const cssPath = process.argv[2] ? resolve(process.argv[2]) : new URL('apps/web/app/globals.css', ROOT);
const tsPath = process.argv[3] ? new URL(process.argv[3], 'file:') : new URL('packages/design-tokens/src/kanzhe.ts', ROOT);
const css = readFileSync(cssPath, 'utf8');
const ts = readFileSync(tsPath, 'utf8');
const consumerPaths = ['apps/web/app/kanzhe.css', 'apps/web/app/kanzhe-pro.css'];
const consumers = consumerPaths.map((rel) => ({
  rel,
  text: process.argv[2] ? '' : readFileSync(new URL(rel, ROOT), 'utf8'),
}));

/** Normalise a colour value so formatting differences don't false-positive. */
function norm(v) {
  return String(v)
    .replace(/\s+/g, '')
    .replace(/([,(])0\./g, '$1.')
    .replace(/\.(\d*?)0+(?=[,)])/g, '.$1')
    .toLowerCase();
}

/** Pull the --var: value; declarations out of a `selector { ... }` block. */
function cssBlock(text, selector) {
  const i = text.indexOf(selector);
  if (i === -1) return null;
  const open = text.indexOf('{', i);
  let depth = 0;
  let end = open;
  for (; end < text.length; end += 1) {
    if (text[end] === '{') depth += 1;
    else if (text[end] === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const out = {};
  for (const m of text.slice(open + 1, end).matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    out[m[1]] = m[2].split('/*')[0].trim();
  }
  return out;
}

// ── parse kanzhe.ts ────────────────────────────────────────────────────────
function parseFlatObjects(src, startMarker) {
  const start = src.indexOf(startMarker);
  if (start === -1) throw new Error(`tokens-check: ${startMarker} not found in kanzhe.ts`);
  const open = src.indexOf('{', start);
  let depth = 0;
  let end = open;
  for (; end < src.length; end += 1) {
    if (src[end] === '{') depth += 1;
    else if (src[end] === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const body = src.slice(open + 1, end);
  const groups = {};
  let cur = null;
  let level = 0;
  for (const line of body.split('\n')) {
    const code = line.split('//')[0];
    const openMatch = code.match(/^\s*(\w+):\s*\{\s*$/);
    if (openMatch) {
      cur = openMatch[1];
      groups[cur] = {};
      level = 1;
      continue;
    }
    if (level === 1 && /^\s*\},?\s*$/.test(code)) {
      cur = null;
      level = 0;
      continue;
    }
    if (cur) {
      const m = code.match(/^\s*(\w+):\s*'([^']+)'/);
      if (m) groups[cur][m[1]] = m[2];
    }
  }
  return groups;
}

const themes = parseFlatObjects(ts, 'export const kanzheThemes = {');
const palettes = parseFlatObjects(ts, 'export const kanzhePalettes = {');

// Theme keys that must appear as CSS custom properties when the theme defines them.
const THEME_VAR_TO_KEY = {
  '--bg': 'bg',
  '--surface-elevated': 'surfaceElevated',
  '--card': 'card',
  '--card-hover': 'cardHover',
  '--fg': 'fg',
  '--fg-secondary': 'fgSecondary',
  '--muted': 'muted',
  '--border': 'border',
  '--border-strong': 'borderStrong',
  '--play-bg': 'playBg',
  '--play-fg': 'playFg',
  '--danger': 'danger',
  '--danger-fg': 'dangerFg',
  '--warning': 'warning',
  '--shadow-lg': 'shadowLg',
  '--shadow-card': 'shadowCard',
};

const problems = [];

// 1. :root mirrors the canonical dark theme + the default (crimson) palette.
const root = cssBlock(css, ':root');
if (!root) problems.push(':root block not found in globals.css');
const crimson = palettes.crimson;
if (!crimson) problems.push('colors.ts source is missing the crimson palette');
if (root) {
  for (const [cssVar, key] of Object.entries(THEME_VAR_TO_KEY)) {
    const canonical = themes.dark?.[key];
    if (!canonical) continue;
    if (!(cssVar in root)) {
      problems.push(`:root is missing token ${cssVar}`);
      continue;
    }
    if (norm(root[cssVar]) !== norm(canonical)) {
      problems.push(`:root ${cssVar}: globals.css=${root[cssVar]} but kanzhe.ts=${canonical}`);
    }
  }
  for (const [cssVar, key] of [['--accent', 'accent'], ['--accent-text', 'accentText'], ['--accent-soft', 'accentSoft'], ['--on-accent', 'onAccent']]) {
    if (!crimson) break;
    if (norm(root[cssVar]) !== norm(crimson[key])) {
      problems.push(`:root ${cssVar}: globals.css=${root[cssVar]} but kanzhe.ts=${crimson[key]}`);
    }
  }
}

// 2. Every theme override block only redeclares tokens the theme itself defines
//    (anything absent inherits from :root by design — OLED keeps dark ink).
for (const themeName of ['oled', 'light']) {
  const sel = `html[data-theme='${themeName}']`;
  const block = cssBlock(css, sel);
  if (!block) {
    problems.push(`${sel} block not found in globals.css`);
    continue;
  }
  const theme = themes[themeName] ?? {};
  for (const [cssVar, key] of Object.entries(THEME_VAR_TO_KEY)) {
    const canonical = theme[key];
    if (!canonical) continue;
    if (!(cssVar in block)) {
      problems.push(`${sel} is missing token ${cssVar}`);
      continue;
    }
    if (norm(block[cssVar]) !== norm(canonical)) {
      problems.push(`${sel} ${cssVar}: globals.css=${block[cssVar]} but kanzhe.ts=${canonical}`);
    }
  }
  for (const cssVar of Object.keys(block)) {
    const key = THEME_VAR_TO_KEY[cssVar];
    if (key && !(key in theme) && cssVar !== '--shadow-card') {
      problems.push(`${sel} declares ${cssVar} but the canonical ${themeName} theme does not define it`);
    }
  }
}

// 3. The six matte palettes: base block + light override, complete and in sync.
for (const [name, p] of Object.entries(palettes)) {
  const baseSel = `html[data-palette='${name}']`;
  const base = cssBlock(css, baseSel);
  if (!base) {
    problems.push(`${baseSel} block not found in globals.css`);
  } else {
    for (const [cssVar, key] of [['--accent', 'accent'], ['--accent-text', 'accentText'], ['--accent-soft', 'accentSoft'], ['--on-accent', 'onAccent']]) {
      if (!(cssVar in base)) {
        problems.push(`${baseSel} is missing ${cssVar}`);
      } else if (norm(base[cssVar]) !== norm(p[key])) {
        problems.push(`${baseSel} ${cssVar}: globals.css=${base[cssVar]} but kanzhe.ts=${p[key]}`);
      }
    }
  }
  const lightSel = `html[data-theme='light'][data-palette='${name}']`;
  const lb = cssBlock(css, lightSel);
  if (!lb) {
    problems.push(`${lightSel} block not found in globals.css`);
    continue;
  }
  for (const [cssVar, key] of [['--accent-text', 'lightAccentText'], ['--accent-soft', 'lightAccentSoft']]) {
    if (!(cssVar in lb)) {
      problems.push(`${lightSel} is missing ${cssVar}`);
    } else if (norm(lb[cssVar]) !== norm(p[key])) {
      problems.push(`${lightSel} ${cssVar}: globals.css=${lb[cssVar]} but kanzhe.ts=${p[key]}`);
    }
  }
  if ('--accent' in lb) {
    problems.push(`${lightSel} overrides --accent; the light theme reuses the palette fill`);
  }
}

// 4. Legacy 5.x palette ids must still resolve to a matte palette.
const legacyMatch = ts.match(/legacyPaletteMap[^=]*=\s*\{([\s\S]*?)\};/);
const legacy = {};
if (legacyMatch) {
  for (const m of legacyMatch[1].matchAll(/(\w+):\s*'([^']+)'/g)) legacy[m[1]] = m[2];
}
for (const [legacyId, target] of Object.entries(legacy)) {
  const sel = `html[data-palette='${legacyId}']`;
  const block = cssBlock(css, sel);
  if (!block) {
    problems.push(`${sel} legacy alias not found in globals.css`);
    continue;
  }
  const p = palettes[target];
  if (p && norm(block['--accent']) !== norm(p.accent)) {
    problems.push(`${sel} should alias ${target}: globals.css=${block['--accent']} but kanzhe.ts=${p.accent}`);
  }
}

// 5. No conflicting definitions: the consuming sheets must not declare the
//    tokens they are supposed to read from globals.css.
const ownedVars = Object.keys(THEME_VAR_TO_KEY);
for (const { rel, text } of consumers) {
  if (!text) continue;
  for (const cssVar of ownedVars) {
    const decl = new RegExp(`${cssVar}\\s*:\\s*[^;]+;`, 'i');
    if (decl.test(text)) problems.push(`${rel} re-declares ${cssVar}; tokens are declared once in globals.css`);
  }
}

// 6. WCAG AA contrast for every text/surface pair in the canonical source.
function luminance(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const rgb = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
for (const themeName of ['dark', 'oled', 'light']) {
  const t = { ...themes.dark, ...(themes[themeName] ?? {}) };
  const pairs = [
    ['fg/bg', t.fg, t.bg],
    ['muted/bg', t.muted, t.bg],
    ['muted/card', t.muted, t.card],
    ['dangerFg/bg', t.dangerFg, t.bg],
    ['warning/bg', t.warning, t.bg],
  ];
  for (const [label, fg, bg] of pairs) {
    if (typeof fg === 'string' && typeof bg === 'string' && contrast(fg, bg) < 4.5) {
      problems.push(`${themeName} ${label} contrast ${contrast(fg, bg).toFixed(2)} < 4.5 (${fg} on ${bg})`);
    }
  }
}
const darkBg = themes.dark.bg;
const lightBg = themes.light.bg;
for (const [name, p] of Object.entries(palettes)) {
  if (contrast(p.onAccent, p.accent) < 4.5) {
    problems.push(`${name} onAccent/accent contrast ${contrast(p.onAccent, p.accent).toFixed(2)} < 4.5`);
  }
  if (contrast(p.accentText, darkBg) < 4.5) {
    problems.push(`${name} accentText/darkBg contrast ${contrast(p.accentText, darkBg).toFixed(2)} < 4.5`);
  }
  if (contrast(p.lightAccentText, lightBg) < 4.5) {
    problems.push(`${name} lightAccentText/lightBg contrast ${contrast(p.lightAccentText, lightBg).toFixed(2)} < 4.5`);
  }
}

if (problems.length > 0) {
  console.error(`tokens:check FAILED — ${problems.length} drift issue(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

console.log('tokens:check OK — globals.css colour tokens match packages/design-tokens/src/kanzhe.ts.');
