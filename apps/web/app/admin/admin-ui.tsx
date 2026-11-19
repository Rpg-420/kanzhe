'use client';

/**
 * Admin presentation kit: the shared styles, the section card, the permission
 * gate and the one generic POST form. Everything here is layout only — the
 * visual design is unchanged from the single-page panel.
 */
import type { ReactNode } from 'react';
import { useLocale } from '../i18n';
import type { ResourceStatus } from '../use-resource';
import { useAdmin } from './admin-context';
import { adminRequest } from './admin-fetch';

/* ── styles ─────────────────────────────────────────────────────────────── */

export const wrap: React.CSSProperties = { maxWidth: 920, marginInline: 'auto', padding: '36px 20px' };
export const headerRow: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 };
export const card: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '16px 18px', marginBottom: 16 };
export const h2: React.CSSProperties = { fontSize: 17, margin: '0 0 10px' };
export const h3: React.CSSProperties = { fontSize: 14, margin: '18px 0 8px', color: 'var(--muted)', fontWeight: 600 };
export const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '8px 16px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
export const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 12px', cursor: 'pointer', fontFamily: 'inherit' };
export const input: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 8, padding: '8px 12px', fontFamily: 'inherit', width: '100%' };
export const msgStyle: React.CSSProperties = { color: 'var(--accent)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
export const table: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', fontSize: 13 };
export const th: React.CSSProperties = { textAlign: 'start', color: 'var(--muted)', padding: '6px 8px', borderBottom: '1px solid var(--border)' };
export const td: React.CSSProperties = { padding: '6px 8px', borderBottom: '1px solid var(--border)', textAlign: 'start' };
export const cellSelect: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 6, padding: '3px 6px', fontFamily: 'inherit', fontSize: 12 };
export const row: React.CSSProperties = { display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', padding: '8px 0' };
export const twoCols: React.CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 };
export const formGrid: React.CSSProperties = { display: 'grid', gap: 8 };
export const statGrid: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 10 };
export const statCard: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', borderRadius: 10, padding: '10px 12px' };
export const statValue: React.CSSProperties = { fontSize: 22, fontWeight: 700, marginTop: 2 };
export const chart: React.CSSProperties = { display: 'flex', alignItems: 'flex-end', gap: 6, height: 120, paddingTop: 8 };
export const barCol: React.CSSProperties = { flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', height: '100%', gap: 4, minWidth: 0 };
export const bar: React.CSSProperties = { width: '100%', maxWidth: 26, background: 'var(--accent)', borderRadius: 4, minHeight: 2 };
export const barLabel: React.CSSProperties = { fontSize: 9, color: 'var(--muted)', whiteSpace: 'nowrap' };
export const attentionLink: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '10px 12px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--card)', color: 'var(--fg)', textDecoration: 'none' };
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
    <section id={id} style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 12 }}>
        <h2 style={{ ...h2, margin: 0 }}>{title}</h2>
        {actions}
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
  return <p style={muted}>{t('loading')}</p>;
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
  return (
    <form onSubmit={async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.currentTarget));
      const res = await adminRequest<{ saved?: number }>(path, { method: 'POST', body });
      const saved = res.ok ? res.data?.saved : undefined;
      setMsg(res.ok
        ? tr('msgFormOk', { label }) + (saved !== undefined ? tr('msgFormSaved', { n: num(saved) }) : '')
        : (res.error ?? tr('error')));
    }} style={formGrid}>
      <b>{label}</b>
      {fields.map((f) => <input key={f.name} name={f.name} aria-label={f.ph} placeholder={f.ph} type={f.type ?? 'text'} required style={input} />)}
      <button style={btn}>{tr('runAction')}</button>
    </form>
  );
}
