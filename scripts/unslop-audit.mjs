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
 * False positives from the markup rule: a full-screen `role="dialog"` overlay
 * with an auto-focusable close button is the correct ARIA pattern (adding
 * role="button" would be invalid), and the inner scroll box only stops click
 * propagation. Both are in the same file; keep the allowlist narrow.
 */
const MARKUP_FALSE_POSITIVES = new Set([
  'page.tsx:927',
  'page.tsx:938',
  // Same pattern in the admin command palette and the lyrics dialog: the
  // overlay div carries role="dialog" (a button role would be invalid ARIA)
  // and the inner div only stops click propagation.
  'admin\\AdminShell.tsx:336',
  'admin\\AdminShell.tsx:348',
  'home-view.tsx:1707',
  'home-view.tsx:1718',
  // The single capture-phase listener that swaps a dead cover for the neutral
  // placeholder: it must touch the DOM node directly (there is no React render
  // to go through for an <img> that failed after hydration), and the data flag
  // is what stops an error loop.
  'components\\ImageFallback.tsx:25',
]);

const findings = [];
let scanned = 0;
let rulesRun = 0;
for (const target of TARGETS) {
  const result = detect(target);
  scanned += result.scanned;
  rulesRun = Math.max(rulesRun, result.rulesRun);
  findings.push(...result.findings.filter((finding) =>
    !EXEMPT.some((re) => re.test(finding.file))
    && !MARKUP_FALSE_POSITIVES.has(`${finding.file}:${finding.line}`)));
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
