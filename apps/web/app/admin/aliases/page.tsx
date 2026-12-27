'use client';

/**
 * /admin/aliases — alternate names for an artist, used by search.
 * Reads/writes /artists/resolve and /admin/artists/:id/aliases.
 */
import { useEffect, useRef, useState } from 'react';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { AdminGate, AdminSection, EmptyState, btnGhost, input, muted } from '../admin-ui';

interface Alias { id: string; alias: string; normalized: string }
interface Artist { id: string; name: string; slug: string }

export default function AdminAliasesPage() {
  const { t: tr } = useLocale();
  const { canRead, canWrite } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('tracks');
  const writable = canWrite('tracks');
  const [artistName, setArtistName] = useState('');
  const [artist, setArtist] = useState<Artist | null>(null);
  const artistRef = useRef<Artist | null>(null);
  const [aliases, setAliases] = useState<Alias[]>([]);
  const [newAlias, setNewAlias] = useState('');
  const [msg, setMsg] = useState('');
  const [tone, setTone] = useState<'ok' | 'error'>('ok');
  const [busy, setBusy] = useState<'' | 'resolve' | 'add' | 'remove'>('');

  function notify(text: string, nextTone: 'ok' | 'error') {
    setMsg(text);
    setTone(nextTone);
  }

  useEffect(() => {
    let slug = '';
    try {
      slug = new URLSearchParams(window.location.search).get('artist') ?? '';
    } catch {
      /* ignore */
    }
    if (!slug) return;
    void (async () => {
      setBusy('resolve');
      const out = await adminRequest<{ artist?: Artist; aliases?: Alias[] }>(`/artists/${encodeURIComponent(slug)}/aliases`);
      setBusy('');
      if (out.ok && out.data?.artist) {
        artistRef.current = out.data.artist;
        setArtist(out.data.artist);
        setArtistName(out.data.artist.name);
        setAliases(out.data.aliases ?? []);
      } else {
        notify(out.error ?? tr('adminAliasesNotFound'), 'error');
      }
    })();
    // Once on mount, from the link on /admin/artists.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadAliases(a: Artist): Promise<boolean> {
    const out = await adminRequest<{ aliases: Alias[] }>(`/artists/${encodeURIComponent(a.slug)}/aliases`);
    if (out.ok && out.data) {
      // Drop a late response for an artist the operator already navigated away from.
      if (artistRef.current && artistRef.current.id !== a.id) return false;
      setAliases(out.data.aliases);
      return true;
    }
    notify(out.error ?? tr('error'), 'error');
    return false;
  }

  async function resolve() {
    if (busy) return;
    const name = artistName.trim();
    if (!name) return;
    setMsg('');
    setBusy('resolve');
    const out = await adminRequest<{ canonical: Artist }>(`/artists/resolve?name=${encodeURIComponent(name)}`);
    if (!out.ok || !out.data?.canonical) {
      setBusy('');
      artistRef.current = null;
      setArtist(null);
      setAliases([]);
      notify(out.error || tr('adminAliasesNotFound'), 'error');
      return;
    }
    artistRef.current = out.data.canonical;
    setArtist(out.data.canonical);
    setAliases([]);
    // Keep the form busy until the alias list for the newly resolved artist has
    // arrived, so a second search cannot interleave with the first one's fetch.
    await loadAliases(out.data.canonical);
    setBusy('');
  }

  async function add() {
    if (busy || !artist || !newAlias.trim()) return;
    setBusy('add');
    setMsg('');
    const out = await adminRequest(`/admin/artists/${artist.id}/aliases`, { method: 'POST', body: { alias: newAlias.trim() } });
    if (!out.ok) { setBusy(''); notify(out.error || tr('adminAliasesAddFailed'), 'error'); return; }
    setNewAlias('');
    await loadAliases(artist);
    setBusy('');
    notify(tr('adminAliasesAdded'), 'ok');
  }

  async function remove(a: Alias) {
    if (busy || !artist) return;
    if (!(await confirm(tr('adminAliasesRemoveConfirm', { alias: a.alias, name: artist.name })))) return;
    setBusy('remove');
    setMsg('');
    const out = await adminRequest(`/admin/artists/${artist.id}/aliases/${a.id}`, { method: 'DELETE' });
    if (!out.ok) { setBusy(''); notify(out.error || tr('adminAliasesRemoveFailed'), 'error'); return; }
    await loadAliases(artist);
    setBusy('');
    notify(tr('adminAliasesRemoved'), 'ok');
  }

  return (
    <AdminGate allow={allowed}>
      {dialog}
      <div style={{ maxWidth: 760, padding: '8px 0 40px' }}>
        <AdminSection title={tr('adminAliasesTitle')}>
          <p style={{ ...muted, marginTop: 0 }}>{tr('adminAliasesDesc')}</p>
          <form
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
            onSubmit={(e) => { e.preventDefault(); void resolve(); }}
          >
            <input
              name="artistName"
              value={artistName}
              onChange={(e) => setArtistName(e.target.value)}
              placeholder={tr('adminAliasesArtistPlaceholder')}
              aria-label={tr('adminAliasesArtistPlaceholder')}
              style={{ ...input, flex: 1 }}
              required
            />
            <button type="submit" style={btnGhost} disabled={busy === 'resolve'}>
              {busy === 'resolve' ? '…' : tr('adminAliasesResolve')}
            </button>
          </form>
          {msg && (
            <p role={tone === 'error' ? 'alert' : 'status'} style={{ marginTop: 10, color: tone === 'error' ? 'var(--danger-fg)' : 'var(--accent-text)' }}>
              {msg}
            </p>
          )}
        </AdminSection>
        {artist && (
          <AdminSection title={tr('adminAliasesOtherTitle', { name: artist.name })}>
            {writable && (
              <form
                style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}
                onSubmit={(e) => { e.preventDefault(); void add(); }}
              >
                <input
                  name="newAlias"
                  value={newAlias}
                  onChange={(e) => setNewAlias(e.target.value)}
                  placeholder={tr('adminAliasesNewPlaceholder')}
                  aria-label={tr('adminAliasesNewPlaceholder')}
                  style={{ ...input, flex: 1 }}
                />
                <button type="submit" style={btnGhost} disabled={busy !== '' || !newAlias.trim()}>
                  {busy === 'add' ? '…' : tr('add')}
                </button>
              </form>
            )}
            {aliases.length === 0 ? <EmptyState title={tr('adminAliasesEmpty')} /> : (
              <ul style={{ paddingInlineStart: 18, lineHeight: 2 }}>
                {aliases.map((a) => (
                  <li key={a.id}>
                    {a.alias} <span style={muted}>({a.normalized})</span>{' '}
                    {writable && (
                      <button
                        type="button"
                        onClick={() => void remove(a)}
                        style={btnGhost}
                        disabled={busy !== ''}
                        aria-label={`${tr('deleteAction')}: ${a.alias}`}
                      >
                        {busy === 'remove' ? '…' : tr('deleteAction')}
                      </button>
                    )}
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
