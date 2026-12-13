'use client';

/** Public profile & insights — family profiles, follows, release radar, all from real tables. */
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { formatDuration, type Track } from '@jamiomusic/core';
import {
  Button,
  Card,
  PageHeader,
  SectionTitle,
  chip,
  field,
  listRow,
  mutedText,
} from '@jamiomusic/ui';
import Image from 'next/image';
import { LocaleToggle, useLocale } from '../i18n';
import { EqualizerBars, IconBell, IconDownload, IconMedal, IconPin, IconPlay, IconStar } from '../components/Icons';
import { usePlayer } from '../player';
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

/** A track the service worker cached for offline playback (`jm_pins`). */
type OfflinePin = { id: string; title: string; url: string };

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
  const { locale, t: tr, num, date } = useLocale();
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
  const [pins, setPins] = useState<OfflinePin[]>([]);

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

  /** Offline pins live in localStorage and the service-worker cache, so they
   *  need no network call — read them on mount and after the tab regains focus
   *  (another surface may have pinned something while we were away). */
  useEffect(() => {
    const readPins = () => {
      try {
        const raw = storageGet('jm_pins');
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        setPins(Array.isArray(parsed) ? (parsed as OfflinePin[]) : []);
      } catch {
        setPins([]);
      }
    };
    readPins();
    window.addEventListener('focus', readPins);
    return () => window.removeEventListener('focus', readPins);
  }, []);

  /** Drop a pin from the cache and the list. The player page keeps its own copy
   *  of `jm_pins`, so tell it to refresh when the tab is revisited. */
  const unpinOffline = (url: string) => {
    const next = pins.filter((p) => p.url !== url);
    setPins(next);
    try {
      storageSet('jm_pins', JSON.stringify(next));
    } catch {
      /* storage blocked — the cache entry is still dropped below */
    }
    navigator.serviceWorker?.controller?.postMessage({ type: 'jm-unpin', url });
  };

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

  const player = usePlayer();
  const playFrom = (list: Track[], index: number) => {
    const start = list[index];
    if (start) player.playTrack(start, list);
  };
  const libraryLinks = (
    <span className="jm-page-actions">
      <LocaleToggle />
      <Link href="/podcasts/offline" className="jm-ctl">پادکست‌های آفلاین</Link>
      <Link href="/feed" className="jm-ctl">{tr('feedTitle')}</Link>
      {me && <Link href={`/u/${me.id}`} className="jm-ctl">{tr('myPublicProfile')}</Link>}
      {me && <Link href={`/radio/${me.id}`} className="jm-ctl">رادیوی من</Link>}
      <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
    </span>
  );
  const header = (title: string) => (
    <PageHeader
      title={title}
      right={libraryLinks}
    />
  );

  if (!token) {
    return (
      <main id="main" className="jm-page">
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
    <main id="main" className="jm-page">
      {header(`${tr('profileTitle')}${me ? `: ${me.displayName}` : ''}`)}

      {/* Library toolbar: the personal collection is spread across several
          sections of this page; this bar is the map, using the shared
          Editorial Utility toolbar vocabulary. */}
      <div className="jm-tbar" role="navigation" aria-label="بخش‌های کتابخانه من">
        <span className="jm-tbar-label">کتابخانه من</span>
        <a className="jm-ctl" href="#jm-lib-pins">آفلاین</a>
        <a className="jm-ctl" href="#jm-lib-liked">پس‌ندیده‌ها</a>
        <a className="jm-ctl" href="#jm-lib-recent">تازه‌شنیده‌ها</a>
        <a className="jm-ctl" href="#jm-lib-playlists">پلی‌لیست‌ها</a>
        <a className="jm-ctl" href="#jm-lib-follows">خوانندگان</a>
        <Link className="jm-ctl" href="/podcasts/offline">مدیریت آفلاین</Link>
      </div>

      {me && (
        <section className="jm-liquid-glass" style={{ borderRadius: 20, padding: '20px 22px', marginBottom: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginBottom: 18 }}>
            <div style={{
              width: 60,
              height: 60,
              borderRadius: 18,
              background: 'var(--accent)',
              color: 'var(--on-accent)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 24,
              fontWeight: 800,
              flexShrink: 0,
            }}>
              {(me.displayName || 'J').slice(0, 1).toUpperCase()}
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h2 style={{ margin: 0, fontSize: 20, fontWeight: 800 }}>{me.displayName}</h2>
                <span className="jm-hero-badge">{me.role}</span>
              </div>
              <div style={{ color: 'var(--muted)', fontSize: 13, marginTop: 4 }} dir="ltr">{me.email}</div>
            </div>
          </div>
          <div className="jm-bento-grid">
            <div className="jm-stat-bento">
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>{tr('likes')}</div>
              <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4, color: 'var(--accent)' }}>{num(likes.length)}</div>
            </div>
            <div className="jm-stat-bento">
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>پخش‌های اخیر</div>
              <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{num(recent.length)}</div>
            </div>
            <div className="jm-stat-bento">
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>{tr('following')}</div>
              <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{num(follows.length)}</div>
            </div>
            <div className="jm-stat-bento">
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>نشان‌های بازشده</div>
              <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{num(badges.filter((b) => b.unlocked).length)}</div>
            </div>
          </div>
        </section>
      )}

      {badges.length > 0 && (
        <Card>
          <SectionTitle><IconMedal size={18} /> نشان‌ها و دستاوردهای شنیداری</SectionTitle>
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
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <Button type="submit" disabled={secBusy}>{tr('save')}</Button>
            <Button variant="ghost" onClick={() => void logoutEverywhere()}>{tr('logoutAll')}</Button>
            <Link href="/profile/security" style={{ color: 'var(--accent)', fontSize: 13 }}>
              {locale === 'en' ? '2FA, Passkeys & Active Sessions ↗' : 'احراز دو مرحله‌ای، Passkey و نشست‌ها ↗'}
            </Link>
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
                <button onClick={() => makeDefault(p.id)} title={tr('makeDefault')} aria-label={tr('makeDefault')} style={iconBtn}><IconStar size={16} /></button>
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
        <SectionTitle id="jm-lib-playlists">{tr('collabTitle')}</SectionTitle>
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
        <SectionTitle><IconBell size={18} /> {tr('releasesTitle')}</SectionTitle>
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
        <SectionTitle id="jm-lib-follows">{tr('followedArtistsTitle', { n: num(follows.length) })}</SectionTitle>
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
        <SectionTitle id="jm-lib-pins"><IconPin size={18} /> دانلودهای آفلاین ({num(pins.length)})</SectionTitle>
        <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>
          قطعه‌هایی که برای شنیدن بدون اینترنت روی این دستگاه ذخیره شده‌اند. مدیریت کامل پادکست‌های آفلاین در{' '}
          <Link href="/podcasts/offline" style={{ color: 'var(--accent-text)' }}>صفحه آفلاین</Link>.
        </p>
        <ul className="jm-list">
          {pins.map((p) => (
            <li key={p.url} className="jm-row">
              <span className="jm-ctl jm-ctl-icon jm-lib-offline" aria-hidden="true">
                <IconPin size={16} />
              </span>
              <div className="jm-row-main">
                <span className="jm-row-title">{p.title || p.url}</span>
                <span className="jm-row-sub">روی این دستگاه ذخیره شده</span>
              </div>
              <button
                type="button"
                className="jm-ctl jm-ctl-icon"
                aria-label={`حذف دانلود آفلاین ${p.title || p.url}`}
                title="حذف از حافظه دستگاه"
                onClick={() => unpinOffline(p.url)}
              >
                ×
              </button>
            </li>
          ))}
          {pins.length === 0 && (
            <li className="jm-row" style={mutedText}>
              هنوز چیزی برای شنیدن آفلاین ذخیره نشده است.
            </li>
          )}
        </ul>
      </Card>

      <Card>
        <SectionTitle id="jm-lib-liked">{tr('likedTitle', { n: num(likes.length) })}</SectionTitle>
        <ul className="jm-list">
          {likes.map((track) => {
            const active = player.current?.id === track.id;
            return (
              <li key={track.id} className="jm-row" data-active={active ? 'true' : undefined}>
                <Image src={track.coverUrl ?? '/icon.svg'} alt="" width={44} height={44} unoptimized className="jm-row-art" />
                <div className="jm-row-main">
                  <span className="jm-row-title">
                    <span>{track.title}</span>
                    {active && <EqualizerBars active={player.state.playing} />}
                  </span>
                  <span className="jm-row-sub">{track.artistName}</span>
                </div>
                {track.duration ? (
                  <span className="jm-row-dur" dir="ltr">{formatDuration(track.duration, locale)}</span>
                ) : null}
                <button
                  type="button"
                  className="jm-ctl jm-ctl-icon"
                  aria-label={active ? tr('nowPlaying') : `${tr('play')}: ${track.title}`}
                  onClick={() => playFrom(likes, likes.indexOf(track))}
                >
                  <IconPlay size={16} />
                </button>
              </li>
            );
          })}
          {likes.length === 0 && <li className="jm-row" style={mutedText}>{tr('nothingLiked')}</li>}
        </ul>
      </Card>

      <Card>
        <SectionTitle id="jm-lib-recent">{tr('recentPlays')}</SectionTitle>
        <ul className="jm-list">
          {recent.map((track) => {
            const active = player.current?.id === track.id;
            return (
              <li key={track.id} className="jm-row" data-active={active ? 'true' : undefined}>
                <Image src={track.coverUrl ?? '/icon.svg'} alt="" width={44} height={44} unoptimized className="jm-row-art" />
                <div className="jm-row-main">
                  <span className="jm-row-title">
                    <span>{track.title}</span>
                    {active && <EqualizerBars active={player.state.playing} />}
                  </span>
                  <span className="jm-row-sub">{track.artistName}</span>
                </div>
                {track.duration ? (
                  <span className="jm-row-dur" dir="ltr">{formatDuration(track.duration, locale)}</span>
                ) : null}
                <button
                  type="button"
                  className="jm-ctl jm-ctl-icon"
                  aria-label={active ? tr('nowPlaying') : `${tr('play')}: ${track.title}`}
                  onClick={() => playFrom(recent, recent.indexOf(track))}
                >
                  <IconPlay size={16} />
                </button>
              </li>
            );
          })}
          {recent.length === 0 && <li className="jm-row" style={mutedText}>{tr('noHistory')}</li>}
        </ul>
      </Card>
      <Card>
        <SectionTitle><IconDownload size={18} /> {tr('importTitle')}</SectionTitle>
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
