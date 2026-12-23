/**
 * Shared style vocabulary for the web surfaces.
 *
 * Every page used to redeclare its own `card`/`btn`/`input` objects with small
 * drifts (padding 14 vs 16, a white label on the accent that failed contrast …).
 * These tokens are the canonical values: use them, then override per page. All
 * colours come from the CSS custom properties in `globals.css`, so theming and
 * dark-first behaviour stay in one place.
 */
import type { CSSProperties } from 'react';

/**
 * The transitions below are decoration. Web surfaces honour motion sensitivity
 * through `@media (prefers-reduced-motion: reduce)` in globals.css; this query
 * is exported for callers that must check the same preference in JavaScript.
 */
export const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

/** Centered reading column for a whole page. */
export const pageWrap: CSSProperties = {
  maxWidth: 1020,
  marginInline: 'auto',
  padding: '32px 20px 140px',
};

/** A raised panel. */
export const surface: CSSProperties = {
  background: 'color-mix(in srgb, var(--surface-elevated, var(--card)) 72%, transparent)',
  backdropFilter: 'blur(18px) saturate(150%)',
  WebkitBackdropFilter: 'blur(18px) saturate(150%)',
  border: '1px solid color-mix(in srgb, var(--fg) 9%, transparent)',
  borderRadius: 20,
  padding: '20px',
  marginBottom: 18,
  boxShadow: 'var(--shadow-card, 0 8px 24px rgba(0, 0, 0, 0.16))',
};

/** Secondary/empty copy. */
export const mutedText: CSSProperties = { color: 'var(--muted)' };

/** A section heading inside a panel. */
export const sectionTitle: CSSProperties = { fontSize: 21, fontWeight: 900, margin: '0 0 16px', letterSpacing: 0 };

/** Header row: title on one side, actions on the other. */
export const headerRow: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 12,
  marginBottom: 24,
};

/** The primary action. Dark label on the teal accent — WCAG-AA, unlike white. */
export const btnSolid: CSSProperties = {
  background: 'var(--accent)',
  color: 'var(--on-accent)',
  border: 'none',
  borderRadius: 10,
  padding: '10px 18px',
  fontWeight: 700,
  cursor: 'pointer',
  fontFamily: 'inherit',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 8,
  transition: 'transform 0.15s ease, filter 0.15s ease, box-shadow 0.15s ease',
};

/** A borderless-looking secondary action. */
export const btnGhost: CSSProperties = {
  background: 'color-mix(in srgb, var(--card) 75%, transparent)',
  color: 'var(--fg)',
  border: '1px solid var(--border)',
  borderRadius: 10,
  padding: '8px 14px',
  cursor: 'pointer',
  fontFamily: 'inherit',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  transition: 'background 0.15s ease, border-color 0.15s ease, color 0.15s ease',
};

/** A text/select/textarea field. */
export const field: CSSProperties = {
  background: 'var(--bg)',
  border: '1px solid var(--border)',
  color: 'var(--fg)',
  borderRadius: 10,
  padding: '10px 14px',
  fontFamily: 'inherit',
  transition: 'border-color 0.15s ease, box-shadow 0.15s ease',
};

/** A pill, e.g. for a followed artist. */
export const chip: CSSProperties = {
  background: 'var(--accent-soft, rgba(29, 185, 163, 0.12))',
  border: '1px solid color-mix(in srgb, var(--accent) 30%, var(--border))',
  borderRadius: 999,
  padding: '6px 14px',
  fontSize: 13.5,
  fontWeight: 600,
};

/** A row in a list. */
export const listRow: CSSProperties = {
  padding: '8px 0',
  borderBottom: '1px solid var(--border)',
};
