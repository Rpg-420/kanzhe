'use client';

/**
 * /admin/artists — browse, search, edit metadata and merge duplicate artists.
 */
import { useEffect, useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useConfirm } from '../../components/confirm-dialog';
import { useLocale } from '../../i18n';
import { IconSparkles } from '../../components/Icons';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminDownload, adminRequest } from '../admin-fetch';
import ContentNotes from '../ContentNotes';
import {
  AdminGate,
  AdminLoading,
  AdminSection,
  btn,
  btnGhost,
  input,
  muted,
  srOnly,
  table,
  td,
  th,
} from '../admin-ui';
import type { ArtistRow } from '../types';

const ARTIST_PAGE = 100;

export default function AdminArtistsPage() {
  const { t: tr, num } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('tracks');
  const canEdit = canWrite('tracks');

  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [rows, setRows] = useState<ArtistRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [editingArtist, setEditingArtist] = useState<ArtistRow | null>(null);
  const [editName, setEditName] = useState('');
  const [editAvatar, setEditAvatar] = useState('');
  const [editBio, setEditBio] = useState('');
  const [editBanner, setEditBanner] = useState('');
  const [editVerified, setEditVerified] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [crawling, setCrawling] = useState(false);

  // Merge state
  const [sourceId, setSourceId] = useState('');
  const [targetId, setTargetId] = useState('');
  const [mergeLoading, setMergeLoading] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setAppliedQuery(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const artists = useResource<{ artists?: ArtistRow[]; total?: number }>(
    allowed ? `/admin/artists?limit=${ARTIST_PAGE}${appliedQuery ? `&q=${encodeURIComponent(appliedQuery)}` : ''}` : null,
  );

  useEffect(() => {
    if (!artists.data) return;
    setRows(artists.data.artists ?? []);
    setTotal(typeof artists.data.total === 'number' ? artists.data.total : null);
  }, [artists.data]);

  const handleSearch = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const next = query.trim();
    if (next === appliedQuery) artists.retry();
    else setAppliedQuery(next);
  };

  async function loadMore() {
    if (loadingMore) return;
    setLoadingMore(true);
    const params = new URLSearchParams({ limit: String(ARTIST_PAGE), offset: String(rows.length) });
    if (appliedQuery) params.set('q', appliedQuery);
    const out = await adminRequest<{ artists?: ArtistRow[]; total?: number }>(`/admin/artists?${params.toString()}`);
    setLoadingMore(false);
    if (!out.ok || !out.data) {
      setMsg(out.error ?? tr('error'), 'error');
      return;
    }
    setRows((prev) => [...prev, ...(out.data?.artists ?? [])]);
    if (typeof out.data.total === 'number') setTotal(out.data.total);
  }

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
      setMsg(tr('adminSavedChanges'));
      cancelEdit();
      artists.retry();
    } else {
      setMsg(res.error ?? tr('error'), 'error');
    }
  };

  const exportCsv = () => {
    const qs = appliedQuery ? '?q=' + encodeURIComponent(appliedQuery) : '';
    void adminDownload(`/admin/artists/export${qs}`, `kanzhe-artists-${new Date().toISOString().slice(0, 10)}.csv`)
      .then((ok) => { if (!ok) setMsg(tr('msgExportFailed'), 'error'); });
  };

  const crawlDiscography = async () => {
    if (!editingArtist || crawling) return;
    if (!(await confirm(tr('adminArtistCrawlConfirm', { name: editingArtist.name })))) return;
    setCrawling(true);
    setMsg('');
    const res = await adminRequest<{ imported?: number; skipped?: number }>('/discover/import-artist', {
      method: 'POST',
      body: { artist: editingArtist.name, albumLimit: 3, songLimit: 8 },
    });
    setCrawling(false);
    if (res.ok && res.data) {
      setMsg(tr('adminArtistCrawlDone', {
        imported: num(res.data.imported ?? 0),
        skipped: num(res.data.skipped ?? 0),
      }));
      artists.retry();
    } else {
      setMsg(res.error ?? tr('adminArtistCrawlFailed'), 'error');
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

    const sourceLabel = rows.find((r) => r.id === cleanSource)?.name ?? cleanSource;
    const targetLabel = rows.find((r) => r.id === cleanTarget)?.name ?? cleanTarget;
    if (!(await confirm(tr('mergeArtistConfirm', { source: sourceLabel, target: targetLabel })))) {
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
      setMsg(`${tr('mergeArtists')}: ${res.data?.merged?.source} ← ${res.data?.merged?.target}`);
      setSourceId('');
      setTargetId('');
      artists.retry();
    } else {
      setMsg(res.error ?? tr('error'), 'error');
    }
  };

  const runBatchEnrich = async () => {
    setEnriching(true);
    setMsg('');
    const out = await adminRequest<{ scanned?: number; updated?: number }>('/admin/metadata/enrich-batch', { method: 'POST' });
    setEnriching(false);
    if (out.ok && out.data) {
      setMsg(tr('adminArtistEnriched', { updated: num(out.data.updated ?? 0), scanned: num(out.data.scanned ?? 0) }));
    } else {
      setMsg(out.error ?? tr('error'), 'error');
    }
  };

  return (
    <AdminGate allow={allowed}>
      {dialog}
      {/* Search & Listing */}
      <AdminSection
        title={tr('adminNavArtists')}
        actions={
          <span style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
            <button type="button" style={btnGhost} onClick={exportCsv}>{tr('exportCsv')}</button>
            {canEdit && (
              <button type="button" style={btnGhost} disabled={enriching} onClick={() => void runBatchEnrich()}>
                {enriching ? tr('loading') : (<><IconSparkles size={16} /> {tr('adminArtistEnrichAction')}</>)}
              </button>
            )}
            {total !== null && <span style={muted}>{num(total)}</span>}
          </span>
        }
      >
        <p style={{ ...muted, marginTop: 0 }}>{tr('adminArtistsScopeNote')}</p>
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
                placeholder={tr('adminArtistBannerPlaceholder')}
                aria-label={tr('adminArtistBannerPlaceholder')}
                dir="ltr"
                style={input}
              />
            </div>
            <textarea
              value={editBio}
              onChange={(e) => setEditBio(e.target.value)}
              placeholder={tr('adminArtistBioPlaceholder')}
              aria-label={tr('adminArtistBioPlaceholder')}
              rows={2}
              style={{ ...input, width: '100%', marginBottom: 10 }}
            />
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginBottom: 12 }}>
              <input
                type="checkbox"
                checked={editVerified}
                onChange={(e) => setEditVerified(e.target.checked)}
              />
              {tr('adminArtistVerifiedBadge')}
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button style={btn} disabled={busy === editingArtist.id} onClick={saveEdit}>
                {busy === editingArtist.id ? '…' : tr('save')}
              </button>
              <button style={btnGhost} onClick={cancelEdit}>
                {tr('cancel')}
              </button>
            </div>
            {canWrite('sources') && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 10 }}>
                <button
                  type="button"
                  style={{ ...btnGhost, minHeight: 44 }}
                  disabled={crawling}
                  onClick={() => void crawlDiscography()}
                >
                  {crawling ? tr('loading') : tr('adminArtistCrawlAction')}
                </button>
                <span style={{ ...muted, fontSize: 12 }}>{tr('adminArtistCrawlHint')}</span>
              </div>
            )}
            <div style={{ marginTop: 12 }}>
              <ContentNotes key={editingArtist.id} targetType="artist" targetId={editingArtist.id} defaultOpen />
            </div>
          </div>
        )}

        <AdminLoading status={artists.status} hasData={rows.length > 0} />
        <ResourceMessage status={artists.status} error={artists.error} retry={artists.retry} />

        {rows.length > 0 && (
          <div style={{ overflowX: 'auto' }}>
            <table style={table}>
              <caption style={srOnly}>{tr('adminNavArtists')}</caption>
              <thead>
                <tr>
                  <th scope="col" style={th}>{tr('avatarUrl')}</th>
                  <th scope="col" style={th}>{tr('fieldArtist')}</th>
                  <th scope="col" style={th}>{tr('adminSlug')}</th>
                  <th scope="col" style={th}>{tr('colItems')}</th>
                  <th scope="col" style={th}>{tr('adminArtistsAliasCount')}</th>
                  <th scope="col" style={th}>ID</th>
                  {canEdit && <th scope="col" style={th}>{tr('edit')}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => (
                  <tr key={a.id}>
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
                    <td style={td}>{num(a._count?.aliases ?? 0)}</td>
                    <td style={{ ...td, fontSize: 12, fontFamily: 'monospace' }} dir="ltr">
                      <button
                        style={{ ...btnGhost, padding: '2px 6px', fontSize: 11 }}
                        title={tr('adminCopyIdTitle')}
                        onClick={() => {
                          void navigator.clipboard.writeText(a.id);
                          setMsg(tr('adminCopiedId', { id: a.id }));
                        }}
                      >
                        {a.id.slice(0, 8)}…
                      </button>
                    </td>
                    {canEdit && (
                      <td style={td}>
                        <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                          <button type="button" style={btnGhost} onClick={() => startEdit(a)}>
                            {tr('edit')}
                          </button>
                          <button type="button" style={btnGhost} onClick={() => setSourceId(a.id)}>
                            {tr('adminArtistMergeSourcePick')}
                          </button>
                          <button type="button" style={btnGhost} onClick={() => setTargetId(a.id)}>
                            {tr('adminArtistMergeTargetPick')}
                          </button>
                          <Link
                            href={`/admin/aliases?artist=${encodeURIComponent(a.slug)}`}
                            style={{ ...btnGhost, textDecoration: 'none', display: 'inline-flex', alignItems: 'center' }}
                          >
                            {tr('adminArtistsAliasesAction')}
                          </Link>
                        </span>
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
        {rows.length > 0 && (total === null ? rows.length >= ARTIST_PAGE : rows.length < total) && (
          <div style={{ marginTop: 10 }}>
            <button type="button" style={btnGhost} disabled={loadingMore} onClick={() => void loadMore()}>
              {loadingMore ? tr('loading') : tr('loadMore')}
            </button>
          </div>
        )}
      </AdminSection>

      {/* Merge Artists Section */}
      {canEdit && (
        <AdminSection title={tr('mergeArtists')}>
          <p style={{ ...muted, marginTop: 0 }}>{tr('adminArtistMergeAliasesNote')}</p>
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
