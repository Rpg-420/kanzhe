'use client';
import { useState } from 'react';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminSection, btnGhost, muted } from '../admin-ui';

interface Alias { id: string; alias: string; normalized: string }
interface Artist { id: string; name: string; slug: string }
const input: React.CSSProperties = { padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'inherit' };

export default function AdminAliasesPage() {
  const { canRead, canWrite } = useAdmin();
  const allowed = canRead('tracks');
  const [artistName, setArtistName] = useState('');
  const [artist, setArtist] = useState<Artist | null>(null);
  const [aliases, setAliases] = useState<Alias[]>([]);
  const [newAlias, setNewAlias] = useState('');
  const [msg, setMsg] = useState('');
  async function loadAliases(a: Artist) {
    const out = await adminRequest<{ aliases: Alias[] }>(`/artists/${encodeURIComponent(a.slug)}/aliases`);
    if (out.ok && out.data) setAliases(out.data.aliases);
  }
  async function resolve() {
    setMsg('');
    const out = await adminRequest<{ canonical: Artist }>(`/artists/resolve?name=${encodeURIComponent(artistName.trim())}`);
    if (!out.ok || !out.data?.canonical) { setArtist(null); setAliases([]); setMsg(out.error || 'هنرمند پیدا نشد.'); return; }
    setArtist(out.data.canonical);
    await loadAliases(out.data.canonical);
  }
  async function add() {
    if (!artist || !newAlias.trim()) return;
    const out = await adminRequest(`/admin/artists/${artist.id}/aliases`, { method: 'POST', body: { alias: newAlias.trim() } });
    if (!out.ok) { setMsg(out.error || 'افزودن ناموفق بود.'); return; }
    setNewAlias(''); setMsg('نام جایگزین اضافه شد.'); await loadAliases(artist);
  }
  async function remove(id: string) {
    if (!artist) return;
    const out = await adminRequest(`/admin/artists/${artist.id}/aliases/${id}`, { method: 'DELETE' });
    if (!out.ok) { setMsg(out.error || 'حذف ناموفق بود.'); return; }
    setMsg('حذف شد.'); await loadAliases(artist);
  }
  return (
    <AdminGate allow={allowed}>
      <div style={{ maxWidth: 760, padding: '8px 0 40px' }}>
        <AdminSection title="نام‌های جایگزین هنرمند">
          <p style={muted}>نام کانونی یا یکی از نام‌های هنرمند را جست‌وجو کن، سپس نام‌های دیگر (فارسی/فینگلیش/عربی) را اضافه یا حذف کن.</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input value={artistName} onChange={(e) => setArtistName(e.target.value)} placeholder="نام هنرمند" style={{ ...input, flex: 1 }} />
            <button type="button" onClick={() => void resolve()} style={btnGhost}>پیدا کردن</button>
          </div>
          {msg && <p role="status" style={{ marginTop: 10 }}>{msg}</p>}
        </AdminSection>
        {artist && (
          <AdminSection title={`نام‌های دیگر ${artist.name}`}>
            {canWrite('tracks') && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
                <input value={newAlias} onChange={(e) => setNewAlias(e.target.value)} placeholder="نام جایگزین جدید" style={{ ...input, flex: 1 }} />
                <button type="button" onClick={() => void add()} style={btnGhost}>افزودن</button>
              </div>
            )}
            {aliases.length === 0 ? <p style={muted}>موردی ثبت نشده.</p> : (
              <ul style={{ paddingRight: 18, lineHeight: 2 }}>
                {aliases.map((a) => (
                  <li key={a.id}>{a.alias} <span style={muted}>({a.normalized})</span>{' '}
                    {canWrite('tracks') && <button type="button" onClick={() => void remove(a.id)} style={btnGhost}>حذف</button>}
                  </li>
                ))}
              </ul>
            )}
          </AdminSection>
        )}
      </div>
    </AdminGate>
  );
}
