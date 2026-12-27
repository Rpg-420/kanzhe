'use client';

/**
 * Admin presentation kit: the shared styles, the section card, the permission
 * gate and the one generic POST form. Everything here is layout only — the
 * visual design is unchanged from the single-page panel.
 */
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import {
  btnSolid,
  btnGhost as btnGhostToken,
  field,
  headerRow as headerRowToken,
  pageWrap,
  sectionTitle,
  surface,
} from '@kanzhe/ui';
import { useLocale } from '../i18n';
import type { ResourceStatus } from '../use-resource';
import { useAdmin } from './admin-context';
import { adminRequest } from './admin-fetch';

/* ── styles ─────────────────────────────────────────────────────────────── */

// The shell owns width and padding now (`.adm-content`), so a page only stacks.
export const wrap: React.CSSProperties = { ...pageWrap, maxWidth: 'none', padding: 0 };
export const headerRow: React.CSSProperties = { ...headerRowToken, marginBottom: 22 };
// Kept for screens that still place a card inline; AdminSection itself now lets
// `.adm-card` in admin.css own the whole look (layer, radius, shadow, motion).
export const card: React.CSSProperties = { ...surface, borderRadius: 18, padding: '20px 22px', marginBottom: 16 };
export const h2: React.CSSProperties = { ...sectionTitle, fontSize: 17 };
export const h3: React.CSSProperties = { fontSize: 13, margin: '20px 0 10px', color: 'var(--muted)', fontWeight: 700 };
// The primary action in the panel is a quiet accent tint: walls of solid accent
// buttons (one per row, one per form) shouted louder than the data. Solid accent
// stays available through `.adm-btn[data-variant='primary']` when truly needed.
export const btn: React.CSSProperties = {
  ...btnSolid,
  background: 'color-mix(in srgb, var(--accent) 16%, transparent)',
  color: 'var(--accent-text, var(--accent))',
  border: '1px solid color-mix(in srgb, var(--accent) 45%, var(--border))',
  borderRadius: 12,
  minHeight: 40,
  padding: '10px 16px',
  fontWeight: 650,
};
export const btnGhost: React.CSSProperties = {
  ...btnGhostToken,
  borderRadius: 12,
  minHeight: 38,
  padding: '9px 14px',
  fontWeight: 600,
};
export const input: React.CSSProperties = {
  ...field,
  width: '100%',
  minHeight: 44,
  borderRadius: 12,
  padding: '10px 13px',
  background: 'color-mix(in srgb, var(--bg) 82%, var(--card))',
};
export const msgStyle: React.CSSProperties = { color: 'var(--accent-text, var(--accent))', background: 'var(--accent-soft)', border: '1px solid color-mix(in srgb, var(--accent) 35%, var(--border))', borderRadius: 12, padding: '10px 14px', fontWeight: 600 };
export const table: React.CSSProperties = { width: '100%', borderCollapse: 'separate', borderSpacing: 0, fontSize: 13 };
export const th: React.CSSProperties = {
  textAlign: 'start', color: 'var(--muted)', padding: '12px 14px', fontWeight: 700, fontSize: 11,
  borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap',
  position: 'sticky', top: 0, zIndex: 1,
  background: 'color-mix(in srgb, var(--card) 90%, var(--bg))',
};
export const td: React.CSSProperties = {
  padding: '12px 14px', textAlign: 'start', verticalAlign: 'middle',
  borderBottom: '1px solid color-mix(in srgb, var(--border) 55%, transparent)',
};
export const cellSelect: React.CSSProperties = { background: 'color-mix(in srgb, var(--bg) 82%, var(--card))', border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 10, padding: '5px 9px', fontFamily: 'inherit', fontSize: 12.5 };
// Wraps: on a phone the text and its buttons no longer fit on one line, and a
// row that refuses to wrap pushes the whole page sideways.
export const row: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', justifyContent: 'space-between', padding: '12px 0' };
export const formGrid: React.CSSProperties = { display: 'grid', gap: 12 };
export const statGrid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 14 };
export const statCard: React.CSSProperties = {
  background: 'linear-gradient(140deg, color-mix(in srgb, var(--accent) 6%, var(--card)), var(--card) 58%)',
  border: '1px solid color-mix(in srgb, var(--border) 88%, transparent)',
  borderRadius: 16,
  padding: '16px 18px',
  boxShadow: 'inset 0 1px 0 color-mix(in srgb, var(--fg) 5%, transparent), 0 18px 40px -28px color-mix(in srgb, var(--fg) 24%, transparent)',
};
export const statValue: React.CSSProperties = { fontSize: 26, fontWeight: 800, marginTop: 4, letterSpacing: '-0.01em', fontVariantNumeric: 'tabular-nums' };
export const chart: React.CSSProperties = { display: 'flex', alignItems: 'flex-end', gap: 8, height: 132, paddingTop: 8 };
export const barCol: React.CSSProperties = { flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', height: '100%', gap: 4, minWidth: 0 };
export const bar: React.CSSProperties = { width: '100%', maxWidth: 28, background: 'linear-gradient(180deg, color-mix(in srgb, var(--accent) 86%, var(--fg)), var(--accent))', borderRadius: 6, minHeight: 2 };
export const barLabel: React.CSSProperties = { fontSize: 11.5, color: 'var(--muted)', whiteSpace: 'nowrap' };
export const attentionLink: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '12px 14px', border: '1px solid color-mix(in srgb, var(--border) 80%, transparent)', borderRadius: 12, background: 'color-mix(in srgb, var(--fg) 2.5%, transparent)', color: 'var(--fg)', textDecoration: 'none' };
export const muted: React.CSSProperties = { color: 'var(--muted)', fontSize: 12 };
/** Visually hidden table caption: names a table for assistive tech. */
export const srOnly: React.CSSProperties = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0, 0, 0, 0)', whiteSpace: 'nowrap', border: 0 };

/* ── components ─────────────────────────────────────────────────────────── */

/** A card with the panel's standard heading row. */
export function AdminSection({ id, title, actions, children }: {
  id?: string;
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section id={id} className="adm-card">
      <div className="adm-card-head">
        <h2 className="adm-card-title">{title}</h2>
        {actions && <div className="adm-card-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/**
 * What a route renders when the caller lacks the permission to read it. The
 * route still exists (the URL is shareable); the API would answer 403 anyway.
 */
export function AdminGate({ allow, children }: { allow: boolean; children: ReactNode }) {
  const { t } = useLocale();
  if (!allow) return <p role="alert" style={{ ...muted, fontSize: 13 }}>{t('errForbidden')}</p>;
  return <>{children}</>;
}

/** The quiet first-paint state; failure states go through `ResourceMessage`. */
export function AdminLoading({ status, hasData = false }: { status: ResourceStatus; hasData?: boolean }) {
  const { t } = useLocale();
  // A refresh after an action keeps the table on screen; only the first read
  // has nothing to show yet.
  if (hasData) return null;
  if (status !== 'loading' && status !== 'idle') return null;
  return (
    <div aria-busy="true" style={{ display: 'grid', gap: 12, marginBottom: 14 }}>
      <span style={srOnly}>{t('loading')}</span>
      <div className="adm-skeleton" style={{ height: 20, width: '32%' }} />
      <div className="adm-kpis" style={{ marginBottom: 0 }}>
        {[0, 1, 2, 3].map((i) => <div key={i} className="adm-skeleton" style={{ height: 86, borderRadius: 16 }} />)}
      </div>
      <div className="adm-skeleton" style={{ height: 150, borderRadius: 18 }} />
    </div>
  );
}

/**
 * The generic POST form the ingest panel used. Module scope on purpose: nested
 * in a page it became a new component type on every render, remounting (and
 * dropping focus from) its inputs whenever any panel state changed.
 */
export function AdminPostForm({ path, fields, label }: {
  path: string;
  fields: Array<{ name: string; ph: string; type?: string }>;
  label: string;
}) {
  const { t: tr, num } = useLocale();
  const { setMsg } = useAdmin();
  const [busy, setBusy] = useState(false);
  return (
    <form onSubmit={async (e) => {
      e.preventDefault();
      if (busy) return;
      const form = e.currentTarget;
      const body = Object.fromEntries(new FormData(form));
      setBusy(true);
      setMsg('');
      const res = await adminRequest<{ saved?: number }>(path, { method: 'POST', body });
      setBusy(false);
      const saved = res.ok ? res.data?.saved : undefined;
      setMsg(res.ok
        ? tr('msgFormOk', { label }) + (saved !== undefined ? tr('msgFormSaved', { n: num(saved) }) : '')
        : (res.error ?? tr('error')), res.ok ? 'ok' : 'error');
      if (res.ok) form.reset();
    }} style={formGrid}>
      <b style={{ fontSize: 13, color: 'var(--fg)' }}>{label}</b>
      {fields.map((f) => <input key={f.name} name={f.name} aria-label={f.ph} placeholder={f.ph} type={f.type ?? 'text'} required style={input} />)}
      <button type="submit" style={{ ...btn, justifySelf: 'start' }} disabled={busy} data-busy={busy}>{tr('runAction')}</button>
    </form>
  );
}

/**
 * In-page sub-header (the shell renders the route's h1). Used for a drill-down
 * whose subject is a row (e.g. one user) and needs its own title and actions.
 */
export function PageHeader({ title, description, actions }: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="adm-page-head">
      <div style={{ minWidth: 0 }}>
        <h2 className="adm-page-title">{title}</h2>
        {description && <p className="adm-page-desc">{description}</p>}
      </div>
      {actions && <div className="adm-page-actions">{actions}</div>}
    </div>
  );
}

/** A status pill. `tone` is the only thing that varies. */
export function Badge({ tone, title, children }: {
  tone?: 'ok' | 'warn' | 'bad';
  title?: string;
  children: ReactNode;
}) {
  return <span className="adm-badge" data-tone={tone} title={title}>{children}</span>;
}

/** Nothing to show yet — say what would fill it and offer the one action. */
export function EmptyState({ title, hint, action }: { title: ReactNode; hint?: ReactNode; action?: ReactNode }) {
  return (
    <div className="adm-empty">
      <strong>{title}</strong>
      {hint && <span>{hint}</span>}
      {action}
    </div>
  );
}

/** A single metric, optionally a link into the module that explains it. */
export function Kpi({ label, value, hint, tone, href }: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'ok' | 'warn' | 'bad';
  href?: string;
}) {
  const inner = (
    <>
      <span className="adm-kpi-label">{label}</span>
      <span className="adm-kpi-value">{value}</span>
      {hint && <span className="adm-kpi-hint">{hint}</span>}
    </>
  );
  if (href) return <Link className="adm-kpi" data-tone={tone} href={href}>{inner}</Link>;
  return <div className="adm-kpi" data-tone={tone}>{inner}</div>;
}
