'use client';

import { useState } from 'react';
import { useLocale } from '../i18n';
import { api } from '../api';

interface T { id: string; title: string; artistName: string; coverUrl: string | null; isFeatured: boolean; }

export default function TrackEditor({ t }: { t: T }) {
  const { t: tr } = useLocale();
  const [title, setTitle] = useState(t.title);
  const [cover, setCover] = useState(t.coverUrl ?? '');
  const [featured, setFeatured] = useState(t.isFeatured);
  const [saved, setSaved] = useState('');
  const [error, setError] = useState('');

  const patch = async (body: Record<string, unknown>) => api.post(`/admin/tracks/${t.id}`, body);

  return (
    <div style={{ display: 'grid', gap: 6, borderBottom: '1px solid var(--border)', paddingBottom: 8 }}>
      <b>{t.title} — {t.artistName}</b>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} aria-label={tr('fieldTitle')} style={input} />
        <input value={cover} onChange={(e) => setCover(e.target.value)} aria-label={tr('fieldCover')} placeholder={tr('fieldCover')} dir="ltr" style={{ ...input, flex: 2 }} />
        <button style={btn} onClick={async () => {
          const res = await patch({ title, coverUrl: cover, isFeatured: featured });
          setError(res.ok ? '' : (res.error ?? tr('error')));
          setSaved(res.ok ? `${tr('save')} ✓` : '');
        }}>{tr('save')}</button>
        <button style={btnGhost} onClick={async () => {
          const res = await patch({ isFeatured: !featured });
          if (res.ok) {
            setFeatured(!featured);
            setError('');
            setSaved(featured ? tr('unfeaturedState') : tr('featuredState'));
          } else {
            setSaved('');
            setError(res.error ?? tr('error'));
          }
        }}>{featured ? tr('unfeatureAction') : tr('featureAction')}</button>
        <button style={{ ...btnGhost, color: '#e05565' }} onClick={async () => {
          if (!confirm(tr('quarantineConfirm', { title: t.title }))) return;
          const res = await api.post(`/admin/tracks/${t.id}/delete`);
          setError(res.ok ? '' : (res.error ?? tr('error')));
          setSaved(res.ok ? tr('quarantined') : '');
        }}>{tr('deleteAction')}</button>
        {saved && <span role="status" style={{ color: 'var(--accent)', alignSelf: 'center' }}>{saved}</span>}
        {error && <span role="alert" style={{ color: '#e05565', alignSelf: 'center' }} dir="auto">{error}</span>}
      </div>
    </div>
  );
}

const input: React.CSSProperties = { background: 'var(--bg)', border: '1px solid var(--border)', color: 'var(--fg)', borderRadius: 8, padding: '6px 10px', flex: 1, fontFamily: 'inherit' };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '6px 14px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '5px 10px', cursor: 'pointer', fontFamily: 'inherit' };
