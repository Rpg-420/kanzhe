/**
 * Web adapter — derives CSS custom properties from the canonical tokens.
 *
 * Output is injected into `globals.css` `:root` (or applied inline on <html>),
 * so the whole web app keeps consuming `var(--...)` exactly as before.
 * Fluid/viewport typography (`clamp()`) lives ONLY here — never in the
 * platform-neutral primitives, which React Native also consumes.
 */
import { accentFor, accentPalettes, themes, type AccentPaletteName, type ThemeName } from './colors';
import { fontSize, radius, space, motionMs, zIndex } from './primitives';


/** All CSS custom properties for a given theme + accent palette. */
export function cssVariables(theme: ThemeName, palette: AccentPaletteName): Record<string, string> {
  const t = themes[theme];
  const p = accentPalettes[palette];
  // On LIGHT the palette may carry a darker accent fill/tint (see accentFor) so
  // the accent stays legible against a near-white surface.
  const { accent, accentSoft } = accentFor(theme, palette);
  return {
    '--bg': t.bg,
    '--fg': t.fg,
    '--muted': t.muted,
    '--card': t.card,
    '--surface-elevated': t.surfaceElevated,
    '--border': t.border,
    '--danger': t.danger,
    '--danger-fg': t.dangerFg,
    '--warning': t.warning,
    '--accent': accent,
    '--accent-text': p.accentText[theme],
    '--on-accent': p.onAccent,
    '--accent-soft': accentSoft,
    // spacing scale
    ...Object.fromEntries(Object.entries(space).map(([k, v]) => [`--space-${k}`, `${v}px`])),
    // radius scale
    ...Object.fromEntries(Object.entries(radius).map(([k, v]) => [`--radius-${k}`, `${v}px`])),
    // type scale
    '--text-hero': `clamp(40px, 5vw, ${fontSize.hero}px)`,
    '--text-h1': `clamp(26px, 2.6vw, ${fontSize.h1}px)`,
    '--text-h2': `${fontSize.h2}px`,
    '--text-h3': `${fontSize.h3}px`,
    '--text-body': `${fontSize.body}px`,
    '--text-track': `${fontSize.track}px`,
    '--text-meta': `${fontSize.meta}px`,
    '--text-nav': `${fontSize.nav}px`,
    '--text-button': `${fontSize.button}px`,
    '--text-caption': `${fontSize.caption}px`,
    // motion + layering
    '--dur-fast': `${motionMs.fast}ms`,
    '--dur-base': `${motionMs.base}ms`,
    '--dur-slow': `${motionMs.slow}ms`,
    '--z-ambient': `${zIndex.ambient}`,
    '--z-dock': `${zIndex.dock}`,
    '--z-modal': `${zIndex.modal}`,
    '--z-toast': `${zIndex.toast}`,
  };
}

/** Serialize to a `--var: value;` block for direct injection. */
export function cssVariablesBlock(theme: ThemeName, palette: AccentPaletteName): string {
  return Object.entries(cssVariables(theme, palette))
    .map(([k, v]) => `  ${k}: ${v};`)
    .join('\n');
}

/* ── Phase 5.1: web :root bridge ────────────────────────────────────────────
 *
 * `globals.css` declares its colour tokens as literals, but those values are NOT
 * an independent source — they are a materialised copy of the CANONICAL tokens
 * in `colors.ts` (this adapter's `cssVariables` is the generator). To keep the
 * two from silently drifting, `npm run tokens:check` (scripts/tokens-check.mjs)
 * re-derives the canonical values and diffs them against globals.css.
 *
 * Where the canonical token and the AA-hardened globals.css value disagreed, the
 * AA-PASSING value was made canonical in colors.ts (see the `lightAccent*` and
 * `accentText.light` fields there). Two declarations are intentionally web-only
 * and NOT tokens (no platform meaning, so colors.ts does not carry them):
 * `--qr-bg` (a QR code must sit on pure white to stay scannable) and
 * `color-scheme` (dark/light form-control chrome). `--shadow-*` are web styling,
 * not colours, so they live only in globals.css.
 *
 * `rootColorBlock` emits the canonical `:root` colour declarations for a theme +
 * palette, with the measured-contrast notes from `colorVarNote` attached — use it
 * to regenerate the globals.css block rather than hand-editing the literals.
 */

/** Measured-contrast notes for the colour tokens, keyed by CSS custom property. */
export const colorVarNote: Record<string, string> = {
  '--muted': 'secondary text; lifted for readability',
  '--accent-text': 'accent as NORMAL-SIZE text on page bg — always use for body accent text',
  '--on-accent': 'label on the accent fill; never white on dark (AA measured)',
  '--danger': 'bg deliberately dark enough to carry a white label at AA',
  '--danger-fg': 'danger text on a dark surface',
};

/** The web-only, non-token declarations that must be preserved in globals.css :root. */
export const webOnlyRootDeclarations: Record<string, string> = {
  // A QR code must sit on pure white to stay scannable — not a theme colour.
  '--qr-bg': '#ffffff',
};

/**
 * Canonical `:root` colour declarations for a theme + palette (default: the
 * dark + teal default). Values come from `cssVariables`; notes from
 * `colorVarNote` are appended as trailing comments.
 *
 * One caveat, kept explicit: `--on-accent` here is the per-palette `onAccent`
 * (correct for dark/OLED, and the value light uses as its AA label). The web's
 * LIGHT `--on-accent` is a theme-level #ffffff (see globals.css `html[data-theme
 * ='light']`), so when regenerating the light block, override that one line —
 * `tokens:check` asserts it.
 */
export function rootColorBlock(theme: ThemeName = 'dark', palette: AccentPaletteName = 'teal'): string {
  const header = [
    '  /* Canonical colour tokens — GENERATED from packages/design-tokens/src/colors.ts',
    '     (via cssVariables). Do not hand-edit the values; verified against colors.ts',
    "     by 'npm run tokens:check'. Canonical source: colors.ts. */",
  ];
  const decls = Object.entries(cssVariables(theme, palette)).map(([k, v]) => {
    const note = colorVarNote[k];
    return `  ${k}: ${v};${note ? `   /* ${note} */` : ''}`;
  });
  return [...header, ...decls].join('\n');
}
