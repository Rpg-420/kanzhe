'use client';

/** Public profile & insights — family profiles, follows, release radar, all from real tables. */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { Track } from '@jamiomusic/core';
import {
  Button,
  Card,
  MutedText,
  PageHeader,
  SectionTitle,
  chip,
  field,
  listRow,
  mutedText,
  pageWrap,
} from '@jamiomusic/ui';
import { LocaleToggle, useLocale } from '../i18n';
import { api } from '../api';
import { storageGet, storageRemove, storageSet } from '../storage';
import { ExportCard } from './export-card';
import { LastfmCard } from './lastfm-card';

type Profile = {
  id: string;
  name: string;
  isDefault: boolean;
  kidMode: boolean;
  _count?: { likes: number; plays: number };
};

type PlaylistRole = 'owner' | 'editor' | 'viewer';

type PlaylistSummary = {
  id: string;
  title: string;
  role: PlaylistRole;
  inviteCode?: string | null;
  members?: Array<{ userId: string; role: string; user: { id: string; displayName: string } }>;
};

const iconBtn: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--muted)',
  border: 'none',
  cursor: 'pointer',
  fontSize: 14,
};

const miniBtn: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--fg)',
  border: '1px solid var(--border)',
  borderRadius: 8,
  padding: '3px 9px',
  cursor: 'pointer',
  fontSize: 12,
  fontFamily: 'inherit',
};

const codeChip: React.CSSProperties = {
  background: 'var(--bg)',
  border: '1px dashed var(--accent)',
  color: 'var(--accent)',
  borderRadius: 8,
  padding: '2px 8px',
  fontSize: 12,
};

export default function ProfilePage() {
  const { t: tr, num, date } = useLocale();
  const [token, setToken] = useState<string | null>(null);
  const [me, setMe] = useState<{ id: string; displayName: string; email: string; role: string } | null>(null);
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [joinCode, setJoinCode] = useState('');
  const [collabMsg, setCollabMsg] = useState('');
  const [likes, setLikes] = useState<Track[]>([]);
  const [recent, setRecent] = useState<Track[]>([]);
  const [follows, setFollows] = useState<Array<{ id: string; name: string }>>([]);
  const [notifs, setNotifs] = useState<Array<{ trackId: string; title: string; artistName: string; at: string }>>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [activeProfile, setActiveProfile] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [profMsg, setProfMsg] = useState('');
  const [impTitle, setImpTitle] = useState('');
  const [impText, setImpText] = useState('');
  const [impMsg, setImpMsg] = useState('');
  const [secMsg, setSecMsg] = useState('');
  const [secBusy, setSecBusy] = useState(false);
  /** One-time token the Telegram bot hands out for /linktoken. */
  const [tgToken, setTgToken] = useState('');
  const [tgMsg, setTgMsg] = useState('');
  const [tgBusy, setTgBusy] = useState(false);
  const [badges, setBadges] = useState<Array<{ id: string; icon: string; title: string; description: string; unlocked: boolean; progress: number; target: number }>>([]);

  useEffect(() => {
    if (!me?.id) return;
    void api.get<{ badges?: typeof badges }>(`/users/${encodeURIComponent(me.id)}/badges`).then((res) => {
      if (res.ok && res.data?.badges) setBadges(res.data.badges);
    });
  }, [me?.id]);

  const load = useCallback(async () => {
    if (!token) return;
    const meR = await api.get<{ user: { id: string; displayName: string; email: string; role: string } }>('/auth/me');
    if (meR.ok && meR.data) setMe(meR.data.user);

    // Owned + shared playlists; the API adds the caller's role and hides invite
    // codes from everyone but the owner.
    const plR = await api.get<{ playlists: PlaylistSummary[] }>('/playlists');
    if (plR.ok) setPlaylists(plR.data?.playlists ?? []);

    // Family profiles: resolve the active one (saved pick → default → first).
    const profR = await api.get<{ profiles: Profile[] }>('/profiles');
    const profs = profR.ok ? (profR.data?.profiles ?? []) : [];
    if (profR.ok) setProfiles(profs);
    const saved = storageGet('jm_profile');
    const pick = profs.find((p) => p.id === saved)?.id ?? profs.find((p) => p.isDefault)?.id ?? profs[0]?.id ?? null;
    setActiveProfile(pick);
    if (pick) storageSet('jm_profile', pick);

    // Likes/history come from the active profile when there is one.
    const likeR = await api.get<{ tracks: Track[] }>(pick ? `/profiles/${pick}/likes` : '/likes');
    if (likeR.ok) setLikes(likeR.data?.tracks ?? []);
    const recR = await api.get<{ tracks: Track[] }>(pick ? `/profiles/${pick}/history` : '/recent');
    if (recR.ok) setRecent(recR.data?.tracks ?? []);
    const folR = await api.get<{ artists: { id: string; name: string }[] }>('/follows');
    if (folR.ok) setFollows(folR.data?.artists ?? []);
    const nR = await api.get<{ notifications: { trackId: string; title: string; artistName: string; at: string }[] }>('/notifications');
    if (nR.ok) setNotifs(nR.data?.notifications ?? []);
  }, [token]);

  useEffect(() => {
    const saved = storageGet('jm_token');
    if (!saved) return;
    setToken(saved);
    load();
  }, [load]);

  const unfollow = async (id: string) => {
    const res = await api.del(`/artists/${id}/follow`);
    if (res.ok) load();
  };

  const switchProfile = (id: string) => {
    setActiveProfile(id);
    storageSet('jm_profile', id);
    // The home page caches the active profile: tell it, or its header select and
    // hearts keep showing the previous member until a full reload.
    window.dispatchEvent(new Event('jm-profile-changed'));
    load();
  };

  /** Link the Telegram chat the bot just gave us a one-time token for. */
  const linkTelegram = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = tgToken.trim();
    if (!value) return;
    setTgBusy(true);
    const res = await api.post<{ ok: true }>('/me/telegram/linktoken', { token: value });
    setTgBusy(false);
    if (!res.ok) {
      setTgMsg(res.error ?? tr('tgLinkError'));
      return;
    }
    setTgMsg(tr('tgLinkSuccess'));
    setTgToken('');
  };

  /**
   * Change password. The API keeps this session and revokes every other one, so
   * a leaked token stops working — it answers 401 when the current password is
   * wrong (a 400 carries its own Persian reason, e.g. too short).
   */
  const changePassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const currentPassword = String(form.get('currentPassword') ?? '');
    const newPassword = String(form.get('newPassword') ?? '');
    if (!currentPassword || !newPassword) return;
    setSecBusy(true);
    const res = await api.post<{ ok: true }>('/auth/password', { currentPassword, newPassword });
    setSecBusy(false);
    if (!res.ok) {
      setSecMsg(res.status === 401 ? tr('passwordWrong') : (res.error ?? tr('msgGenericError')));
      return;
    }
    // `currentTarget` is null after the await, so the element was captured above.
    formEl.reset();
    setSecMsg(tr('passwordChanged'));
  };

  /** Revoke every session (this one included), then send the browser home. */
  const logoutEverywhere = async () => {
    if (!window.confirm(tr('logoutAllConfirm'))) return;
    const res = await api.post('/auth/logout-all');
    if (!res.ok) { setSecMsg(res.error ?? tr('msgGenericError')); return; }
    storageRemove('jm_token');
    setToken(null);
    // The player stops pushing DeviceSync once the token is gone.
    window.dispatchEvent(new Event('jm-auth-changed'));
    setSecMsg(tr('logoutAllDone'));
  };

  const createProfile = async () => {
    if (!newName.trim()) return;
    const res = await api.post<{ profile: { name: string } }>('/profiles', { name: newName.trim() });
    if (!res.ok) { setProfMsg(res.error ?? tr('profileCreateError')); return; }
    setProfMsg(tr('profileCreated', { name: res.data?.profile.name ?? '' }));
    setNewName('');
    load();
  };

  const makeDefault = async (id: string) => {
    const res = await api.post(`/profiles/${id}/default`);
    if (res.ok) load();
  };

  const deleteProfile = async (id: string) => {
    // Deleting a family profile drops its likes and history — confirm first, the
    // row is gone with no undo.
    const name = profiles.find((p) => p.id === id)?.name ?? '';
    if (!window.confirm(tr('profileDeleteConfirm', { name }))) return;
    const res = await api.del(`/profiles/${id}`);
    if (!res.ok) { setProfMsg(res.error ?? tr('profileDeleteError')); return; }
    setProfMsg('');
    load();
  };

  const roleLabel = (role: PlaylistRole) => (
    role === 'owner' ? tr('collabRoleOwner') : role === 'viewer' ? tr('collabRoleViewer') : tr('collabRoleEditor')
  );

  const createInvite = async (id: string) => {
    const res = await api.post<{ inviteCode: string }>(`/playlists/${id}/invite`, { role: 'editor' });
    if (!res.ok) { setCollabMsg(res.error ?? tr('error')); return; }
    setCollabMsg(tr('collabInviteCode', { code: res.data?.inviteCode ?? '' }));
    load();
  };

  const revokeInvite = async (id: string) => {
    const res = await api.del(`/playlists/${id}/invite`);
    if (!res.ok) { setCollabMsg(res.error ?? tr('error')); return; }
    setCollabMsg('');
    load();
  };

  const joinPlaylist = async () => {
    const code = joinCode.trim();
    if (!code) return;
    const res = await api.post<{ playlist: { id: string; title: string } }>('/playlists/join', { code });
    if (!res.ok) { setCollabMsg(res.error ?? tr('collabJoinError')); return; }
    setCollabMsg(tr('collabJoinSuccess', { title: res.data?.playlist.title ?? '' }));
    setJoinCode('');
    load();
  };

  const leavePlaylist = async (id: string) => {
    if (!me) return;
    const res = await api.del(`/playlists/${id}/members/${me.id}`);
    if (!res.ok) { setCollabMsg(res.error ?? tr('error')); return; }
    setCollabMsg('');
    load();
  };

  const importPlaylist = async () => {
    if (!impText.trim()) return;
    const res = await api.post<{ playlist: { title: string }; matched: unknown[]; unmatched: unknown[] }>('/playlists/import', { title: impTitle, text: impText });
    if (!res.ok) { setImpMsg(res.error ?? tr('importError')); return; }
    const unmatched = (res.data?.unmatched ?? []).length;
    setImpMsg(
      tr('imported', { title: res.data?.playlist.title ?? '', matched: num((res.data?.matched ?? []).length) }) +
        (unmatched ? tr('unmatchedSuffix', { n: num(unmatched) }) : ''),
    );
    setImpText('');
    setImpTitle('');
  };

  const header = (title: string) => (
    <PageHeader
      title={title}
      right={(
        <span style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <LocaleToggle />
          <Link href="/feed" style={{ color: 'var(--accent)' }}>{tr('feedTitle')}</Link>
          {me && <Link href={`/u/${me.id}`} style={{ color: 'var(--accent)' }}>{tr('myPublicProfile')}</Link>}
          {me && <Link href={`/radio/${me.id}`} style={{ color: 'var(--accent)' }}>📻 رادیوی من</Link>}
          <Link href="/" style={{ color: 'var(--accent)' }}>{tr('backToPlayer')}</Link>
        </span>
      )}
    />
  );

  if (!token) {
    return (
      <main id="main" style={pageWrap}>
        {header(tr('profileTitle'))}
        <p style={mutedText}>{tr('profileLoginRequired')}</p>
        {/* The account cards still render signed out — their own copy says what
            a signed-out visitor sees instead of a button that can only 401. */}
        <ExportCard signedIn={false} />
        <LastfmCard signedIn={false} />
        <Card>
          <SectionTitle>{tr('tgSectionTitle')}</SectionTitle>
          <p style={mutedText}>{tr('profileLoginRequired')}</p>
        </Card>
      </main>
    );
  }

  const activeName = profiles.find((p) => p.id === activeProfile)?.name;

  return (
    <main id="main" style={pageWrap}>
      {header(`${tr('profileTitle')}${me ? `: ${me.displayName}` : ''}`)}

      {badges.length > 0 && (
        <Card>
          <SectionTitle>🏅 نشان‌ها و دستاوردهای شنیداری</SectionTitle>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 10 }}>
            {badges.map((b) => (
              <div
                key={b.id}
                style={{
                  border: b.unlocked ? '1px solid var(--accent)' : '1px solid var(--border)',
                  borderRadius: 10,
                  padding: '10px 12px',
                  opacity: b.unlocked ? 1 : 0.65,
                  background: b.unlocked ? 'rgba(232,163,61,.08)' : 'transparent',
                }}
              >
                <div style={{ fontSize: 20 }}>{b.icon}</div>
                <div style={{ fontWeight: 700, marginTop: 4 }}>{b.title}</div>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{b.description}</div>
                <div style={{ fontSize: 11, color: b.unlocked ? 'var(--accent)' : 'var(--muted)', marginTop: 6 }}>
                  {b.unlocked ? '✓ باز شده' : `${num(b.progress)} / ${num(b.target)}`}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      <Card>
        <SectionTitle>{tr('securityTitle')}</SectionTitle>
        <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>{tr('securityDesc')}</p>
        <form onSubmit={(e) => { void changePassword(e); }} style={{ display: 'grid', gap: 8, maxWidth: 380 }}>
          <input
            name="currentPassword"
            type="password"
            autoComplete="current-password"
            placeholder={tr('currentPassword')}
            aria-label={tr('currentPassword')}
            required
            style={field}
          />
          <input
            name="newPassword"
            type="password"
            autoComplete="new-password"
            minLength={8}
            placeholder={tr('newPassword')}
            aria-label={tr('newPassword')}
            required
            style={field}
          />
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button type="submit" disabled={secBusy}>{tr('save')}</Button>
            <Button variant="ghost" onClick={() => void logoutEverywhere()}>{tr('logoutAll')}</Button>
          </div>
        </form>
        {secMsg && <p style={{ color: 'var(--accent)', fontSize: 13, marginBottom: 0 }} role="status" aria-live="polite">{secMsg}</p>}
      </Card>

      {/* Telegram chat linking: the bot issues a one-time token (via /linktoken
          on the platform) that this form redeems against the user's session. */}
      <Card>
        <SectionTitle>{tr('tgSectionTitle')}</SectionTitle>
        <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>
          {tr('tgLinkHelp')}
        </p>
        <form onSubmit={(e) => { void linkTelegram(e); }} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', maxWidth: 460 }}>
          <input
            value={tgToken}
            onChange={(e) => setTgToken(e.target.value)}
            placeholder={tr('tgTokenPlaceholder')}
            aria-label={tr('tgTokenLabel')}
            autoComplete="off"
            dir="ltr"
            required
            style={{ ...field, flex: 1, minWidth: 180 }}
          />
          <Button type="submit" disabled={tgBusy || !tgToken.trim()}>
            {tr('tgLinkAction')}
          </Button>
        </form>
        {tgMsg && <p style={{ color: 'var(--accent)', fontSize: 13, marginBottom: 0 }} role="status" aria-live="polite" dir="auto">{tgMsg}</p>}
      </Card>

      {/* Account section: the library export and the Last.fm link. */}
      <ExportCard signedIn />
      <LastfmCard signedIn />

      <Card>
        <SectionTitle>{tr('familyTitle')}</SectionTitle>
        <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>{tr('familyDesc')}</p>
        <ul style={{ listStyle: 'none', padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {profiles.map((p) => (
            <li key={p.id} style={{ ...chip, display: 'flex', alignItems: 'center', gap: 6 }}>
              <button
                onClick={() => switchProfile(p.id)}
                aria-pressed={p.id === activeProfile}
                aria-label={`${p.name} — ${tr('activateProfile')}`}
                style={{
                  background: 'transparent',
                  border: 'none',
                  cursor: 'pointer',
                  fontWeight: p.id === activeProfile ? 700 : 400,
                  color: p.id === activeProfile ? 'var(--accent)' : 'var(--fg)',
                  fontFamily: 'inherit',
                }}
              >
                {p.name}{p.isDefault ? ` ${tr('defaultTag')}` : ''}{p.kidMode ? ` · ${tr('kidTag')}` : ''}
              </button>
              {!p.isDefault && (
                <button onClick={() => makeDefault(p.id)} title={tr('makeDefault')} aria-label={tr('makeDefault')} style={iconBtn}>☆</button>
              )}
              {!p.isDefault && (
                <button onClick={() => deleteProfile(p.id)} title={tr('deleteAction')} aria-label={`${tr('deleteAction')} ${p.name}`} style={iconBtn}>×</button>
              )}
            </li>
          ))}
          {profiles.length === 0 && <li style={mutedText}>{tr('noProfiles')}</li>}
        </ul>
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={tr('newMemberPlaceholder')}
            aria-label={tr('newMemberPlaceholder')}
            style={{ ...field, flex: 1 }}
          />
          <Button onClick={createProfile}>{tr('add')}</Button>
        </div>
        {profMsg && <p style={{ color: 'var(--accent)', fontSize: 13, marginBottom: 0 }} role="status" aria-live="polite">{profMsg}</p>}
      </Card>

      <Card>
        <SectionTitle>{tr('collabTitle')}</SectionTitle>
        <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>{tr('collabDesc')}</p>
        <ul style={{ listStyle: 'none', padding: 0, display: 'grid', gap: 8, margin: 0 }}>
          {playlists.map((p) => (
            <li key={p.id} style={{ border: '1px solid var(--border)', borderRadius: 10, padding: '8px 10px' }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <span>
                  <Link href={`/playlist/${p.id}`} style={{ color: 'var(--fg)', fontWeight: 700 }}>{p.title}</Link>{' '}
                  <span style={{ ...mutedText, fontSize: 11 }}>{roleLabel(p.role)}</span>
                </span>
                <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  {p.role === 'owner' ? (
                    p.inviteCode ? (
                      <>
                        <code style={codeChip} dir="ltr">{p.inviteCode}</code>
                        <button style={miniBtn} onClick={() => void revokeInvite(p.id)}>{tr('collabRevokeInvite')}</button>
                      </>
                    ) : (
                      <button style={miniBtn} onClick={() => void createInvite(p.id)}>{tr('collabCreateInvite')}</button>
                    )
                  ) : (
                    <button style={miniBtn} onClick={() => void leavePlaylist(p.id)}>{tr('collabLeave')}</button>
                  )}
                </span>
              </div>
              <div style={{ ...mutedText, fontSize: 11, marginTop: 4 }}>
                {tr('collabMembers', { n: num(p.members?.length ?? 0) })}
                {p.members && p.members.length > 0
                  ? ` · ${p.members.map((m) => m.user.displayName).join(tr('listSeparator'))}`
                  : ''}
              </div>
            </li>
          ))}
          {playlists.length === 0 && <li style={mutedText}>{tr('collabEmpty')}</li>}
        </ul>
        <form
          onSubmit={(e) => { e.preventDefault(); void joinPlaylist(); }}
          style={{ display: 'flex', gap: 8, marginTop: 12 }}
        >
          <input
            value={joinCode}
            onChange={(e) => setJoinCode(e.target.value)}
            placeholder={tr('collabJoinPlaceholder')}
            aria-label={tr('collabJoinTitle')}
            autoComplete="off"
            style={{ ...field, flex: 1 }}
          />
          <Button onClick={() => void joinPlaylist()} disabled={!joinCode.trim()}>{tr('collabJoinAction')}</Button>
        </form>
        {collabMsg && <p style={{ color: 'var(--accent)', fontSize: 13, marginBottom: 0 }} role="status" aria-live="polite">{collabMsg}</p>}
      </Card>

      <Card>
        <SectionTitle>{tr('releasesTitle')}</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {notifs.map((n) => (
            <li key={n.trackId} style={listRow}>
              <b>{n.artistName}</b> — {n.title}
              <span style={{ ...mutedText, fontSize: 12, marginInlineStart: 8 }}>{date(n.at)}</span>
            </li>
          ))}
          {notifs.length === 0 && <li style={mutedText}>{tr('noReleases')}</li>}
        </ul>
      </Card>

      <Card>
        <SectionTitle>{tr('followedArtistsTitle', { n: num(follows.length) })}</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {follows.map((a) => (
            <li key={a.id} style={{ ...chip, display: 'flex', alignItems: 'center' }}>
              {a.name}
              <button
                onClick={() => unfollow(a.id)}
                style={{ background: 'transparent', color: 'var(--muted)', border: 'none', cursor: 'pointer', fontSize: 14, marginInlineStart: 6 }}
                title={tr('unfollow')}
                aria-label={`${tr('unfollow')} ${a.name}`}
              >
                ×
              </button>
            </li>
          ))}
          {follows.length === 0 && <li style={mutedText}>{tr('noFollows')}</li>}
        </ul>
      </Card>

      <Card>
        <SectionTitle>{activeName ? tr('statsTitleProfile', { name: activeName }) : tr('statsTitleMe')}</SectionTitle>
        <p style={mutedText}>
          {tr('statsCounts', { likes: num(likes.length), recent: num(recent.length) })}
        </p>
      </Card>

      <Card>
        <SectionTitle>{tr('likedTitle', { n: num(likes.length) })}</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {likes.map((track) => <li key={track.id} style={listRow}>♪ {track.title} — <MutedText>{track.artistName}</MutedText></li>)}
          {likes.length === 0 && <li style={mutedText}>{tr('nothingLiked')}</li>}
        </ul>
      </Card>

      <Card>
        <SectionTitle>{tr('recentPlays')}</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0 }}>
          {recent.map((track) => <li key={track.id} style={listRow}>{track.title} — <MutedText>{track.artistName}</MutedText></li>)}
          {recent.length === 0 && <li style={mutedText}>{tr('noHistory')}</li>}
        </ul>
      </Card>
      <Card>
        <SectionTitle>{tr('importTitle')}</SectionTitle>
        <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>{tr('importDesc')}</p>
        <input
          value={impTitle}
          onChange={(e) => setImpTitle(e.target.value)}
          placeholder={tr('importNamePlaceholder')}
          aria-label={tr('importNamePlaceholder')}
          style={{ ...field, marginBottom: 8 }}
        />
        <textarea
          value={impText}
          onChange={(e) => setImpText(e.target.value)}
          placeholder={tr('importTextPlaceholder')}
          aria-label={tr('importTextPlaceholder')}
          rows={5}
          style={{ ...field, width: '100%', boxSizing: 'border-box', marginBottom: 8 }}
        />
        <Button onClick={importPlaylist}>{tr('importAction')}</Button>
        {impMsg && <p style={{ color: 'var(--accent)', fontSize: 13, marginBottom: 0 }} role="status" aria-live="polite">{impMsg}</p>}
      </Card>
    </main>
  );
}
