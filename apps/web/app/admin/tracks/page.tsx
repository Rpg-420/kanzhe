'use client';

/**
 * /admin/tracks - everything that changes the catalogue: create (URL / folder
 * import, generated playlists), edit, bulk edit/delete/export, and restore from
 * quarantine. Reads only `/admin/quarantine`; the edit search is a user-triggered
 * `/tracks?q=`.
 *
 * Bulk operations call the three routes in api/src/bulk.ts. Saved filters are a
 * pure browser preference kept in localStorage - never sent to the server, so a
 * stale filter in one browser cannot affect another operator's panel.
 */
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { LatestRequest, selectedResultIds } from '../request-state';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminDownload, adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminPostForm, AdminSection, btn, btnGhost, input, muted, row } from '../admin-ui';
import TrackEditor from '../TrackEditor';
import DesktopImport from '../../desktop-import';
import type { EditTrackRow, QuarantineRow } from '../types';

/** `/tracks` returns source/artistId/albumTitle/genre too. */
interface BulkTrackRow extends EditTrackRow {
  source?: string;
  genre?: string;
  artistId?: string | null;
  albumTitle?: string | null;
}

interface SavedFilters {
  source: string;
  genre: string;
  featured: 'all' | 'yes' | 'no';
}

const FILTER_KEY = 'jm_admin_track_filters';
const DEFAULT_FILTERS: SavedFilters = { source: '', genre: '', featured: 'all' };
const SEARCH_LIMIT = 200;
const VISIBLE_PAGE_SIZE = 25;

interface BulkDeleteResult {
  requiresApproval?: boolean;
  approvalId?: string;
  status?: string;
  requiresConfirmation?: boolean;
  confirmToken?: string;
  count?: number;
  deleted?: number;
}

interface EnrichData {
  found: boolean;
  release?: { title: string; artist: string; year: number | null };
  preview?: { releaseYear: number | null; coverUrl: string | null };
  applied?: boolean;
}

function EnrichPanel() {
  const { t: tr, num } = useLocale();
  const [trackId, setTrackId] = useState('');
  const [preview, setPreview] = useState<EnrichData | null>(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(apply: boolean) {
    if (!trackId.trim() || busy) return;
    setBusy(true);
    const res = await adminRequest<EnrichData>(`/admin/tracks/${encodeURIComponent(trackId.trim())}/enrich`, {
      method: 'POST', body: { apply },
    });
    setBusy(false);
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    setPreview(res.data);
    setMsg(apply
      ? tr('msgFlagUpdated', { key: 'MusicBrainz' })
      : res.data?.found ? tr('msgFormOk', { label: 'MusicBrainz' }) : tr('noResults'));
  }

  return (
    <div style={{ marginTop: 12 }}>
      <b style={{ fontSize: 12, color: 'var(--muted)' }}>{tr('adminMusicBrainz')}</b>
      <div className="adm-form-row" style={{ marginTop: 6, marginBottom: 0 }}>
        <input aria-label={tr('adminTrackId')} placeholder={tr('adminTrackId')} value={trackId}
          onChange={(e) => setTrackId(e.target.value)} style={input} dir="ltr" />
        <button type="button" style={btnGhost} disabled={busy} onClick={() => void run(false)}>{tr('adminPreview')}</button>
        <button type="button" style={btnGhost} disabled={busy || !preview?.found || preview?.applied === true}
          onClick={() => void run(true)}>{tr('save')}</button>
      </div>
      {preview?.found && (
        <p style={{ fontSize: 12, color: 'var(--muted)' }}>
          {preview.release?.title} · {preview.release?.artist} · {preview.preview?.releaseYear == null ? tr('dash') : num(preview.preview.releaseYear)}
        </p>
      )}
      {msg && <p style={{ fontSize: 12, color: 'var(--accent)' }}>{msg}</p>}
    </div>
  );
}

export default function TracksPage() {
  const { t: tr, num } = useLocale();
  const { canRead, canWrite, busy, setBusy, setMsg } = useAdmin();
  const canEdit = canWrite('tracks');
  const canIngest = canWrite('ingest');
  const allowed = canRead('tracks') || canEdit || canIngest;
  const quarantine = useResource<{ items?: QuarantineRow[] }>(canRead('tracks') ? '/admin/quarantine' : null);
  const quarantined = quarantine.data?.items ?? [];
  const [editList, setEditList] = useState<BulkTrackRow[]>([]);
  const [searched, setSearched] = useState(false);
  const [lastQuery, setLastQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmToken, setConfirmToken] = useState('');
  const [approvalId, setApprovalId] = useState('');
  const [visiblePage, setVisiblePage] = useState(0);
  const [bulkGenre, setBulkGenre] = useState('');
  const [bulkYear, setBulkYear] = useState('');
  const [autoFixResult, setAutoFixResult] = useState<string | null>(null);
  const [filters, setFilters] = useState<SavedFilters>(DEFAULT_FILTERS);
  /** Bumped on every search result so editors remount with the fresh row. */
  const [editVersion, setEditVersion] = useState(0);

  async function runAutoFixMetadata() {
    setBusy('auto-fix');
    setAutoFixResult(null);
    const res = await adminRequest<{ ok?: boolean; scanned?: number; fixed?: number }>('/admin/tracks/auto-fix-metadata', {
      method: 'POST',
    });
    setBusy('');
    if (!res.ok) {
      setAutoFixResult(res.error ?? tr('error'));
      return;
    }
    setAutoFixResult(tr('adminAutoFixResult', { scanned: num(res.data?.scanned ?? 0), fixed: num(res.data?.fixed ?? 0) }));
  }

  useEffect(() => {
    try {
      if (approvalId) return;
      const saved = new URLSearchParams(window.location.search).get('approval') ?? sessionStorage.getItem('jm_admin_track_approval') ?? '';
      if (saved) setApprovalId(saved);
    } catch { /* storage blocked */ }
    // Deliberately once on mount: later selections are owned by bulkDelete.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Read the saved preferences once. A corrupt or blocked localStorage never
  // breaks the page - the in-memory defaults simply win.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(FILTER_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<SavedFilters>;
      setFilters({
        source: typeof parsed.source === 'string' ? parsed.source : '',
        genre: typeof parsed.genre === 'string' ? parsed.genre : '',
        featured: parsed.featured === 'yes' || parsed.featured === 'no' ? parsed.featured : 'all',
      });
    } catch {
      /* blocked storage or bad JSON - keep the defaults */
    }
  }, []);

  function updateFilter<K extends keyof SavedFilters>(key: K, value: SavedFilters[K]) {
    setVisiblePage(0);
    setFilters((prev) => {
      const next = { ...prev, [key]: value };
      try {
        localStorage.setItem(FILTER_KEY, JSON.stringify(next));
      } catch {
        /* private mode: the filter still works for this session */
      }
      return next;
    });
  }

  function clearFilters() {
    setVisiblePage(0);
    setFilters(DEFAULT_FILTERS);
    try {
      localStorage.removeItem(FILTER_KEY);
    } catch {
      /* nothing to clean up */
    }
  }

  const sources = [...new Set(editList.map((t) => t.source).filter((s): s is string => typeof s === 'string' && s.length > 0))].sort();
  const genres = [...new Set(editList.map((t) => t.genre).filter((g): g is string => typeof g === 'string' && g.length > 0))].sort();
  const visible = editList.filter((t) =>
    (!filters.source || t.source === filters.source)
    && (!filters.genre || t.genre === filters.genre)
    && (filters.featured === 'all' || (filters.featured === 'yes') === Boolean(t.isFeatured)));
  const visiblePageCount = Math.max(1, Math.ceil(visible.length / VISIBLE_PAGE_SIZE));
  const currentVisiblePage = Math.min(visiblePage, visiblePageCount - 1);
  const pageRows = visible.slice(currentVisiblePage * VISIBLE_PAGE_SIZE, (currentVisiblePage + 1) * VISIBLE_PAGE_SIZE);
  const selectedIds = selectedResultIds(selected, visible);
  const selectedCount = selectedIds.length;
  const allVisibleSelected = visible.length > 0 && visible.every((t) => selected.has(t.id));

  function resetSelection() {
    setSelected(new Set());
    setConfirmToken('');
    setApprovalId('');
  }

  function toggleRow(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setConfirmToken('');
    setApprovalId('');
  }

  function toggleAllVisible() {
    const ids = visible.map((t) => t.id);
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) ids.forEach((id) => next.delete(id));
      else ids.forEach((id) => next.add(id));
      return next;
    });
    setConfirmToken('');
    setApprovalId('');
  }

  const searches = useRef(new LatestRequest());
  async function findTracks(q: string) {
    const requestId = searches.current.begin();
    setEditList([]);
    setMsg('');
    setSearched(true);
    setLastQuery(q);
    setVisiblePage(0);
    resetSelection();
    const out = await adminRequest<{ tracks?: EditTrackRow[] }>(`/tracks?q=${encodeURIComponent(q)}&limit=${SEARCH_LIMIT}`);
    if (!searches.current.isCurrent(requestId)) return;
    resetSelection();
    if (!out.ok) {
      setMsg(out.error ?? tr('error'));
      return;
    }
    setEditList((out.data?.tracks ?? []) as BulkTrackRow[]);
    setEditVersion((v) => v + 1);
  }

  async function restoreTrack(id: string) {
    if (!window.confirm(tr('quarantineRestoreWarning'))) return;
    setBusy(id);
    setMsg('');
    const out = await adminRequest(`/admin/quarantine/${id}/restore`, { method: 'POST' });
    setBusy('');
    setMsg(out.ok ? tr('msgRestored') : (out.error ?? tr('error')));
    quarantine.retry();
  }

  async function genAutoPlaylists() {
    setBusy('gen');
    setMsg('');
    const out = await adminRequest<{ generated?: Array<{ title: string }> }>('/admin/playlists/generate', { method: 'POST' });
    setBusy('');
    const made = out.data?.generated ?? [];
    setMsg(out.ok
      ? (made.length
        ? tr('msgGenerated', { titles: made.map((m) => m.title).join(tr('listSeparator')) })
        : tr('msgNotEnoughPlays'))
      : (out.error ?? tr('error')));
  }

  async function bulkPatch(patch: Record<string, unknown>, success: string) {
    const ids = selectedIds;
    if (ids.length === 0) return;
    setBusy('bulk');
    setMsg('');
    const out = await adminRequest<{ updated?: number; ignored?: string[] }>('/admin/tracks/bulk', {
      method: 'POST',
      body: { ids, patch },
    });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'));
      return;
    }
    const ignored = out.data?.ignored ?? [];
    const successMsg = `${success} (${num(out.data?.updated ?? ids.length)})${ignored.length ? ` · ${ignored.join(', ')}` : ''}`;
    await findTracks(lastQuery);
    setMsg(successMsg);
  }

  /** Echo the retained approval or legacy token for the exact selected id set. */
  async function bulkDelete() {
    const ids = selectedIds;
    if (ids.length === 0) return;
    setBusy('bulk');
    setMsg('');
    const out = await adminRequest<BulkDeleteResult>('/admin/tracks/bulk/delete', {
      method: 'POST',
      body: approvalId
        ? { ids, approvalId }
        : confirmToken ? { ids, confirmToken } : { ids },
    });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'));
      return;
    }
    if (out.data?.requiresApproval) {
      const proposedId = out.data.approvalId ?? '';
      if (!proposedId) {
        setMsg(out.error ?? tr('error'));
        return;
      }
      setApprovalId(proposedId);
      try { sessionStorage.setItem('jm_admin_track_approval', proposedId); } catch { /* storage blocked */ }
      setConfirmToken('');
      const proposedStatus = (out.data.status ?? 'PENDING') === 'PENDING' ? tr('adminStatusPending') : (out.data.status ?? '');
      setMsg(tr('approvalDeletePending', { id: proposedId, status: proposedStatus }));
      return;
    }
    if (out.data?.requiresConfirmation) {
      setConfirmToken(out.data.confirmToken ?? '');
      setApprovalId('');
      setMsg(tr('bulkDeleteConfirmCount', { n: num(out.data.count ?? ids.length) }));
      return;
    }
    setConfirmToken('');
    setApprovalId('');
    const successMessage = typeof out.data?.deleted === 'number'
      ? tr('trackDeletedQuarantined', { n: num(out.data.deleted) })
      : tr('msgFormOk', { label: tr('deleteAction') });
    await findTracks(lastQuery);
    setMsg(successMessage);
  }

  function exportCsv() {
    const selectedVisibleIds = visible.filter((t) => selected.has(t.id)).map((t) => t.id);
    const ids = selectedVisibleIds.length > 0 ? selectedVisibleIds : visible.map((t) => t.id);
    if (ids.length === 0) {
      setMsg(tr('noResults'), 'error');
      return;
    }
    const suffix = `?ids=${encodeURIComponent(ids.join(','))}`;
    void adminDownload(`/admin/tracks/export-csv${suffix}`, `kanzhe-tracks-${new Date().toISOString().slice(0, 10)}.csv`)
      .then((ok) => { if (!ok) setMsg(tr('msgExportFailed'), 'error'); });
  }

  return (
    <AdminGate allow={allowed}>
      {(canIngest || canEdit) && (
        <AdminSection title={tr('ingestTitle')}>
          <div className="jm-cols-2" style={{ marginBottom: 14 }}>
            {canEdit && (
              <AdminPostForm path="/tracks/import-url" label={tr('addByUrl')}
                fields={[{ name: 'title', ph: tr('fieldTitle') }, { name: 'artistName', ph: tr('fieldArtist') }, { name: 'streamUrl', ph: tr('fieldStreamUrl') }]} />
            )}
            {canIngest && (
              <AdminPostForm path="/admin/import-dir" label={tr('importDir')}
                fields={[{ name: 'dir', ph: tr('fieldDir') }]} />
            )}
          </div>
          {canIngest && <DesktopImport />}
          {canEdit && (
            <>
              <EnrichPanel />
              <button style={{ ...btnGhost, marginTop: 10 }} onClick={() => void genAutoPlaylists()} disabled={busy === 'gen'}>
                {busy === 'gen' ? '…' : tr('generatePlaylists')}
              </button>
            </>
          )}
        </AdminSection>
      )}

      {canEdit && (
        <AdminSection title={tr('editTracks')}>
          <form onSubmit={(e) => {
            e.preventDefault();
            const q = new FormData(e.currentTarget).get('q') as string;
            void findTracks(q);
          }} style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <input name="q" aria-label={tr('searchToEdit')} placeholder={tr('searchToEdit')} style={input} />
            <button style={btn}>{tr('findAction')}</button>
          </form>

          {/* Saved filters: localStorage only, applied to the current result set. */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
            <label style={{ ...muted, display: 'flex', alignItems: 'center', gap: 6 }}>
              {tr('colSource')}
              <select value={filters.source} onChange={(e) => updateFilter('source', e.target.value)} style={{ ...input, width: 'auto' }}>
                <option value="">{tr('all')}</option>
                {sources.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label style={{ ...muted, display: 'flex', alignItems: 'center', gap: 6 }}>
              {tr('fieldGenre')}
              <select value={filters.genre} onChange={(e) => updateFilter('genre', e.target.value)} style={{ ...input, width: 'auto' }}>
                <option value="">{tr('all')}</option>
                {genres.map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
            </label>
            <label style={{ ...muted, display: 'flex', alignItems: 'center', gap: 6 }}>
              {tr('featureAction')}
              <select value={filters.featured} onChange={(e) => updateFilter('featured', e.target.value as SavedFilters['featured'])} style={{ ...input, width: 'auto' }}>
                <option value="all">{tr('all')}</option>
                <option value="yes">{tr('adminYes')}</option>
                <option value="no">{tr('adminNo')}</option>
              </select>
            </label>
            <button style={btnGhost} onClick={clearFilters}>{tr('clearSearch')}</button>
          </div>
          <p style={{ ...muted, margin: '0 0 10px' }}>
            {tr('trackFiltersScope')}
          </p>

          <p style={{ ...muted, margin: '0 0 10px' }}>
            {`${tr('colItems')}: ${num(visible.length)} / ${num(editList.length)} · ${tr('resultLimit')}: ${num(SEARCH_LIMIT)}`}
          </p>

          {editList.length > 0 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: 8, border: '1px solid var(--border)', borderRadius: 8, marginBottom: 10 }}>
              <label style={{ ...muted, display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisible} disabled={visible.length === 0} aria-label={tr('all')} />
                {tr('all')}
              </label>
              <span style={muted}>{`${tr('colItems')}: ${num(selectedCount)}`}</span>
              <button style={btnGhost} disabled={selectedCount === 0 || busy === 'bulk'}
                onClick={() => void bulkPatch({ isFeatured: true }, tr('featuredState'))}>{tr('featureAction')}</button>
              <button style={btnGhost} disabled={selectedCount === 0 || busy === 'bulk'}
                onClick={() => void bulkPatch({ isFeatured: false }, tr('unfeaturedState'))}>{tr('unfeatureAction')}</button>
              <input aria-label={tr('fieldGenre')} placeholder={tr('fieldGenre')} value={bulkGenre}
                onChange={(e) => setBulkGenre(e.target.value)} style={input} />
              <input aria-label={tr('fieldYear')} placeholder={tr('fieldYear')} value={bulkYear}
                onChange={(e) => setBulkYear(e.target.value)} style={input} dir="ltr" />
              <button style={btnGhost} disabled={selectedCount === 0 || busy === 'bulk' || (!bulkGenre.trim() && !bulkYear.trim())}
                onClick={() => {
                  const yearRaw = bulkYear.trim();
                  if (yearRaw && (!/^\d{4}$/.test(yearRaw) || Number(yearRaw) < 1000 || Number(yearRaw) > 2100)) {
                    setMsg(tr('releaseYearInvalid'), 'error');
                    return;
                  }
                  void bulkPatch({
                    ...(bulkGenre.trim() ? { genre: bulkGenre.trim() } : {}),
                    ...(yearRaw ? { releaseYear: Number(yearRaw) } : {}),
                  }, tr('msgFlagUpdated', { key: `${tr('fieldGenre')} / ${tr('fieldYear')}` }));
                }}>{tr('save')}</button>
              <button style={{ ...btnGhost, color: 'var(--danger-fg)' }} disabled={selectedCount === 0 || busy === 'bulk'}
                onClick={() => void bulkDelete()}>
                {approvalId ? tr('retryAction') : confirmToken
                  ? tr('finalDelete')
                  : tr('deleteAction')}
              </button>
              {(confirmToken || approvalId) && (
                <button style={btnGhost} onClick={() => { setConfirmToken(''); setApprovalId(''); setMsg(''); }}>{tr('cancel')}</button>
              )}
              {approvalId && (
                <>
                  <code style={muted} dir="ltr">{approvalId}</code>
                  <Link style={{ ...btnGhost, textDecoration: 'none' }} href={`/admin/approvals?id=${encodeURIComponent(approvalId)}`}>{tr('adminApprovalOpen')}</Link>
                </>
              )}
              <button style={btnGhost} onClick={exportCsv}>{tr('exportCsv')}</button>
            </div>
          )}

          <div style={{ display: 'grid', gap: 8 }}>
            {pageRows.map((track) => (
              <div key={track.id} style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 8, alignItems: 'start' }}>
                <label style={{ display: 'flex', alignItems: 'center', paddingTop: 14 }}>
                  <input type="checkbox" checked={selected.has(track.id)} onChange={() => toggleRow(track.id)} aria-label={`${tr('edit')}: ${track.title}`} />
                </label>
                <TrackEditor key={`${track.id}:${editVersion}`} t={track} />
              </div>
            ))}
            {searched && visible.length === 0 && (
              <p style={{ ...muted, margin: 0 }}>{tr('noResults')}</p>
            )}
          </div>
          {visiblePageCount > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
              <button style={btnGhost} disabled={currentVisiblePage === 0} onClick={() => setVisiblePage(currentVisiblePage - 1)}>{tr('previous')}</button>
              <span style={muted}>{`${num(currentVisiblePage + 1)} / ${num(visiblePageCount)}`}</span>
              <button style={btnGhost} disabled={currentVisiblePage >= visiblePageCount - 1} onClick={() => setVisiblePage(currentVisiblePage + 1)}>{tr('next')}</button>
            </div>
          )}
        </AdminSection>
      )}

      {canRead('tracks') && (
        <>
          <AdminLoading status={quarantine.status} hasData={quarantine.data !== null} />
          <ResourceMessage status={quarantine.status} error={quarantine.error} retry={quarantine.retry} />
          {quarantine.data !== null && (
            <AdminSection title={tr('quarantineTitle', { n: num(quarantined.length) })}>
              <p style={{ ...muted, marginTop: 0 }}>{tr('quarantineDesc')}</p>
              <p role="note" style={{ ...muted, color: 'var(--danger-fg)' }}>{tr('quarantineRestoreWarning')}</p>
              <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
                {quarantined.map((q) => (
                  <li key={q.id} style={row}>
                    <span><b>{q.title}</b> · <span style={{ color: 'var(--muted)' }}>{q.artistName}</span></span>
                    {canEdit && (
                      <button style={btnGhost} disabled={busy === q.id} onClick={() => void restoreTrack(q.id)}>{tr('restoreAction')}</button>
                    )}
                  </li>
                ))}
                {quarantined.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('emptyText')}</li>}
              </ul>
            </AdminSection>
          )}
        </>
      )}

      {canEdit && (
        <AdminSection title={tr('adminAutoFixTitle')}>
          <p style={{ ...muted, marginTop: 0 }}>
            {tr('adminAutoFixDesc')}
          </p>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button style={btnGhost} disabled={busy === 'auto-fix'} onClick={() => void runAutoFixMetadata()}>
              {busy === 'auto-fix' ? tr('loading') : tr('adminAutoFixAction')}
            </button>
            {autoFixResult && <span style={{ color: 'var(--accent)', fontSize: 13 }}>{autoFixResult}</span>}
          </div>
        </AdminSection>
      )}
    </AdminGate>
  );
}
