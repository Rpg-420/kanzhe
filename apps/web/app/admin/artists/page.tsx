'use client';

/**
 * /admin/artists — browse, search, edit metadata and merge duplicate artists.
 */
import { useEffect, useState } from 'react';
import Image from 'next/image';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import {
  AdminGate,
  AdminLoading,
  AdminSection,
  btn,
  btnGhost,
  input,
  muted,
  row,
  table,
  td,
  th,
} from '../admin-ui';
import type { ArtistRow } from '../types';

export default function AdminArtistsPage() {
  const { t: tr, num } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const allowed = canRead('tracks');
  const canEdit = canWrite('tracks');

  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<ArtistRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [editingArtist, setEditingArtist] = useState<ArtistRow | null>(null);
  const [editName, setEditName] = useState('');
  const [editAvatar, setEditAvatar] = useState('');
  const [editBio, setEditBio] = useState('');
  const [editBanner, setEditBanner] = useState('');
  const [editVerified, setEditVerified] = useState(false);
  const [enriching, setEnriching] = useState(false);

  // Merge state
  const [sourceId, setSourceId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [mergeLoading, setMergeLoading] = useState(false);

  const artists = useResource<{ artists?: ArtistRow[]; total?: number }>(
    allowed ? `/artists?limit=50${query.trim() ? `&q=${encodeURIComponent(query.trim())}` : ''}` : null,
  );

  useEffect(() => {
    if (!artists.data) return;
    setRows(artists.data.artists ?? []);
    setTotal(typeof artists.data.total === 'number' ? artists.data.total : null);
  }, [artists.data]);

  const handleSearch = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    artists.retry();
  };

  const startEdit = (artist: ArtistRow) => {
    setEditingArtist(artist);
    setEditName(artist.name);
    setEditAvatar(artist.avatarUrl ?? '');
    setEditBio(artist.bio ?? '');
    setEditBanner(artist.bannerUrl ?? '');
    setEditVerified(Boolean(artist.verified));
  };

  const cancelEdit = () => {
    setEditingArtist(null);
    setEditName('');
    setEditAvatar('');
    setEditBio('');
    setEditBanner('');
    setEditVerified(false);
  };

  const saveEdit = async () => {
    if (!editingArtist) return;
    setBusy(editingArtist.id);
    const res = await adminRequest<{ artist?: ArtistRow }>(`/admin/artists/${editingArtist.id}`, {
      method: 'PATCH',
      body: {
        name: editName.trim(),
        avatarUrl: editAvatar.trim() || null,
        bio: editBio.trim() || null,
        bannerUrl: editBanner.trim() || null,
        verified: editVerified,
      },
    });
    setBusy('');
    if (res.ok) {
      setMsg(`${tr('save')} ✓`);
      cancelEdit();
      artists.retry();
    } else {
      setMsg(res.error ?? tr('error'));
    }
  };

  const handleMerge = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanSource = sourceId.trim();
    const cleanTarget = targetId.trim();
    if (!cleanSource || !cleanTarget || cleanSource === cleanTarget) {
      setMsg(tr('error'));
      return;
    }

    if (!confirm(tr('mergeArtistConfirm', { source: cleanSource, target: cleanTarget }))) {
      return;
    }

    setMergeLoading(true);
    setMsg('');
    const res = await adminRequest<{ ok?: boolean; merged?: { source: string; target: string } }>('/admin/artists/merge', {
      method: 'POST',
      body: { sourceArtistId: cleanSource, targetArtistId: cleanTarget },
    });
    setMergeLoading(false);
    if (res.ok) {
      setMsg(`${tr('mergeArtists')} ✓: ${res.data?.merged?.source} ➔ ${res.data?.merged?.target}`);
      setSourceId('');
      setTargetId('');
      artists.retry();
    } else {
      setMsg(res.error ?? tr('error'));
    }
  };

  const runBatchEnrich = async () => {
    setEnriching(true);
    setMsg('');
    const out = await adminRequest<{ scanned?: number; updated?: number }>('/admin/metadata/enrich-batch', { method: 'POST' });
    setEnriching(false);
    if (out.ok && out.data) {
      setMsg(`تغنی متادیتا انجام شد: ${num(out.data.updated ?? 0)} از ${num(out.data.scanned ?? 0)} قطعه تکمیل شد ✓`);
    } else {
      setMsg(out.error ?? tr('error'));
    }
  };

  return (
    <AdminGate allow={allowed}>
      {/* Search & Listing */}
      <AdminSection
        title={tr('adminNavArtists')}
        actions={
          <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            {canEdit && (
              <button type="button" style={btnGhost} disabled={enriching} onClick={() => void runBatchEnrich()}>
                {enriching ? tr('loading') : '✨ تکمیل خودکار متادیتای خالی'}
              </button>
            )}
            {total !== null && <span style={muted}>{num(total)}</span>}
          </span>
        }
      >
        <form onSubmit={handleSearch} style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr('fieldArtist')}
            aria-label={tr('fieldArtist')}
            style={input}
          />
          <button style={btn}>{tr('findAction')}</button>
        </form>

        {/* Inline Editor Modal/Box */}
        {editingArtist && (
          <div style={{ background: 'var(--card)', border: '1px solid var(--accent)', borderRadius: 10, padding: 14, marginBottom: 14 }}>
            <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>{tr('editArtist')}: {editingArtist.name}</h3>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8, marginBottom: 10 }}>
              <input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                placeholder={tr('fieldArtist')}
                aria-label={tr('fieldArtist')}
                style={input}
              />
              <input
                value={editAvatar}
                onChange={(e) => setEditAvatar(e.target.value)}
                placeholder={tr('avatarUrl')}
                aria-label={tr('avatarUrl')}
                dir="ltr"
                style={input}
              />
              <input
                value={editBanner}
                onChange={(e) => setEditBanner(e.target.value)}
                placeholder="آدرس بنر عریض هنرمند (https://...)"
                dir="ltr"
                style={input}
              />
            </div>
            <textarea
              value={editBio}
              onChange={(e) => setEditBio(e.target.value)}
              placeholder="بیوگرافی کوتاه هنرمند..."
              rows={2}
              style={{ ...input, width: '100%', marginBottom: 10 }}
            />
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginBottom: 12 }}>
              <input
                type="checkbox"
                checked={editVerified}
                onChange={(e) => setEditVerified(e.target.checked)}
              />
              نشان هنرمند تاییدشده (Verified Badge)
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button style={btn} disabled={busy === editingArtist.id} onClick={saveEdit}>
                {busy === editingArtist.id ? '…' : tr('save')}
              </button>
              <button style={btnGhost} onClick={cancelEdit}>
                {tr('cancel')}
              </button>
              <input
                value={editBanner}
                onChange={(e) => setEditBanner(e.target.value)}
                placeholder="آدرس بنر عریض هنرمند (https://...)"
                dir="ltr"
                style={input}
              />
            </div>
            <textarea
              value={editBio}
              onChange={(e) => setEditBio(e.target.value)}
              placeholder="بیوگرافی کوتاه هنرمند..."
              rows={2}
              style={{ ...input, width: '100%', marginBottom: 10 }}
            />
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginBottom: 12 }}>
              <input
                type="checkbox"
                checked={editVerified}
                onChange={(e) => setEditVerified(e.target.checked)}
              />
              نشان هنرمند تاییدشده (Verified Badge)
            </label>
          </div>
        )}

        <AdminLoading status={artists.status} hasData={rows.length > 0} />
        {artists.status === 'error' && (
          <ResourceMessage status={artists.status} error={artists.error} retry={artists.retry} />
        )}

        {rows.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table style={table}>
              <thead>
                <tr>
                  <th style={th}>{tr('avatarUrl')}</th>
                  <th style={th}>{tr('fieldArtist')}</th>
                  <th style={th}>Slug</th>
                  <th style={th}>{tr('colItems')}</th>
                  <th style={th}>ID</th>
                  {canEdit && <th style={th}>{tr('edit')}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id} style={row}>
                    <td style={td}>
                      <Image
                        src={a.avatarUrl ?? '/icon.svg'}
                        alt=""
                        width={32}
                        height={32}
                        unoptimized
                        style={{ borderRadius: 6, objectFit: 'cover', background: 'var(--border)' }}
                      />
                    </td>
                    <td style={{ ...td, fontWeight: 600 }}>{a.name}</td>
                    <td style={{ ...td, color: 'var(--muted)', fontSize: 13 }} dir="ltr">{a.slug}</td>
                    <td style={td}>{num(a._count?.tracks ?? 0)}</td>
                    <td style={{ ...td, fontSize: 12, fontFamily: 'monospace' }} dir="ltr">
                      <button
                        style={{ ...btnGhost, padding: '2px 6px', fontSize: 11 }}
                        title="Copy ID"
                        onClick={() => {
                          void navigator.clipboard.writeText(a.id);
                          setMsg(`Copied: ${a.id}`);
                        }}
                      >
                        {a.id.slice(0, 8)}…
                      </button>
                    </td>
                    {canEdit && (
                      <td style={td}>
                        <button style={btnGhost} onClick={() => startEdit(a)}>
                          {tr('edit')}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {artists.status === 'ok' && rows.length === 0 && (
          <p style={muted}>{tr('noResults')}</p>
        )}
      </AdminSection>

      {/* Merge Artists Section */}
      {canEdit && (
        <AdminSection title={tr('mergeArtists')}>
          <form onSubmit={handleMerge} style={{ display: 'grid', gap: 10, maxWidth: 520 }}>
            <input
              value={sourceId}
              onChange={(e) => setSourceId(e.target.value)}
              placeholder={tr('sourceArtist')}
              aria-label={tr('sourceArtist')}
              dir="ltr"
              style={input}
              required
            />
            <input
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              placeholder={tr('targetArtist')}
              aria-label={tr('targetArtist')}
              dir="ltr"
              style={input}
              required
            />
            <button
              style={{ ...btnGhost, color: 'var(--danger-fg)', borderColor: 'var(--danger)', justifySelf: 'start' }}
              disabled={mergeLoading || !sourceId.trim() || !targetId.trim()}
            >
              {mergeLoading ? '…' : tr('mergeArtists')}
            </button>
          </form>
        </AdminSection>
      )}
    </AdminGate>
  );
}
