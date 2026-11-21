'use client';

/**
 * /admin/tracks — everything that changes the catalogue: create (URL / folder
 * import, generated playlists), edit, bulk edit/delete/export, and restore from
 * quarantine. Reads only `/admin/quarantine`; the edit search is a user-triggered
 * `/tracks?q=`.
 *
 * Bulk operations call the three routes in api/src/bulk.ts. Saved filters are a
 * pure browser preference kept in localStorage — never sent to the server, so a
 * stale filter in one browser cannot affect another operator's panel.
 */
import { useEffect, useState } from 'react';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminDownload, adminRequest } from '../admin-fetch';
import { AdminGate, AdminLoading, AdminPostForm, AdminSection, btn, btnGhost, input, muted, row, twoCols } from '../admin-ui';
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

interface BulkDeleteResult {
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
  const { t: tr } = useLocale();
  const [trackId, setTrackId] = useState('');
  const [preview, setPreview] = useState<EnrichData | null>(null);
  const [msg, setMsg] = useState('');

  async function run(apply: boolean) {
    if (!trackId.trim()) return;
    const res = await adminRequest<EnrichData>(`/admin/tracks/${encodeURIComponent(trackId.trim())}/enrich`, {
      method: 'POST', body: { apply },
    });
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    setPreview(res.data);
    setMsg(apply ? 'اعمال شد' : res.data?.found ? 'پیشنما آماده است' : 'چیزی یافت نشد');
  }

  return (
    <div style={{ marginTop: 12 }}>
      <b style={{ fontSize: 12, color: 'var(--muted)' }}>غنیسازی متادیتا (MusicBrainz)</b>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
        <input aria-label="شناسه آهنگ" placeholder="شناسه آهنگ" value={trackId}
          onChange={(e) => setTrackId(e.target.value)} style={input} dir="ltr" />
        <button style={btnGhost} onClick={() => void run(false)}>پیشنما</button>
        <button style={btnGhost} disabled={!preview?.found || preview?.applied === true}
          onClick={() => void run(true)}>اعمال روی فیلدهای خالی</button>
      </div>
      {preview?.found && (
        <p style={{ fontSize: 12, color: 'var(--muted)' }}>
          {preview.release?.title} — {preview.release?.artist} · {preview.preview?.releaseYear ?? '؟'}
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
  const [bulkGenre, setBulkGenre] = useState('');
  const [bulkYear, setBulkYear] = useState('');
  const [filters, setFilters] = useState<SavedFilters>(DEFAULT_FILTERS);

  // Read the saved preferences once. A corrupt or blocked localStorage never
  // breaks the page — the in-memory defaults simply win.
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
      /* blocked storage or bad JSON — keep the defaults */
    }
  }, []);

  function updateFilter<K extends keyof SavedFilters>(key: K, value: SavedFilters[K]) {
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
  const hasFilters = filters.source !== '' || filters.genre !== '' || filters.featured !== 'all';
  const selectedCount = [...selected].filter((id) => editList.some((t) => t.id === id)).length;
  const allVisibleSelected = visible.length > 0 && visible.every((t) => selected.has(t.id));

  function resetSelection() {
    setSelected(new Set());
    setConfirmToken('');
  }

  function toggleRow(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setConfirmToken('');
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
  }

  async function findTracks(q: string) {
    setMsg('');
    setSearched(true);
    setLastQuery(q);
    resetSelection();
    const out = await adminRequest<{ tracks?: EditTrackRow[] }>(`/tracks?q=${encodeURIComponent(q)}`);
    if (!out.ok) {
      setMsg(out.error ?? tr('error'));
      return;
    }
    setEditList((out.data?.tracks ?? []) as BulkTrackRow[]);
  }

  async function restoreTrack(id: string) {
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
    const ids = [...selected];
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
    setMsg(`${success} (${num(out.data?.updated ?? ids.length)})${ignored.length ? ` — نادیده گرفتهشده: ${ignored.join(', ')}` : ''}`);
    await findTracks(lastQuery);
  }

  /** First call fetches a confirm token; the second call must echo it back. */
  async function bulkDelete(token?: string) {
    const ids = [...selected];
    if (ids.length === 0) return;
    setBusy('bulk');
    setMsg('');
    const out = await adminRequest<BulkDeleteResult>('/admin/tracks/bulk/delete', {
      method: 'POST',
      body: token ? { ids, confirmToken: token } : { ids },
    });
    setBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'));
      return;
    }
    if (out.data?.requiresConfirmation) {
      setConfirmToken(out.data.confirmToken ?? '');
      setMsg(`تأیید حذف ${num(out.data?.count ?? ids.length)} آهنگ؛ دوباره دکمهٔ «تأیید نهایی حذف» را بزن.`);
      return;
    }
    setConfirmToken('');
    setMsg(`حذف و قرنطینه شد: ${num(out.data?.deleted ?? 0)}`);
    await findTracks(lastQuery);
  }

  function exportCsv() {
    const ids = selectedCount > 0 ? [...selected] : (hasFilters ? visible.map((t) => t.id) : []);
    const suffix = ids.length ? `?ids=${encodeURIComponent(ids.join(','))}` : '';
    void adminDownload(`/admin/tracks/export-csv${suffix}`, `jamio-tracks-${new Date().toISOString().slice(0, 10)}.csv`)
      .then((ok) => { if (!ok) setMsg('خروجی CSV ناموفق بود.'); });
  }

  return (
    <AdminGate allow={allowed}>
      {(canIngest || canEdit) && (
        <AdminSection title={tr('ingestTitle')}>
          {canIngest && (
            <>
              <div style={twoCols}>
                <AdminPostForm path="/tracks/import-url" label={tr('addByUrl')}
                  fields={[{ name: 'title', ph: tr('fieldTitle') }, { name: 'artistName', ph: tr('fieldArtist') }, { name: 'streamUrl', ph: tr('fieldStreamUrl') }]} />
                <AdminPostForm path="/admin/import-dir" label={tr('importDir')}
                  fields={[{ name: 'dir', ph: tr('fieldDir') }]} />
              </div>
              <DesktopImport />
              {canEdit && <EnrichPanel />}
            </>
          )}
          {canEdit && (
            <button style={{ ...btnGhost, marginTop: 10 }} onClick={() => void genAutoPlaylists()} disabled={busy === 'gen'}>
              {busy === 'gen' ? '…' : tr('generatePlaylists')}
            </button>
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
              منبع
              <select value={filters.source} onChange={(e) => updateFilter('source', e.target.value)} style={{ ...input, width: 'auto' }}>
                <option value="">همه</option>
                {sources.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label style={{ ...muted, display: 'flex', alignItems: 'center', gap: 6 }}>
              ژانر
              <select value={filters.genre} onChange={(e) => updateFilter('genre', e.target.value)} style={{ ...input, width: 'auto' }}>
                <option value="">همه</option>
                {genres.map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
            </label>
            <label style={{ ...muted, display: 'flex', alignItems: 'center', gap: 6 }}>
              برجسته
              <select value={filters.featured} onChange={(e) => updateFilter('featured', e.target.value as SavedFilters['featured'])} style={{ ...input, width: 'auto' }}>
                <option value="all">همه</option>
                <option value="yes">بلی</option>
                <option value="no">خیر</option>
              </select>
            </label>
            <button style={btnGhost} onClick={clearFilters}>پاک کردن فیلترها</button>
          </div>
          <p style={{ ...muted, margin: '0 0 10px' }}>
            فیلترها در این مرورگر ذخیره میشوند. ژانر در مدل آهنگ تعریف نشده است؛ فیلتر آن فقط بر ردیفهایی اعمال میشود که حامل ژانر باشند.
          </p>

          {editList.length > 0 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: 8, border: '1px solid var(--border)', borderRadius: 8, marginBottom: 10 }}>
              <label style={{ ...muted, display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="checkbox" checked={allVisibleSelected} onChange={toggleAllVisible} disabled={visible.length === 0} aria-label="انتخاب همهٔ ردیفهای نمایان" />
                انتخاب همه
              </label>
              <span style={muted}>{`${num(selectedCount)} انتخاب شده`}</span>
              <button style={btnGhost} disabled={selectedCount === 0 || busy === 'bulk'}
                onClick={() => void bulkPatch({ isFeatured: true }, 'برجسته شدند')}>برجسته کردن</button>
              <button style={btnGhost} disabled={selectedCount === 0 || busy === 'bulk'}
                onClick={() => void bulkPatch({ isFeatured: false }, 'از برجسته خارج شدند')}>حذف برجستگی</button>
              <input aria-label="ژانر گروهی" placeholder="ژانر" value={bulkGenre}
                onChange={(e) => setBulkGenre(e.target.value)} style={input} />
              <input aria-label="سال انتشار گروهی" placeholder="سال" value={bulkYear}
                onChange={(e) => setBulkYear(e.target.value)} style={input} dir="ltr" />
              <button style={btnGhost} disabled={selectedCount === 0 || busy === 'bulk' || (!bulkGenre.trim() && !bulkYear.trim())}
                onClick={() => void bulkPatch({
                  ...(bulkGenre.trim() ? { genre: bulkGenre.trim() } : {}),
                  ...(bulkYear.trim() ? { releaseYear: Number(bulkYear) } : {}),
                }, 'ژانر/سال اعمال شد')}>اعمال ژانر/سال</button>
              <button style={{ ...btnGhost, color: '#e05565' }} disabled={selectedCount === 0 || busy === 'bulk'}
                onClick={() => void bulkDelete(confirmToken || undefined)}>
                {confirmToken ? 'تأیید نهایی حذف' : 'حذف گروهی'}
              </button>
              {confirmToken && (
                <button style={btnGhost} onClick={() => { setConfirmToken(''); setMsg(''); }}>لغو</button>
              )}
              <button style={btnGhost} onClick={exportCsv}>خروجی CSV</button>
            </div>
          )}

          <div style={{ display: 'grid', gap: 8 }}>
            {visible.map((track) => (
              <div key={track.id} style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 8, alignItems: 'start' }}>
                <label style={{ display: 'flex', alignItems: 'center', paddingTop: 14 }}>
                  <input type="checkbox" checked={selected.has(track.id)} onChange={() => toggleRow(track.id)} aria-label={`انتخاب ${track.title}`} />
                </label>
                <TrackEditor t={track} />
              </div>
            ))}
            {searched && visible.length === 0 && (
              <p style={{ ...muted, margin: 0 }}>{tr('noResults')}</p>
            )}
          </div>
        </AdminSection>
      )}

      {canRead('tracks') && (
        <>
          <AdminLoading status={quarantine.status} hasData={quarantine.data !== null} />
          <ResourceMessage status={quarantine.status} error={quarantine.error} retry={quarantine.retry} />
          {quarantine.data !== null && (
            <AdminSection title={tr('quarantineTitle', { n: num(quarantined.length) })}>
              <p style={{ ...muted, marginTop: 0 }}>{tr('quarantineDesc')}</p>
              <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
                {quarantined.map((q) => (
                  <li key={q.id} style={row}>
                    <span><b>{q.title}</b> — <span style={{ color: 'var(--muted)' }}>{q.artistName}</span></span>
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
    </AdminGate>
  );
}
