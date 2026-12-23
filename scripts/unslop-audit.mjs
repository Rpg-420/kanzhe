#!/usr/bin/env node
/**
 * Project-local unslop gate (https://github.com/0design/unslop-skill, MIT code /
 * CC BY 4.0 rules — vendored under scripts/unslop/ with its notices).
 *
 * Unlike the upstream plugin this wrapper needs no MCP canon server: it runs
 * only the deterministic detector and applies the documented exceptions for
 * surfaces that genuinely cannot use CSS variables. The canon-based judgement
 * remains a manual review step (docs/UI-UX.md §3).
 */
import { detect } from './unslop/detect.mjs';

const TARGETS = ['apps/web/app', 'packages/ui/src'];

/**
 * A hardcoded palette is intentional where CSS custom properties do not exist:
 *  - Next.js `ImageResponse` renders OG cards without globals.css;
 *  - the root `global-error` boundary replaces the layout and its stylesheet;
 *  - a QR code must be pure black on pure white to stay scannable.
 *  - globals.css is the single place raw hex values are ALLOWED: it defines the
 *    tokens every other surface consumes. A hex outside it is design-system
 *    drift and is reported.
 */
const EXEMPT = [
  /opengraph-image\.tsx$/,
  /global-error\.tsx$/,
  /qr[\\/]QrSvg\.tsx$/,
  /globals\.css$/,
  // Paints a downloadable 1080x1920 share image onto a canvas, like the OG
  // image: its colours are the exported artwork's own palette, not a themed
  // surface that has to follow --background/--accent.
  /wrapped[\\/]StoryCanvas\.tsx$/,
  // Prints a standalone popup document (window.open) with its own inline
  // stylesheet; nothing in it is part of an app surface, so there is no theme
  // to inherit from.
  /components[\\/]MiniPlayerButton\.tsx$/,
  // Third-party license text is quoted verbatim, not UI copy.
  /LICENSE(?:-RULES|-S[0-9]+)?\.md$/i,
];

/**
 * False positives from the markup rule, keyed by file and excerpt with an
 * allowed count instead of a line number: a line-number allowlist breaks on
 * every unrelated edit above it (and then the gate goes red for no reason).
 *
 * The pattern: a full-screen `role="dialog"` overlay with an auto-focusable
 * close button is the correct ARIA pattern (adding role="button" would be
 * invalid), and the inner scroll box only stops click propagation.
 */
const MARKUP_FALSE_POSITIVES = new Map([
  ['page.tsx::<div', 2],
  // Same pattern in the admin command palette and the lyrics dialog. Keys use
  // forward slashes: `detect()` reports POSIX paths on every platform, so the
  // old backslash keys never matched on Linux and the gate stayed red.
  ['admin/AdminShell.tsx::<div', 2],
  ['home-view.tsx::<div', 2],
  // The single capture-phase listener that swaps a dead cover for the neutral
  // placeholder: it must touch the DOM node directly (there is no React render
  // to go through for an <img> that failed after hydration), and its data flag
  // is what stops an error loop.
  ['components/ImageFallback.tsx::el.src = PLACEHOLDER;', 1],
]);

const findings = [];
let scanned = 0;
let rulesRun = 0;
const allowedUses = new Map();
for (const target of TARGETS) {
  const result = detect(target);
  scanned += result.scanned;
  rulesRun = Math.max(rulesRun, result.rulesRun);
  findings.push(...result.findings
    // detect() inherits the OS separator in `file`; normalise to POSIX so the
    // allowlist keys (and the printed paths) are identical on Windows and CI.
    .map((finding) => ({ ...finding, file: String(finding.file).replace(/\\/g, '/') }))
    .filter((finding) => {
    if (EXEMPT.some((re) => re.test(finding.file))) return false;
    const key = `${finding.file}::${finding.excerpt}`;
    const allowed = MARKUP_FALSE_POSITIVES.get(key) ?? 0;
    const used = allowedUses.get(key) ?? 0;
    if (used >= allowed) return true;
    allowedUses.set(key, used + 1);
    return false;
  }));
}

findings.sort((a, b) =>
  a.severity.localeCompare(b.severity)
  || a.rule.localeCompare(b.rule)
  || a.file.localeCompare(b.file)
  || a.line - b.line);

if (findings.length === 0) {
  process.stdout.write(`unslop — clean (${scanned} files, ${rulesRun} rules, ${EXEMPT.length} documented exceptions)\n`);
  process.exit(0);
}

for (const f of findings) {
  process.stdout.write(`${f.rule}\t${f.severity}\t${f.file}:${f.line}\t${f.excerpt.replace(/\s+/g, ' ').slice(0, 80)}\n`);
}
process.stdout.write(`${findings.length} finding(s) in ${scanned} file(s)\n`);
process.exit(findings.some((f) => f.severity === 'red') ? 1 : 0);
