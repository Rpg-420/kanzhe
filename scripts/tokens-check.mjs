// Phase 5.1 token parity guard.
//
// packages/design-tokens/src/colors.ts is the CANONICAL source for every colour
// token. apps/web/app/globals.css declares those tokens as literals (generated
// from colors.ts via cssVariables, then AA-hardened). This script re-derives the
// canonical values by parsing colors.ts and compares them against globals.css so
// the two can never silently drift.
//
// Self-contained on purpose: it parses colors.ts text rather than importing the
// TS sources, so it runs with plain `node` (no TS loader) and can be wired into
// CI / precommit cheaply.
//
// Exit 0 = in sync, 1 = drift.
//
//   npm run tokens:check
import { readFileSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url);
const css = readFileSync(new URL('apps/web/app/globals.css', ROOT), 'utf8');
const colorsTs = readFileSync(new URL('packages/design-tokens/src/colors.ts', ROOT), 'utf8');

/** Normalise a colour value so formatting differences don't false-positive. */
function norm(v) {
  return String(v).replace(/\s+/g, '').toLowerCase();
}

/**
 * `--accent-text` / `--accent-soft` are intentionally DERIVED from `--accent`
 * with `color-mix()` in globals.css so a runtime accent (admin branding, the
 * palette picker) carries its readable text and tint with it. Exact equality
 * with colors.ts is therefore not the right assertion for those two: accept a
 * well-formed derivation that references `--accent`, and keep exact matching
 * for every literal token.
 */
// NOTE: matched against norm(value), i.e. whitespace-stripped and lowercased.
const DERIVED_FROM_ACCENT = /^color-mix\(insrgb,var\(--accent\)/;
function isAccentDerived(cssVar, value) {
  return (cssVar === '--accent-text' || cssVar === '--accent-soft')
    && DERIVED_FROM_ACCENT.test(norm(value));
}

/** Pull the --var: value; declarations out of a `selector { ... }` block. */
function cssBlock(text, selector) {
  const i = text.indexOf(selector);
  // A missing block is DRIFT, not a crash: return null so the caller reports it
  // as a problem and the check keeps scanning the remaining palettes.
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

// ── parse colors.ts ────────────────────────────────────────────────────────
const themesSrc = colorsTs.match(/export const themes = \{([\s\S]*?)\n\} as const;/)[1];
const themes = {};
for (const name of ['dark', 'oled', 'light']) {
  const body = themesSrc.match(new RegExp(`\\b${name}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`))[1];
  const t = {};
  for (const line of body.split('\n')) {
    const m = line.split('//')[0].match(/\s*(\w+):\s*'([^']+)'/);
    if (m) t[m[1]] = m[2];
  }
  themes[name] = t;
}

const palSrc = colorsTs.match(/accentPalettes: Record<string, AccentPalette> = \{([\s\S]*?)\n\};/)[1];
const palettes = {};
{
  let cur = null;
  for (const line of palSrc.split('\n')) {
    const code = line.split('//')[0];
    const open = code.match(/\s*(\w+):\s*\{\s*$/);
    if (open && open[1] !== 'accentText') {
      cur = open[1];
      palettes[cur] = {};
      continue;
    }
    if (cur) {
      for (const key of ['accent', 'onAccent', 'accentSoft', 'lightAccent', 'lightAccentSoft']) {
        const m = code.match(new RegExp(`\\s*${key}:\\s*'([^']+)'`));
        if (m) palettes[cur][key] = m[1];
      }
      const at = code.match(/dark:\s*'([^']+)'.*?oled:\s*'([^']+)'.*?light:\s*'([^']+)'/);
      if (at) palettes[cur].accentText = { dark: at[1], oled: at[2], light: at[3] };
      if (/^\s*\},/.test(code)) cur = null;
    }
  }
}

/** Canonical accent fill + tint for a theme, applying the light variant when present. */
function accentFor(theme, paletteName) {
  const p = palettes[paletteName];
  return {
    accent: theme === 'light' && p.lightAccent ? p.lightAccent : p.accent,
    accentSoft: theme === 'light' && p.lightAccentSoft ? p.lightAccentSoft : p.accentSoft,
  };
}

// Theme-surface tokens owned by colors.ts. Web-only declarations (--qr-bg,
// color-scheme) and shadows are intentionally NOT compared.
const THEME_VAR_TO_TOKEN = {
  '--bg': 'bg',
  '--fg': 'fg',
  '--muted': 'muted',
  '--card': 'card',
  '--surface-elevated': 'surfaceElevated',
  '--border': 'border',
  '--danger': 'danger',
  '--danger-fg': 'dangerFg',
  '--warning': 'warning',
};

const problems = [];

// 1. The default :root must equal the canonical dark + teal block.
const root = cssBlock(css, ':root');
if (!root) problems.push(':root block not found in globals.css');
const teal = palettes.teal;
const tealAccent = accentFor('dark', 'teal');
const rootExpected = {
  '--bg': themes.dark.bg,
  '--fg': themes.dark.fg,
  '--muted': themes.dark.muted,
  '--card': themes.dark.card,
  '--surface-elevated': themes.dark.surfaceElevated,
  '--border': themes.dark.border,
  '--danger': themes.dark.danger,
  '--danger-fg': themes.dark.dangerFg,
  '--warning': themes.dark.warning,
  '--accent': tealAccent.accent,
  '--accent-text': teal.accentText.dark,
  '--on-accent': teal.onAccent,
  '--accent-soft': tealAccent.accentSoft,
};
for (const [cssVar, value] of Object.entries(rootExpected)) {
  if (!(cssVar in root)) {
    problems.push(`:root is missing canonical token ${cssVar}`);
    continue;
  }
  if (isAccentDerived(cssVar, root[cssVar])) continue;
  if (norm(root[cssVar]) !== norm(value)) {
    problems.push(`:root ${cssVar}: globals.css=${root[cssVar]} but colors.ts=${value}`);
  }
}

// 2. oled + light theme blocks must match the canonical theme surfaces.
//    --accent / --accent-soft come from the canonical per-palette light variant;
//    --accent-text and --on-accent are theme-level here (the default teal):
//    --on-accent on light is #ffffff because the light accent fills are pale and
//    the dark on-accent label fails on them — it is AA-measured, not drift.
const lightTeal = accentFor('light', 'teal');
for (const theme of ['oled', 'light']) {
  const sel = `html[data-theme='${theme}']`;
  const block = cssBlock(css, sel) ?? {};
  if (!Object.keys(block).length) problems.push(`${sel} block not found in globals.css`);
  const overrides = theme === 'light'
    ? { '--accent': lightTeal.accent, '--accent-soft': lightTeal.accentSoft }
    : {};
  for (const [cssVar, tokenKey] of Object.entries(THEME_VAR_TO_TOKEN)) {
    const canonical = cssVar in overrides ? overrides[cssVar] : themes[theme][tokenKey];
    if (!(cssVar in block)) {
      problems.push(`${sel} is missing token ${cssVar}`);
      continue;
    }
    if (norm(block[cssVar]) !== norm(canonical)) {
      problems.push(`${sel} ${cssVar}: globals.css=${block[cssVar]} but colors.ts=${canonical}`);
    }
  }
}

// 3a. The base palette block must publish all four accent vars (dark/OLED base).
// 3b. The light override block must publish --accent-text on every palette; any
//     accent/accent-soft it does publish must match the resolved light variant.
for (const name of Object.keys(palettes)) {
  const p = palettes[name];

  const baseSel = `html[data-palette='${name}']`;
  const base = cssBlock(css, baseSel) ?? {};
  if (!Object.keys(base).length) problems.push(`${baseSel} block not found in globals.css`);
  // Only the two literal accents belong to a palette block: --accent-text and
  // --accent-soft are DERIVED from --accent in :root (see isAccentDerived), so a
  // palette rule must not pin them to one palette's literal value.
  const baseExpected = {
    '--accent': p.accent,
    '--on-accent': p.onAccent,
  };
  for (const [cssVar, value] of Object.entries(baseExpected)) {
    if (!(cssVar in base)) {
      problems.push(`${baseSel} is missing ${cssVar}`);
      continue;
    }
    if (isAccentDerived(cssVar, base[cssVar])) continue;
    if (norm(base[cssVar]) !== norm(value)) {
      problems.push(`${baseSel} ${cssVar}: globals.css=${base[cssVar]} but colors.ts=${value}`);
    }
  }

  const light = accentFor('light', name);
  const lightSel = `html[data-theme='light'][data-palette='${name}']`;
  const lb = cssBlock(css, lightSel) ?? {};
  if (!Object.keys(lb).length) {
    problems.push(`${lightSel} block not found in globals.css`);
    continue;
  }
  if (!('--accent-text' in lb)) {
    problems.push(`${lightSel} is missing --accent-text`);
  } else if (isAccentDerived('--accent-text', lb['--accent-text'])) {
    // Derived from --accent on purpose (see isAccentDerived); nothing to compare.
  } else if (norm(lb['--accent-text']) !== norm(p.accentText.light)) {
    problems.push(`${lightSel} --accent-text: globals.css=${lb['--accent-text']} but colors.ts=${p.accentText.light}`);
  }
  for (const cssVar of ['--accent', '--accent-soft']) {
    if (cssVar in lb && norm(lb[cssVar]) !== norm(light[cssVar === '--accent' ? 'accent' : 'accentSoft'])) {
      problems.push(`${lightSel} ${cssVar}: globals.css=${lb[cssVar]} but colors.ts=${light[cssVar === '--accent' ? 'accent' : 'accentSoft']}`);
    }
  }
}

// 4. Text/surface pairs must clear WCAG AA (4.5:1): dark, OLED and light
//    themes plus every accent palette's label and light-theme accent text.
function luminance(hex) {
  const h = hex.replace('#', '');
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
for (const theme of ['dark', 'oled', 'light']) {
  const t = themes[theme];
  const pairs = [
    ['fg/bg', t.fg, t.bg],
    ['muted/bg', t.muted, t.bg],
    ['muted/card', t.muted, t.card],
    ['dangerFg/bg', t.dangerFg, t.bg],
    ['warning/bg', t.warning, t.bg],
  ];
  for (const [name, fg, bg] of pairs) {
    if (typeof fg === 'string' && typeof bg === 'string' && contrast(fg, bg) < 4.5) {
      problems.push(`${theme} ${name} contrast ${contrast(fg, bg).toFixed(2)} < 4.5 (${fg} on ${bg})`);
    }
  }
}
for (const [name, p] of Object.entries(palettes)) {
  if (contrast(p.onAccent, p.accent) < 4.5) {
    problems.push(`${name} onAccent/accent contrast ${contrast(p.onAccent, p.accent).toFixed(2)} < 4.5`);
  }
  if (contrast(p.accentText.light, themes.light.bg) < 4.5) {
    problems.push(`${name} light accentText/bg contrast ${contrast(p.accentText.light, themes.light.bg).toFixed(2)} < 4.5`);
  }
}

if (problems.length > 0) {
  console.error(`tokens:check FAILED — ${problems.length} drift issue(s):`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}

console.log('tokens:check OK — globals.css colour tokens match packages/design-tokens/src/colors.ts.');
