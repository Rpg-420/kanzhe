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

/** Centered reading column for a whole page. */
export const pageWrap: CSSProperties = {
  maxWidth: 860,
  marginInline: 'auto',
  padding: '36px 20px 140px',
};

/** A raised panel. */
export const surface: CSSProperties = {
  background: 'var(--card)',
  border: '1px solid var(--border)',
  borderRadius: 12,
  padding: '16px 18px',
  marginBottom: 18,
};

/** Secondary/empty copy. */
export const mutedText: CSSProperties = { color: 'var(--muted)' };

/** A section heading inside a panel. */
export const sectionTitle: CSSProperties = { fontSize: 18, margin: '0 0 10px' };

/** Header row: title on one side, actions on the other. */
export const headerRow: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  marginBottom: 28,
};

/** The primary action. Dark label on the teal accent — WCAG-AA, unlike white. */
export const btnSolid: CSSProperties = {
  background: 'var(--accent)',
  color: 'var(--on-accent)',
  border: 'none',
  borderRadius: 8,
  padding: '9px 16px',
  fontWeight: 700,
  cursor: 'pointer',
  fontFamily: 'inherit',
};

/** A borderless-looking secondary action. */
export const btnGhost: CSSProperties = {
  background: 'transparent',
  color: 'var(--fg)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: '6px 12px',
  cursor: 'pointer',
  fontFamily: 'inherit',
};

/** A text/select/textarea field. */
export const field: CSSProperties = {
  background: 'var(--bg)',
  border: '1px solid var(--border)',
  color: 'var(--fg)',
  borderRadius: 8,
  padding: '9px 12px',
  fontFamily: 'inherit',
};

/** A pill, e.g. for a followed artist. */
export const chip: CSSProperties = {
  background: 'var(--bg)',
  border: '1px solid var(--border)',
  borderRadius: 999,
  padding: '4px 14px',
  fontSize: 14,
};

/** A row in a list. */
export const listRow: CSSProperties = {
  padding: '6px 0',
  borderBottom: '1px solid var(--border)',
};
