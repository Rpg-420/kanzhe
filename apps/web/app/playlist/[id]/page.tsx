'use client';

/**
 * Playlist page — public lists are readable by anyone with the link, private
 * ones only by their owner/collaborators (the API enforces the role). The owner
 * manages the invite code and collaborators here; owners and editors can also
 * remove and reorder items inline. Everyone else gets the role they were granted.
 */
import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { formatDuration, type Track } from '@jamiomusic/core';
import { LocaleToggle, useLocale } from '../../i18n';
import { usePlayer } from '../../player';
import { RadioButton } from '../../radio-button';
import { TrackQueueMenu } from '../../track-queue-menu';
import { ResourceMessage } from '../../resource-state';
import { useResource } from '../../use-resource';
import { api, API, authHeaders } from '../../api';
import { PulseHeart } from '../../components/pulse-heart';
import { IconChevronDown, IconChevronUp, IconClose, IconDownload, IconList, IconPlay } from '../../components/Icons';

type PlaylistRole = 'owner' | 'editor' | 'viewer';

interface PlaylistItem {
  id: string;
  position: number;
  track: Track;
}

interface PlaylistData {
  id: string;
  title: string;
  description: string | null;
  isPublic: boolean;
  role: PlaylistRole | null;
  canEdit: boolean;
  canManage: boolean;
  inviteCode?: string | null;
  inviteRole?: string | null;
  owner: { id: string; displayName: string };
  members: Array<{ userId: string; role: string; user: { id: string; displayName: string } }>;
  items: PlaylistItem[];
}

export default function PlaylistPage({ params }: { params: Promise<{ id: string }> }) {
  const player = usePlayer();
  const { locale, t: tr, num } = useLocale();
  const currentId = player.current?.id;
  const [id, setId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [reactionCounts, setReactionCounts] = useState<Record<string, number>>({});
  const [myReaction, setMyReaction] = useState<string | null>(null);
  const [reactionBusy, setReactionBusy] = useState<string | null>(null);

  // Owner-only editing (the API enforces `canManagePlaylist`; this is just UI).
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [isPublic, setIsPublic] = useState(false);
  const [memberEmail, setMemberEmail] = useState('');
  const [addQuery, setAddQuery] = useState('');
  const [addResults, setAddResults] = useState<Track[]>([]);
  const [addSearched, setAddSearched] = useState(false);
  const [addError, setAddError] = useState('');
  const [undoItem, setUndoItem] = useState<{ id: string; trackId: string; index: number } | null>(null);
  const [undoDeleted, setUndoDeleted] = useState<{
    title: string; description: string | null; isPublic: boolean; trackIds: string[];
  } | null>(null);
  const [partialUndo, setPartialUndo] = useState<{ id: string; added: number; failed: number } | null>(null);

  const { data: loaded, status, error, retry: reload } = useResource<{ playlist: PlaylistData }>(
    id ? `/playlists/${encodeURIComponent(id)}` : null,
  );
  const data = loaded?.playlist ?? null;

  useEffect(() => { params.then((p) => setId(p.id)); }, [params]);

  useEffect(() => {
    if (!id) return;
    void api.get<{ counts: Record<string, number>; mine: string | null }>(`/playlists/${encodeURIComponent(id)}/reactions`)
      .then((res) => {
        if (!res.ok || !res.data) return;
        setReactionCounts(res.data.counts ?? {});
        setMyReaction(res.data.mine ?? null);
      });
  }, [id]);

  const react = async (kind: string) => {
    if (!data || reactionBusy) return;
    if (!authHeaders().Authorization) { setMsg(tr('loginToReact')); return; }
    const previousCounts = reactionCounts;
    const previousReaction = myReaction;
    const selected = previousReaction === kind;
    // The Farsify control is controlled by server-backed state: optimistic taps
    // roll back on failure instead of leaving a heart/count the server rejected.
    setMyReaction(selected ? null : kind);
    setReactionCounts((current) => ({
      ...current,
      [kind]: Math.max(0, (current[kind] ?? 0) + (selected ? -1 : previousReaction ? 0 : 1)),
    }));
    setReactionBusy(kind);
    const res = await api.post<{ counts: Record<string, number>; mine: string | null }>(
      `/playlists/${data.id}/reactions`,
      { kind },
    );
    setReactionBusy(null);
    if (!res.ok) {
      setReactionCounts(previousCounts);
      setMyReaction(previousReaction);
      setMsg(res.error ?? tr('error'));
      return;
    }
    setReactionCounts(res.data?.counts ?? {});
    setMyReaction(res.data?.mine ?? null);
  };

  const tracks = data?.items.map((item) => item.track) ?? [];

  const play = (track: Track) => {
    if (!track) return;
    player.playTrack(track, tracks);
  };

  const roleLabel = (role: PlaylistRole | null) => (
    role === 'owner' ? tr('collabRoleOwner') : role === 'viewer' ? tr('collabRoleViewer') : role === 'editor' ? tr('collabRoleEditor') : ''
  );

  const createInvite = async () => {
    if (!data) return;
    const res = await api.post<{ inviteCode: string }>(`/playlists/${data.id}/invite`, { role: 'editor' });
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    setMsg(tr('collabInviteCode', { code: res.data?.inviteCode ?? '' }));
    reload();
  };

  const revokeInvite = async () => {
    if (!data) return;
    const res = await api.del(`/playlists/${data.id}/invite`);
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    setMsg('');
    reload();
  };

  const startEditing = () => {
    if (!data) return;
    setTitle(data.title);
    setDesc(data.description ?? '');
    setIsPublic(data.isPublic);
    setEditing(true);
  };

  const saveMeta = async () => {
    if (!data) return;
    const res = await api.patch(`/playlists/${data.id}`, {
      title: title.trim(),
      description: desc.trim() ? desc.trim() : null,
      isPublic,
    });
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    setMsg(tr('playlistMetaSaved'));
    setEditing(false);
    reload();
  };

  const addMember = async () => {
    if (!data || !memberEmail.trim()) return;
    const res = await api.post(`/playlists/${data.id}/members`, { email: memberEmail.trim(), role: 'editor' });
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    setMemberEmail('');
    setMsg(tr('playlistMemberAdded'));
    reload();
  };

  const setMemberRole = async (userId: string, role: 'editor' | 'viewer') => {
    if (!data) return;
    const res = await api.patch(`/playlists/${data.id}/members/${userId}`, { role });
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    reload();
  };

  const removeMember = async (userId: string) => {
    if (!data) return;
    const res = await api.del(`/playlists/${data.id}/members/${userId}`);
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    reload();
  };

  const deletePlaylist = async () => {
    if (!data || !window.confirm(tr('playlistDeleteConfirm'))) return;
    const res = await api.del(`/playlists/${data.id}`);
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    // Keep a snapshot so the operator can undo before leaving the screen.
    setUndoDeleted({
      title: data.title,
      description: data.description,
      isPublic: data.isPublic,
      trackIds: data.items.map((item) => item.track.id),
    });
  };

  const undoDeletedPlaylist = async () => {
    if (!undoDeleted) return;
    const created = await api.post<{ playlist: { id: string } }>('/playlists', {
      title: undoDeleted.title,
      description: undoDeleted.description,
      isPublic: undoDeleted.isPublic,
    });
    if (!created.ok || !created.data?.playlist) {
      setMsg(created.error ?? tr('error'));
      return;
    }
    let added = 0;
    let failed = 0;
    for (const trackId of undoDeleted.trackIds) {
      const res = await api.post(`/playlists/${created.data.playlist.id}/items`, { trackId });
      if (res.ok) added += 1;
      else failed += 1;
    }
    setUndoDeleted(null);
    if (failed > 0) {
      // Report the partial restore instead of claiming a clean undo.
      setPartialUndo({ id: created.data.playlist.id, added, failed });
      setMsg('');
      return;
    }
    setMsg(tr('deleteUndone'));
    window.location.href = `/playlist/${created.data.playlist.id}`;
  };

  const removeItem = async (itemId: string) => {
    if (!data) return;
    const item = data.items.find((entry) => entry.id === itemId);
    const index = data.items.findIndex((entry) => entry.id === itemId);
    const res = await api.del(`/playlists/${data.id}/items/${itemId}`);
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    if (item) setUndoItem({ id: item.id, trackId: item.track.id, index: Math.max(0, index) });
    setMsg('');
    reload();
  };

  const undoItemRemove = async () => {
    if (!undoItem || !data) return;
    const added = await api.post<{ item?: { id?: string } }>(
      `/playlists/${data.id}/items`,
      { trackId: undoItem.trackId },
    );
    if (!added.ok) { setMsg(added.error ?? tr('error')); return; }
    const newItemId = added.data?.item?.id;
    if (newItemId) {
      // Re-adding puts the track at the end; restore the original slot with reorder.
      const currentIds = data.items.filter((entry) => entry.id !== undoItem.id).map((entry) => entry.id);
      const at = Math.max(0, Math.min(undoItem.index, currentIds.length));
      const itemIds = [...currentIds.slice(0, at), newItemId, ...currentIds.slice(at)];
      const reordered = await api.post(`/playlists/${data.id}/reorder`, { itemIds });
      if (!reordered.ok) {
        setUndoItem(null);
        setMsg(
          locale === 'fa'
            ? `قطعه بازگردانده شد اما جای قبلی آن برنگشت: ${reordered.error ?? tr('error')}`
            : `The track was restored but its previous position could not be restored: ${reordered.error ?? tr('error')}`,
        );
        reload();
        return;
      }
    }
    setMsg(tr('deleteUndone'));
    setUndoItem(null);
    reload();
  };

  /** Swap with the neighbour, then persist the full order in one call. */
  const moveItem = async (index: number, delta: -1 | 1) => {
    if (!data) return;
    const target = index + delta;
    if (target < 0 || target >= data.items.length) return;
    const itemIds = data.items.map((item) => item.id);
    [itemIds[index], itemIds[target]] = [itemIds[target], itemIds[index]];
    const res = await api.post(`/playlists/${data.id}/reorder`, { itemIds });
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    setMsg('');
    reload();
  };

  /** Find archive tracks to add without leaving the playlist screen. */
  const findAddable = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const q = addQuery.trim();
    if (!q) return;
    setAddError('');
    const res = await api.get<{ tracks: Track[] }>('/tracks', { q, limit: 20 });
    if (!res.ok || !res.data) {
      setAddResults([]);
      setAddSearched(false);
      setAddError(res.error ?? tr('errLoad'));
      return;
    }
    setAddResults(res.data.tracks ?? []);
    setAddSearched(true);
  };

  const addTrack = async (track: Track) => {
    const res = await api.post(`/playlists/${encodeURIComponent(id ?? '')}/items`, { trackId: track.id });
    setMsg(res.ok ? tr('trackAddedToPlaylist') : (res.error ?? tr('error')));
    if (res.ok) {
      // The chosen track has been added; a stale result list invites duplicate taps.
      setAddResults([]);
      setAddSearched(false);
      setAddQuery('');
      reload();
    }
  };

  /** Download the list as a file — M3U for any player, JSON for porting. */
  const exportList = async (format: 'm3u' | 'json') => {
    if (!data) return;
    try {
      const res = await fetch(`${API}/api/v1/playlists/${data.id}/export?format=${format}`, { headers: authHeaders() });
      if (!res.ok) { setMsg(tr('error')); return; }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${data.title.replace(/[\\/:*?"<>|\r\n]+/g, '').trim().slice(0, 60) || 'playlist'}.${format}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setMsg(tr('error'));
    }
  };

  return (
    <main id="main" className="jm-page">
      <div className="jm-page-actions" style={{ justifyContent: 'space-between' }}>
        <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
        <LocaleToggle />
      </div>

      {msg && <p style={msgStyle} role="status" aria-live="polite">{msg}</p>}

      {undoDeleted && (
        <section style={panel} aria-live="polite">
          <p style={{ marginTop: 0 }}>{tr('undoDeletePrompt')} «{undoDeleted.title}»</p>
          <button style={btn} onClick={() => void undoDeletedPlaylist()}>{tr('undo')}</button>{' '}
          <button style={btnGhost} onClick={() => { setUndoDeleted(null); window.location.href = '/'; }}>{tr('close')}</button>
        </section>
      )}
      {partialUndo && (
        <section style={panel} aria-live="polite" role="status">
          <p style={{ marginTop: 0 }}>
            {tr('playlistRestorePartial', { added: num(partialUndo.added), failed: num(partialUndo.failed) })}
          </p>
          <Link href={`/playlist/${partialUndo.id}`} style={btn}>{locale === 'fa' ? 'رفتن به پلی‌لیست' : 'Open playlist'}</Link>
          <button type="button" style={{ ...btnGhost, marginInlineStart: 8 }} onClick={() => setPartialUndo(null)}>{tr('close')}</button>
        </section>
      )}
      {undoItem && (
        <p style={{ display: 'flex', gap: 10, alignItems: 'center', color: 'var(--accent)', fontSize: 13 }}>
          <span>{tr('undoDeletePrompt')}</span>
          <button type="button" onClick={() => void undoItemRemove()} style={btnGhost}>{tr('undo')}</button>
        </p>
      )}

      {status === 'ok' && data && !undoDeleted && (
        <>
          <header className="jm-hero jm-liquid-glass" style={{ ...hero, marginTop: 14 }}>
            {tracks[0]?.coverUrl && (
              <div className="jm-hero-blur-bg" style={{ backgroundImage: `url("${tracks[0].coverUrl}")` }} />
            )}
            <div style={{ minWidth: 0, position: 'relative', zIndex: 1 }}>
              <h1 style={{ margin: 0, fontSize: 30 }}>{data.title}</h1>
              <p style={{ color: 'var(--muted)', margin: '6px 0' }}>
                <Link href={`/u/${data.owner.id}`} style={{ color: 'var(--accent)' }}>{data.owner.displayName}</Link>
                {' · '}
                {tr('trackCount', { n: num(data.items.length) })}
                {' · '}
                {data.isPublic ? tr('playlistPublic') : tr('playlistPrivate')}
                {data.role ? ` · ${roleLabel(data.role)}` : ''}
              </p>
              <div style={{ display: 'flex', gap: 6, margin: '6px 0', flexWrap: 'wrap' }} aria-label={tr('reactToPlaylist')}>
                {([['heart', tr('reactionHeart')], ['fire', tr('reactionFire')], ['star', tr('reactionStar')], ['clap', tr('reactionClap')]] as const).map(([kind, label]) => (
                  <PulseHeart
                    key={kind}
                    liked={myReaction === kind}
                    count={reactionCounts[kind] ?? 0}
                    onChange={() => void react(kind)}
                    disabled={reactionBusy !== null}
                    label={label}
                    locale={locale}
                    size={22}
                    corner={999}
                    pillColor="var(--bg)"
                    idleColor="var(--muted)"
                    textColor="var(--fg)"
                    likedColor={kind === 'heart' ? 'var(--danger-fg)' : 'var(--accent)'}
                    icon={kind === 'heart' || kind === 'star' ? kind : <span style={{ fontSize: 22, lineHeight: 1 }}>{label}</span>}
                  />
                ))}
              </div>
              {data.description && <p style={{ margin: '6px 0 0', color: 'var(--muted)' }}>{data.description}</p>}
            </div>
            <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', position: 'relative', zIndex: 1 }}>
              <button
                onClick={() => { if (tracks[0]) play(tracks[0]); }}
                disabled={tracks.length === 0}
                style={{ ...btn, borderRadius: 999 }}
              ><IconPlay size={16} /> {tr('playAll')}</button>
              <button onClick={() => void exportList('m3u')} disabled={tracks.length === 0} style={btnGhost} aria-label={tr('playlistExportM3U')}><IconDownload size={14} /> M3U</button>
              <button onClick={() => void exportList('json')} disabled={tracks.length === 0} style={btnGhost} aria-label={tr('playlistExportJSON')}><IconDownload size={14} /> JSON</button>
            </span>
          </header>

          {data.canManage && (
            <section style={panel}>
              <b>{tr('collabTitle')}</b>
              <p style={{ color: 'var(--muted)', fontSize: 12, margin: '4px 0 10px' }}>
                {tr('collabMembers', { n: num(data.members.length) })}
              </p>
              {/* Collaborators: add by email, change role, remove. The API gates all
                  three on the owner; this is the missing screen for it. */}
              <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 10px', display: 'grid', gap: 6 }}>
                {data.members.map((m) => (
                  <li key={m.userId} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ minWidth: 120 }}>{m.user.displayName}</span>
                    <select
                      aria-label={`${tr('collabTitle')}: ${m.user.displayName}`}
                      value={m.role === 'viewer' ? 'viewer' : 'editor'}
                      onChange={(e) => void setMemberRole(m.userId, e.target.value === 'viewer' ? 'viewer' : 'editor')}
                      style={{ ...input, width: 'auto', padding: '4px 8px' }}
                    >
                      <option value="editor">{tr('collabRoleEditor')}</option>
                      <option value="viewer">{tr('collabRoleViewer')}</option>
                    </select>
                    <button style={{ ...iconBtn, minWidth: 44, minHeight: 44 }} onClick={() => void removeMember(m.userId)} aria-label={`${tr('remove')}: ${m.user.displayName}`}><IconClose size={16} /></button>
                  </li>
                ))}
                {data.members.length === 0 && <li style={{ color: 'var(--muted)', fontSize: 12 }}>{tr('collabMembers', { n: num(0) })}</li>}
              </ul>
              <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
                <input
                  type="email"
                  value={memberEmail}
                  onChange={(e) => setMemberEmail(e.target.value)}
                  placeholder={tr('playlistMemberEmail')}
                  aria-label={tr('playlistMemberEmail')}
                  style={{ ...input, width: 220 }}
                />
                <button style={btnGhost} onClick={() => void addMember()} disabled={!memberEmail.trim()}>{tr('playlistMemberAdd')}</button>
              </span>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
                {data.inviteCode ? (
                  <>
                    <code style={codeChip} dir="ltr">{data.inviteCode}</code>
                    <button style={btnGhost} onClick={() => void revokeInvite()}>{tr('collabRevokeInvite')}</button>
                  </>
                ) : (
                  <button style={btnGhost} onClick={() => void createInvite()}>{tr('collabCreateInvite')}</button>
                )}
              </div>
              {!editing ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button style={btnGhost} onClick={startEditing}>{tr('playlistEditAction')}</button>
                  <button style={{ ...btnGhost, color: 'var(--danger-fg)', borderColor: 'var(--danger)' }} onClick={() => void deletePlaylist()}>{tr('playlistDelete')}</button>
                </div>
              ) : (
                <form
                  onSubmit={(e) => { e.preventDefault(); void saveMeta(); }}
                  style={{ display: 'grid', gap: 8, maxWidth: 420 }}
                >
                  <label style={{ display: 'grid', gap: 4 }}>
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>{tr('playlistTitleField')}</span>
                    <input value={title} onChange={(e) => setTitle(e.target.value)} required minLength={2} maxLength={80} style={input} />
                  </label>
                  <label style={{ display: 'grid', gap: 4 }}>
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>{tr('playlistDescField')}</span>
                    <textarea value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={500} rows={2} style={{ ...input, resize: 'vertical' }} />
                  </label>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13 }}>
                    <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
                    {tr('playlistPublicField')}
                  </label>
                  <span style={{ display: 'inline-flex', gap: 8 }}>
                    <button type="submit" style={btn}>{tr('save')}</button>
                    <button type="button" style={btnGhost} onClick={() => setEditing(false)}>{tr('cancel')}</button>
                  </span>
                </form>
              )}
            </section>
          )}

          {data.canEdit && (
            <section style={panel} aria-labelledby="jm-add-tracks">
              <h2 id="jm-add-tracks" style={{ fontSize: 18, margin: '0 0 10px' }}>{tr('addTracksTitle')}</h2>
              <form onSubmit={(e) => void findAddable(e)} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input
                  value={addQuery}
                  onChange={(e) => setAddQuery(e.target.value)}
                  placeholder={tr('searchPlaceholder')}
                  aria-label={tr('searchPlaceholder')}
                  style={input}
                />
                <button type="submit" style={btn}>{tr('search')}</button>
              </form>
              {addError && (
                <p style={{ color: 'var(--danger-fg)', fontSize: 13 }} role="alert">{addError}</p>
              )}
              {!addError && addSearched && addResults.length === 0 && (
                <p style={{ color: 'var(--muted)', fontSize: 13 }}>{tr('noAddResults')}</p>
              )}
              {addResults.length > 0 && (
                <ul className="jm-list" style={{ marginTop: 8 }}>
                  {addResults.map((track) => (
                    <li key={track.id} className="jm-row">
                      <Image src={track.coverUrl ?? '/icon.svg'} alt="" width={44} height={44} unoptimized className="jm-row-art" />
                      <div className="jm-row-main">
                        <span className="jm-row-title">{track.title}</span>
                        <span className="jm-row-sub">{track.artistName}</span>
                      </div>
                      <button className="jm-ctl jm-ctl-icon" onClick={() => void addTrack(track)} aria-label={`${tr('queueAddAction')}: ${track.title}`}><IconList size={16} /></button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <ol className="jm-list">
            {data.items.map((item, index) => (
              <li key={item.id} className="jm-row" data-active={currentId === item.track.id ? 'true' : undefined}>
                <span className="jm-row-idx">{num(index + 1)}</span>
                <Image src={item.track.coverUrl ?? '/icon.svg'} alt="" width={44} height={44} unoptimized className="jm-row-art" />
                <button
                  onClick={() => play(item.track)}
                  aria-label={`${tr('play')}: ${item.track.title}`}
                  style={{ flex: 1, minWidth: 0, textAlign: 'start', background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', fontFamily: 'inherit', padding: 0 }}
                >
                  <span className="jm-row-title">{item.track.title}</span>
                  <span className="jm-row-sub">
                    {item.track.artistName}
                    {item.track.duration ? <> · <span dir="ltr">{formatDuration(item.track.duration, locale)}</span></> : ''}
                  </span>
                </button>
                <TrackQueueMenu track={item.track} />
                <RadioButton track={item.track} style={{ ...iconBtn, padding: '4px 10px', fontSize: 12 }} />
                {data.canEdit && (
                  <span style={{ display: 'inline-flex', gap: 4 }}>
                    <button style={{ ...iconBtn, opacity: index === 0 ? 0.4 : 1 }} onClick={() => void moveItem(index, -1)} disabled={index === 0} aria-label={tr('moveUp')}><IconChevronUp size={16} /></button>
                    <button style={{ ...iconBtn, opacity: index === data.items.length - 1 ? 0.4 : 1 }} onClick={() => void moveItem(index, 1)} disabled={index === data.items.length - 1} aria-label={tr('moveDown')}><IconChevronDown size={16} /></button>
                    <button style={iconBtn} onClick={() => void removeItem(item.id)} aria-label={`${tr('remove')}: ${item.track.title}`}><IconClose size={16} /></button>
                  </span>
                )}
              </li>
            ))}
            {data.items.length === 0 && <li className="jm-row" style={{ color: 'var(--muted)' }}>{tr('playlistEmpty')}</li>}
          </ol>
        </>
      )}

      {status === 'loading' && (
        <div style={{ display: 'grid', gap: 10, marginTop: 14 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 120, borderRadius: 14 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
          <div className="jm-skeleton" style={{ height: 52 }} />
        </div>
      )}
      {status !== 'ok' && status !== 'loading' && (
        <ResourceMessage
          status={status}
          error={error}
          retry={reload}
          messages={{ notfound: 'playlistNotFound' }}
        />
      )}
    </main>
  );
}

const hero: React.CSSProperties = { display: 'flex', gap: 18, alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', margin: '22px 0 24px' };
const panel: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 16px', marginBottom: 18 };
const btn: React.CSSProperties = { background: 'var(--accent)', color: 'var(--on-accent)', border: 'none', borderRadius: 8, padding: '8px 18px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '7px 14px', cursor: 'pointer', fontFamily: 'inherit' };
const iconBtn: React.CSSProperties = { background: 'transparent', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--fg)', cursor: 'pointer', padding: 0, fontFamily: 'inherit', minWidth: 44, minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' };
const msgStyle: React.CSSProperties = { color: 'var(--accent)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
const codeChip: React.CSSProperties = { background: 'var(--bg)', border: '1px dashed var(--accent)', color: 'var(--accent)', borderRadius: 8, padding: '2px 8px', fontSize: 12 };
const input: React.CSSProperties = { background: 'var(--bg)', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '7px 10px', fontFamily: 'inherit', fontSize: 14 };
