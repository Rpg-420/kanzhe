'use client';

/**
 * /admin/playlists — manage playlists (visibility, deletion) and rename a genre
 * or album across every track. Reads `/admin/playlists`, writes PATCH/DELETE
 * `/admin/playlists/:id`, POST `/admin/genres/rename`, POST `/admin/albums/rename`.
 */
import { Fragment, useEffect, useState } from 'react';
import { useLocale } from '../../i18n';
import { useResource } from '../../use-resource';
import { ResourceMessage } from '../../resource-state';
import { useAdmin } from '../admin-context';
import { adminRequest } from '../admin-fetch';
import { useConfirm } from '../../components/confirm-dialog';
import {
  AdminGate, AdminLoading, AdminSection, Badge, EmptyState, btn, btnGhost, input, muted, srOnly, table, td, th,
} from '../admin-ui';

interface PlaylistRow {
  id: string;
  title: string;
  description: string | null;
  isPublic: boolean;
  isAuto: boolean;
  autoKind: string | null;
  coverUrl: string | null;
  createdAt: string;
  updatedAt: string;
  owner: { id: string; displayName: string; email: string };
  itemCount: number;
  memberCount: number;
}

interface PlaylistItemRow {
  id: string;
  position: number;
  track: {
    id: string;
    title: string;
    artistName: string;
    coverUrl: string | null;
    duration: number;
    hiddenFromPublic: boolean;
    source: string;
  };
}

interface TrackPickRow {
  id: string;
  title: string;
  artistName: string;
  hiddenFromPublic?: boolean;
}

interface TaxonomyValue {
  value: string;
  tracks: number;
}

export default function AdminPlaylistsPage() {
  const { t: tr, num, dateTime } = useLocale();
  const { canRead, canWrite, setMsg } = useAdmin();
  const { confirm, dialog } = useConfirm();
  const allowed = canRead('tracks');
  const writable = canWrite('tracks');
  const PAGE = 50;
  const [q, setQ] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [rows, setRows] = useState<PlaylistRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busy, setBusy] = useState('');
  const [titleEditFor, setTitleEditFor] = useState('');
  const [titleDraft, setTitleDraft] = useState('');
  const [descriptionDraft, setDescriptionDraft] = useState('');
  const [coverDraft, setCoverDraft] = useState('');
  const [genreFrom, setGenreFrom] = useState('');
  const [genreTo, setGenreTo] = useState('');
  const [albumFrom, setAlbumFrom] = useState('');
  const [albumTo, setAlbumTo] = useState('');
  const [genreSuggestions, setGenreSuggestions] = useState<TaxonomyValue[]>([]);
  const [albumSuggestions, setAlbumSuggestions] = useState<TaxonomyValue[]>([]);
  // Playlist item management
  const [itemsFor, setItemsFor] = useState('');
  const [items, setItems] = useState<PlaylistItemRow[]>([]);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [itemBusy, setItemBusy] = useState('');
  const [itemSearch, setItemSearch] = useState('');
  const [itemResults, setItemResults] = useState<TrackPickRow[]>([]);
  const [itemSearching, setItemSearching] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setAppliedQ(q.trim()), 300);
    return () => clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    const term = genreFrom.trim();
    if (!term) { setGenreSuggestions([]); return; }
    const timer = setTimeout(() => {
      void adminRequest<{ values?: TaxonomyValue[] }>(`/admin/taxonomy?field=genre&q=${encodeURIComponent(term)}`).then((out) => {
        if (out.ok && out.data) setGenreSuggestions(out.data.values ?? []);
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [genreFrom]);

  useEffect(() => {
    const term = albumFrom.trim();
    if (!term) { setAlbumSuggestions([]); return; }
    const timer = setTimeout(() => {
      void adminRequest<{ values?: TaxonomyValue[] }>(`/admin/taxonomy?field=album&q=${encodeURIComponent(term)}`).then((out) => {
        if (out.ok && out.data) setAlbumSuggestions(out.data.values ?? []);
      });
    }, 250);
    return () => clearTimeout(timer);
  }, [albumFrom]);

  useEffect(() => {
    if (!itemsFor) return;
    const term = itemSearch.trim();
    if (!term) { setItemResults([]); setItemSearching(false); return; }
    setItemSearching(true);
    const timer = setTimeout(() => {
      void adminRequest<{ tracks?: TrackPickRow[] }>(`/admin/tracks?limit=15&q=${encodeURIComponent(term)}`).then((out) => {
        setItemSearching(false);
        setItemResults(out.ok ? (out.data?.tracks ?? []) : []);
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [itemSearch, itemsFor]);

  const baseQuery = (() => {
    const p = new URLSearchParams();
    p.set('limit', String(PAGE));
    if (appliedQ) p.set('q', appliedQ);
    return p.toString();
  })();
  const res = useResource<{ playlists?: PlaylistRow[]; total?: number }>(
    allowed ? `/admin/playlists?${baseQuery}` : null,
  );

  useEffect(() => {
    if (!res.data) return;
    setRows(res.data.playlists ?? []);
    setTotal(typeof res.data.total === 'number' ? res.data.total : null);
  }, [res.data]);

  async function loadMore() {
    setLoadingMore(true);
    const out = await adminRequest<{ playlists?: PlaylistRow[]; total?: number }>(
      `/admin/playlists?${baseQuery}&offset=${rows.length}`,
    );
    setLoadingMore(false);
    if (!out.ok || !out.data) {
      setMsg(out.error ?? tr('error'), 'error');
      return;
    }
    setRows((prev) => [...prev, ...(out.data?.playlists ?? [])]);
    if (typeof out.data.total === 'number') setTotal(out.data.total);
  }

  async function setVisibility(row: PlaylistRow, isPublic: boolean) {
    if (busy) return;
    setBusy(row.id);
    setMsg('');
    const out = await adminRequest(`/admin/playlists/${row.id}`, { method: 'PATCH', body: { isPublic } });
    setBusy('');
    setMsg(out.ok ? tr('adminPlaylistsUpdated') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) res.retry();
  }

  async function savePlaylist(row: PlaylistRow) {
    const title = titleDraft.trim();
    if (!title) {
      setMsg(tr('adminPlaylistsTitleEmpty'), 'error');
      return;
    }
    setBusy(row.id);
    setMsg('');
    const out = await adminRequest(`/admin/playlists/${row.id}`, {
      method: 'PATCH',
      body: {
        title,
        description: descriptionDraft.trim() || null,
        coverUrl: coverDraft.trim() || null,
      },
    });
    setBusy('');
    setMsg(out.ok ? tr('adminPlaylistsUpdated') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) {
      setTitleEditFor('');
      res.retry();
    }
  }

  async function removePlaylist(row: PlaylistRow) {
    if (!(await confirm(tr('adminPlaylistsDeleteConfirm', { title: row.title })))) return;
    setBusy(row.id);
    setMsg('');
    const out = await adminRequest(`/admin/playlists/${row.id}`, { method: 'DELETE' });
    setBusy('');
    setMsg(out.ok ? tr('adminPlaylistsDeleted') : (out.error ?? tr('error')), out.ok ? 'ok' : 'error');
    if (out.ok) res.retry();
  }

  async function loadItems(playlistId: string) {
    setItemsLoading(true);
    const out = await adminRequest<{ items?: PlaylistItemRow[] }>(`/admin/playlists/${playlistId}/items`);
    setItemsLoading(false);
    if (!out.ok || !out.data) {
      setMsg(out.error ?? tr('error'), 'error');
      return;
    }
    setItems(out.data.items ?? []);
  }

  async function toggleItems(row: PlaylistRow) {
    if (itemsFor === row.id) {
      setItemsFor('');
      setItems([]);
      setItemSearch('');
      setItemResults([]);
      return;
    }
    setItemsFor(row.id);
    setItems([]);
    setItemSearch('');
    setItemResults([]);
    await loadItems(row.id);
  }

  async function addItem(track: TrackPickRow) {
    if (!itemsFor || itemBusy) return;
    setItemBusy('add');
    setMsg('');
    const out = await adminRequest<{ added?: boolean }>(`/admin/playlists/${itemsFor}/items`, {
      method: 'POST',
      body: { trackId: track.id },
    });
    setItemBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'), 'error');
      return;
    }
    setMsg(out.data?.added === false ? tr('adminPlaylistItemsAlready') : tr('adminPlaylistItemsAdded'), 'ok');
    if (out.data?.added !== false) {
      setItemSearch('');
      setItemResults([]);
      await loadItems(itemsFor);
      res.retry();
    }
  }

  async function removeItem(item: PlaylistItemRow) {
    if (!itemsFor || itemBusy) return;
    if (!(await confirm(tr('adminPlaylistItemsRemoveConfirm', { title: item.track.title })))) return;
    setItemBusy(item.id);
    setMsg('');
    const out = await adminRequest(`/admin/playlists/${itemsFor}/items/${item.id}`, { method: 'DELETE' });
    setItemBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'), 'error');
      return;
    }
    setItems((prev) => prev.filter((it) => it.id !== item.id));
    setMsg(tr('adminPlaylistItemsRemoved'), 'ok');
    res.retry();
  }

  async function moveItem(index: number, direction: -1 | 1) {
    if (!itemsFor || itemBusy) return;
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target], next[index]];
    setItemBusy('reorder');
    setMsg('');
    const out = await adminRequest(`/admin/playlists/${itemsFor}/items/reorder`, {
      method: 'POST',
      body: { itemIds: next.map((it) => it.id) },
    });
    setItemBusy('');
    if (!out.ok) {
      setMsg(out.error ?? tr('error'), 'error');
      return;
    }
    setItems(next);
    setMsg(tr('adminPlaylistItemsMoved'), 'ok');
  }

  async function renameGenre() {
    const from = genreFrom.trim();
    const to = genreTo.trim();
    if (!from || !to) {
      setMsg(tr('adminPlaylistsRenameEmpty'), 'error');
      return;
    }
    setBusy('genre');
    setMsg('');
    const out = await adminRequest<{ updated?: number }>('/admin/genres/rename', {
      method: 'POST',
      body: { from, to },
    });
    setBusy('');
    setMsg(
      out.ok ? tr('adminPlaylistsGenreRenamed', { n: num(out.data?.updated ?? 0) }) : (out.error ?? tr('error')),
      out.ok ? 'ok' : 'error',
    );
    if (out.ok) { setGenreFrom(''); setGenreTo(''); }
  }

  async function renameAlbum() {
    const from = albumFrom.trim();
    const to = albumTo.trim();
    if (!from || !to) {
      setMsg(tr('adminPlaylistsRenameEmpty'), 'error');
      return;
    }
    setBusy('album');
    setMsg('');
    const out = await adminRequest<{ updated?: number }>('/admin/albums/rename', {
      method: 'POST',
      body: { from, to },
    });
    setBusy('');
    setMsg(
      out.ok ? tr('adminPlaylistsAlbumRenamed', { n: num(out.data?.updated ?? 0) }) : (out.error ?? tr('error')),
      out.ok ? 'ok' : 'error',
    );
    if (out.ok) { setAlbumFrom(''); setAlbumTo(''); }
  }

  const hasMore = total !== null ? rows.length < total : rows.length >= PAGE;
  const genreTerm = genreFrom.trim();
  const genreMatch = genreTerm
    ? genreSuggestions.find((s) => s.value.toLowerCase() === genreTerm.toLowerCase())
    : undefined;
  const albumTerm = albumFrom.trim();
  const albumMatch = albumTerm
    ? albumSuggestions.find((s) => s.value.toLowerCase() === albumTerm.toLowerCase())
    : undefined;

  return (
    <AdminGate allow={allowed}>
      <AdminLoading status={res.status} hasData={res.data !== null} />
      <ResourceMessage status={res.status} error={res.error} retry={res.retry} />
      {res.data !== null && (
        <AdminSection title={tr('adminPlaylistsTitle', { n: num(total ?? rows.length) })}>
          <div className="adm-toolbar">
            <input
              type="search"
              name="q"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={tr('adminPlaylistsSearchPlaceholder')}
              aria-label={tr('adminPlaylistsSearchPlaceholder')}
              style={{ ...input, maxWidth: 320 }}
            />
          </div>
          {rows.length === 0 ? (
            <EmptyState title={tr('adminPlaylistsEmpty')} />
          ) : (
            <div className="adm-table-wrap">
              <table style={table}>
                <caption style={srOnly}>{tr('adminPlaylistsTitle', { n: num(total ?? rows.length) })}</caption>
                <thead><tr>
                  <th scope="col" style={th}>{tr('colTitle')}</th>
                  <th scope="col" style={th}>{tr('adminPlaylistsItems')}</th>
                  <th scope="col" style={th}>{tr('adminPlaylistsPublic')}</th>
                  {writable && <th scope="col" style={th}>{tr('colActions')}</th>}
                </tr></thead>
                <tbody>
                  {rows.map((p) => (
                    <Fragment key={p.id}>
                    <tr>
                      <td style={td}>
                        <span style={{ display: 'grid', gap: 2 }}>
                          {titleEditFor === p.id ? (
                            <span style={{ display: 'grid', gap: 6 }}>
                              <input
                                name="title"
                                value={titleDraft}
                                onChange={(e) => setTitleDraft(e.target.value)}
                                aria-label={tr('colTitle')}
                                maxLength={120}
                                style={{ ...input, maxWidth: 240 }}
                              />
                              <input
                                name="coverUrl"
                                value={coverDraft}
                                onChange={(e) => setCoverDraft(e.target.value)}
                                aria-label={tr('fieldCover')}
                                placeholder={tr('fieldCover')}
                                dir="ltr"
                                style={{ ...input, maxWidth: 280 }}
                              />
                              <textarea
                                name="description"
                                value={descriptionDraft}
                                onChange={(e) => setDescriptionDraft(e.target.value)}
                                aria-label={tr('adminPlaylistsDescriptionLabel')}
                                placeholder={tr('adminPlaylistsDescriptionPlaceholder')}
                                maxLength={1000}
                                rows={2}
                                style={{ ...input, maxWidth: 340 }}
                              />
                              <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                                <button type="button" style={btnGhost} disabled={busy === p.id} onClick={() => void savePlaylist(p)}>
                                  {busy === p.id ? '…' : tr('save')}
                                </button>
                                <button type="button" style={btnGhost} onClick={() => setTitleEditFor('')}>{tr('cancel')}</button>
                              </span>
                            </span>
                          ) : (
                            <>
                              <strong style={{ fontSize: 13 }}>{p.title}</strong>
                              {p.description && (
                                <span style={{ ...muted, fontSize: 12 }}>{p.description}</span>
                              )}
                            </>
                          )}
                          <span style={{ ...muted, fontSize: 11.5 }}>
                            {tr('adminPlaylistsOwner')}: {p.owner.displayName} <span dir="ltr">({p.owner.email})</span>
                          </span>
                          <span style={{ ...muted, fontSize: 11.5 }}>{dateTime(p.updatedAt)}</span>
                        </span>
                      </td>
                      <td style={td} className="adm-num">
                        <button
                          type="button"
                          className="adm-btn"
                          data-size="sm"
                          data-variant="ghost"
                          aria-expanded={itemsFor === p.id}
                          onClick={() => void toggleItems(p)}
                        >
                          {num(p.itemCount)} · {itemsFor === p.id ? tr('adminPlaylistItemsClose') : tr('adminPlaylistItemsOpen')}
                        </button>
                      </td>
                      <td style={td}>
                        <span className="adm-inline" style={{ gap: 4 }}>
                          <Badge tone={p.isPublic ? 'ok' : undefined}>
                            {p.isPublic ? tr('adminPlaylistsPublic') : tr('adminPlaylistsPrivate')}
                          </Badge>
                          {p.isAuto && <Badge>{tr('adminPlaylistsAuto')}</Badge>}
                        </span>
                      </td>
                      {writable && (
                        <td style={td}>
                          <span className="adm-inline" style={{ gap: 6 }}>
                            <button
                              type="button"
                              className="adm-btn"
                              data-size="sm"
                              data-variant="ghost"
                              onClick={() => {
                                setTitleEditFor(p.id);
                                setTitleDraft(p.title);
                                setDescriptionDraft(p.description ?? '');
                                setCoverDraft(p.coverUrl ?? '');
                              }}
                            >
                              {tr('edit')}
                            </button>
                            <button
                              type="button"
                              className="adm-btn"
                              data-size="sm"
                              data-variant="ghost"
                              disabled={busy === p.id}
                              onClick={() => void setVisibility(p, !p.isPublic)}
                            >
                              {p.isPublic ? tr('adminPlaylistsMakePrivate') : tr('adminPlaylistsMakePublic')}
                            </button>
                            <button
                              type="button"
                              className="adm-btn"
                              data-size="sm"
                              data-variant="danger"
                              disabled={busy === p.id}
                              onClick={() => void removePlaylist(p)}
                            >
                              {tr('adminPlaylistsDelete')}
                            </button>
                          </span>
                        </td>
                      )}
                    </tr>
                    {itemsFor === p.id && (
                      <tr>
                        <td colSpan={writable ? 4 : 3} style={{ ...td, background: 'var(--bg)' }}>
                          <div style={{ display: 'grid', gap: 10, padding: 4 }}>
                            <b style={{ fontSize: 13 }}>{tr('adminPlaylistItemsManage')}</b>
                            {p.isAuto && <p role="note" style={{ ...muted, margin: 0, color: 'var(--warning)' }}>{tr('adminPlaylistItemsAutoNote')}</p>}
                            {writable && (
                              <div style={{ display: 'grid', gap: 6 }}>
                                <input
                                  name="itemSearch"
                                  value={itemSearch}
                                  onChange={(e) => setItemSearch(e.target.value)}
                                  placeholder={tr('adminPlaylistItemsSearch')}
                                  aria-label={tr('adminPlaylistItemsSearch')}
                                  style={{ ...input, maxWidth: 360 }}
                                />
                                {itemSearching && <span style={muted}>{tr('loading')}</span>}
                                {!itemSearching && itemSearch.trim() && itemResults.length === 0 && (
                                  <span style={muted}>{tr('adminPlaylistItemsSearchEmpty')}</span>
                                )}
                                {itemResults.length > 0 && (
                                  <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
                                    {itemResults.map((t) => (
                                      <li key={t.id} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
                                        <span>
                                          <b>{t.title}</b> · <span style={muted}>{t.artistName}</span>
                                          {t.hiddenFromPublic && <Badge tone="warn">{tr('adminHiddenBadge')}</Badge>}
                                        </span>
                                        <button type="button" style={btnGhost} disabled={itemBusy !== ''} onClick={() => void addItem(t)}>
                                          {tr('adminPlaylistItemsAdd')}
                                        </button>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            )}
                            {itemsLoading && <span style={muted}>{tr('loading')}</span>}
                            {!itemsLoading && items.length === 0 && (
                              <span style={muted}>{tr('adminPlaylistItemsEmpty')}</span>
                            )}
                            {items.length > 0 && (
                              <ol style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 6 }}>
                                {items.map((it, index) => (
                                  <li key={it.id} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between', borderBottom: '1px solid var(--border)', paddingBottom: 6 }}>
                                    <span>
                                      <span style={{ ...muted, marginInlineEnd: 6 }}>{num(index + 1)}.</span>
                                      <b>{it.track.title}</b> · <span style={muted}>{it.track.artistName}</span>
                                      {it.track.hiddenFromPublic && (
                                        <span style={{ color: 'var(--warning)', fontSize: 11.5 }}> · {tr('adminHiddenBadge')}</span>
                                      )}
                                    </span>
                                    {writable && (
                                      <span style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
                                        <button
                                          type="button"
                                          style={btnGhost}
                                          disabled={itemBusy !== '' || index === 0}
                                          aria-label={`${tr('adminPlaylistItemsMoveUp')}: ${it.track.title}`}
                                          onClick={() => void moveItem(index, -1)}
                                        >
                                          {tr('adminPlaylistItemsMoveUp')}
                                        </button>
                                        <button
                                          type="button"
                                          style={btnGhost}
                                          disabled={itemBusy !== '' || index === items.length - 1}
                                          aria-label={`${tr('adminPlaylistItemsMoveDown')}: ${it.track.title}`}
                                          onClick={() => void moveItem(index, 1)}
                                        >
                                          {tr('adminPlaylistItemsMoveDown')}
                                        </button>
                                        <button
                                          type="button"
                                          style={{ ...btnGhost, color: 'var(--danger-fg)' }}
                                          disabled={itemBusy !== ''}
                                          onClick={() => void removeItem(it)}
                                        >
                                          {tr('remove')}
                                        </button>
                                      </span>
                                    )}
                                  </li>
                                ))}
                              </ol>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {hasMore && (
            <div style={{ marginTop: 10 }}>
              <button style={btnGhost} disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? '…' : tr('loadMore')}
              </button>
            </div>
          )}
        </AdminSection>
      )}

      {writable && (
        <>
          <AdminSection title={tr('adminPlaylistsRenameTitle')}>
            <p style={{ ...muted, marginTop: 0 }}>{tr('adminPlaylistsRenameHint')}</p>
            <p style={{ ...muted, margin: '0 0 8px' }}>{tr('adminRenameCaseHint')}</p>
            <div className="adm-form-row">
              <label className="adm-field">
                <span style={muted}>{tr('adminPlaylistsGenreFrom')}</span>
                <input
                  name="genreFrom"
                  style={input}
                  value={genreFrom}
                  onChange={(e) => setGenreFrom(e.target.value)}
                  aria-label={tr('adminPlaylistsGenreFrom')}
                  maxLength={80}
                  list="admin-genre-suggestions"
                />
                <datalist id="admin-genre-suggestions">
                  {genreSuggestions.map((s) => <option key={s.value} value={s.value} />)}
                </datalist>
              </label>
              <label className="adm-field">
                <span style={muted}>{tr('adminRenamePickSuggestion')}</span>
                <select
                  name="genreSuggestion"
                  style={input}
                  value=""
                  aria-label={tr('adminRenamePickSuggestion')}
                  onChange={(e) => { if (e.target.value) setGenreFrom(e.target.value); }}
                >
                  <option value="">{tr('adminRenameSuggestions')}</option>
                  {genreSuggestions.map((s) => (
                    <option key={s.value} value={s.value}>{`${s.value} (${num(s.tracks)})`}</option>
                  ))}
                </select>
              </label>
              <label className="adm-field">
                <span style={muted}>{tr('adminPlaylistsGenreTo')}</span>
                <input name="genreTo" style={input} value={genreTo} onChange={(e) => setGenreTo(e.target.value)} aria-label={tr('adminPlaylistsGenreTo')} maxLength={80} />
              </label>
            </div>
            {genreTerm && (
              <p role="status" style={{ ...muted, margin: '8px 0 0' }}>
                {genreMatch ? tr('adminRenameMatched', { n: num(genreMatch.tracks) }) : tr('adminRenameNoMatches')}
              </p>
            )}
            <div style={{ marginTop: 10 }}>
              <button type="button" style={btn} disabled={busy === 'genre'} onClick={() => void renameGenre()}>
                {tr('adminPlaylistsGenreRename')}
              </button>
            </div>
          </AdminSection>

          <AdminSection title={tr('adminPlaylistsAlbumRenameTitle')}>
            <p style={{ ...muted, margin: '0 0 8px' }}>{tr('adminRenameCaseHint')}</p>
            <div className="adm-form-row">
              <label className="adm-field">
                <span style={muted}>{tr('adminPlaylistsAlbumFrom')}</span>
                <input
                  name="albumFrom"
                  style={input}
                  value={albumFrom}
                  onChange={(e) => setAlbumFrom(e.target.value)}
                  aria-label={tr('adminPlaylistsAlbumFrom')}
                  maxLength={160}
                  list="admin-album-suggestions"
                />
                <datalist id="admin-album-suggestions">
                  {albumSuggestions.map((s) => <option key={s.value} value={s.value} />)}
                </datalist>
              </label>
              <label className="adm-field">
                <span style={muted}>{tr('adminRenamePickSuggestion')}</span>
                <select
                  name="albumSuggestion"
                  style={input}
                  value=""
                  aria-label={tr('adminRenamePickSuggestion')}
                  onChange={(e) => { if (e.target.value) setAlbumFrom(e.target.value); }}
                >
                  <option value="">{tr('adminRenameSuggestions')}</option>
                  {albumSuggestions.map((s) => (
                    <option key={s.value} value={s.value}>{`${s.value} (${num(s.tracks)})`}</option>
                  ))}
                </select>
              </label>
              <label className="adm-field">
                <span style={muted}>{tr('adminPlaylistsAlbumTo')}</span>
                <input name="albumTo" style={input} value={albumTo} onChange={(e) => setAlbumTo(e.target.value)} aria-label={tr('adminPlaylistsAlbumTo')} maxLength={160} />
              </label>
            </div>
            {albumTerm && (
              <p role="status" style={{ ...muted, margin: '8px 0 0' }}>
                {albumMatch ? tr('adminRenameMatched', { n: num(albumMatch.tracks) }) : tr('adminRenameNoMatches')}
              </p>
            )}
            <div style={{ marginTop: 10 }}>
              <button type="button" style={btn} disabled={busy === 'album'} onClick={() => void renameAlbum()}>
                {tr('adminPlaylistsAlbumRename')}
              </button>
            </div>
          </AdminSection>
        </>
      )}
      {dialog}
    </AdminGate>
  );
}