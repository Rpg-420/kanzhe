'use client';

/**
 * Playlist page — public lists are readable by anyone with the link, private
 * ones only by their owner/collaborators (the API enforces the role). The owner
 * manages the invite code and collaborators here; everyone else gets the role
 * they were granted.
 */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { formatDuration, type Track } from '@jamiomusic/core';
import { LocaleToggle, useLocale } from '../../i18n';
import { usePlayer } from '../../player';
import { api } from '../../api';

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
  const [data, setData] = useState<PlaylistData | null>(null);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState('');

  useEffect(() => { params.then((p) => setId(p.id)); }, [params]);

  const load = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    const res = await api.get<{ playlist: PlaylistData }>(`/playlists/${encodeURIComponent(id)}`);
    setData(res.ok ? res.data?.playlist ?? null : null);
    setLoading(false);
  }, [id]);

  useEffect(() => { void load(); }, [load]);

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
    void load();
  };

  const revokeInvite = async () => {
    if (!data) return;
    const res = await api.del(`/playlists/${data.id}/invite`);
    if (!res.ok) { setMsg(res.error ?? tr('error')); return; }
    setMsg('');
    void load();
  };

  return (
    <main id="main" style={wrap}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        <LocaleToggle />
      </div>

      {msg && <p style={msgStyle} role="status" aria-live="polite">{msg}</p>}

      {data && (
        <>
          <header style={hero}>
            <div style={{ minWidth: 0 }}>
              <h1 style={{ margin: 0, fontSize: 30 }}>{data.title}</h1>
              <p style={{ color: 'var(--muted)', margin: '6px 0' }}>
                <Link href={`/u/${data.owner.id}`} style={{ color: 'var(--accent)' }}>{data.owner.displayName}</Link>
                {' · '}
                {tr('trackCount', { n: num(data.items.length) })}
                {' · '}
                {data.isPublic ? tr('playlistPublic') : tr('playlistPrivate')}
                {data.role ? ` · ${roleLabel(data.role)}` : ''}
              </p>
              {data.description && <p style={{ margin: '6px 0 0', color: 'var(--muted)' }}>{data.description}</p>}
            </div>
            <button
              onClick={() => { if (tracks[0]) play(tracks[0]); }}
              disabled={tracks.length === 0}
              style={btn}
            >▶ {tr('playAll')}</button>
          </header>

          {data.canManage && (
            <section style={panel}>
              <b>{tr('collabTitle')}</b>
              <p style={{ color: 'var(--muted)', fontSize: 12, margin: '4px 0 10px' }}>
                {tr('collabMembers', { n: num(data.members.length) })}
                {data.members.length > 0
                  ? ` · ${data.members.map((m) => `${m.user.displayName} (${m.role})`).join(tr('listSeparator'))}`
                  : ''}
              </p>
              {data.inviteCode ? (
                <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <code style={codeChip} dir="ltr">{data.inviteCode}</code>
                  <button style={btnGhost} onClick={() => void revokeInvite()}>{tr('collabRevokeInvite')}</button>
                </span>
              ) : (
                <button style={btnGhost} onClick={() => void createInvite()}>{tr('collabCreateInvite')}</button>
              )}
            </section>
          )}

          <ol style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 6 }}>
            {data.items.map((item, index) => (
              <li key={item.id} style={{ ...row, background: currentId === item.track.id ? 'var(--card)' : undefined }}>
                <span style={{ color: 'var(--muted)', fontSize: 12, width: 24 }}>{num(index + 1)}</span>
                <button
                  onClick={() => play(item.track)}
                  aria-label={`${tr('play')}: ${item.track.title}`}
                  style={{ ...inlineBtn, flex: 1 }}
                >
                  <span style={{ fontWeight: 600 }}>{item.track.title}</span>
                  <span style={{ color: 'var(--muted)', fontSize: 13 }}>
                    {item.track.artistName}
                    {item.track.duration ? ` · ${formatDuration(item.track.duration, locale)}` : ''}
                  </span>
                </button>
              </li>
            ))}
            {data.items.length === 0 && <li style={{ color: 'var(--muted)' }}>{tr('playlistEmpty')}</li>}
          </ol>
        </>
      )}

      {!data && !loading && <p style={{ color: 'var(--muted)' }}>{tr('playlistNotFound')}</p>}
    </main>
  );
}

const wrap: React.CSSProperties = { maxWidth: 780, marginInline: 'auto', padding: '36px 20px 120px' };
const hero: React.CSSProperties = { display: 'flex', gap: 18, alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', margin: '22px 0 24px' };
const panel: React.CSSProperties = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '12px 16px', marginBottom: 18 };
const btn: React.CSSProperties = { background: 'var(--accent)', color: '#04211d', border: 'none', borderRadius: 8, padding: '8px 18px', fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' };
const btnGhost: React.CSSProperties = { background: 'transparent', color: 'var(--fg)', border: '1px solid var(--border)', borderRadius: 8, padding: '7px 14px', cursor: 'pointer', fontFamily: 'inherit' };
const row: React.CSSProperties = { display: 'flex', gap: 10, alignItems: 'center', padding: '8px 10px', borderRadius: 10 };
const inlineBtn: React.CSSProperties = { background: 'transparent', border: 'none', color: 'var(--fg)', cursor: 'pointer', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2, fontFamily: 'inherit' };
const msgStyle: React.CSSProperties = { color: 'var(--accent)', background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: '8px 14px' };
const codeChip: React.CSSProperties = { background: 'var(--bg)', border: '1px dashed var(--accent)', color: 'var(--accent)', borderRadius: 8, padding: '2px 8px', fontSize: 12 };
