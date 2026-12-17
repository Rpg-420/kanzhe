/** Shared styling for the karaoke page and its extracted child sections. */
import {
  btnSolid,
  btnGhost as btnGhostToken,
  field,
  headerRow as headerRowToken,
  mutedText,
  pageWrap,
  sectionTitle,
  surface,
} from '@jamiomusic/ui';

export const wrap: React.CSSProperties = { ...pageWrap, padding: '36px 20px 90px' };
export const headerRow: React.CSSProperties = { ...headerRowToken, alignItems: 'flex-start', gap: 12, marginBottom: 18 };
export const card: React.CSSProperties = { ...surface, marginBottom: 14 };
export const h2: React.CSSProperties = { ...sectionTitle, fontSize: 16, margin: '0 0 10px' };
export const rowBetween: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 };
export const label: React.CSSProperties = { display: 'block', fontWeight: 700, marginBottom: 6 };
export const select: React.CSSProperties = { ...field, width: '100%', padding: '8px 10px' };
export const input: React.CSSProperties = { ...select, marginTop: 8 };
export const muted: React.CSSProperties = { ...mutedText, margin: '10px 0 0' };
export const errorStyle: React.CSSProperties = { color: 'var(--danger-fg)', margin: '10px 0 0' };
export const btn: React.CSSProperties = { ...btnSolid, padding: '8px 14px' };
export const btnGhost: React.CSSProperties = { ...btnGhostToken, padding: '7px 12px' };
export const btnDanger: React.CSSProperties = { ...btnGhost, borderColor: 'var(--danger)', color: 'var(--danger-fg)' };
export const linkBtn: React.CSSProperties = { background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontFamily: 'inherit', padding: 0 };
export const lyricBox: React.CSSProperties = { position: 'relative', maxHeight: 340, overflowY: 'auto', padding: '8px 4px', textAlign: 'center' };
export const lyricLine: React.CSSProperties = { padding: '7px 4px', transition: 'all .2s ease', lineHeight: 1.6 };
