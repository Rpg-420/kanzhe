'use client';

/** Public profile & insights - family profiles, follows, release radar, all from real tables. */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { formatDuration, type Track } from '@kanzhe/core';
import {
  Button,
  Card,
  PageHeader,
  SectionTitle,
  chip,
  field,
  listRow,
  mutedText,
} from '@kanzhe/ui';
import Image from 'next/image';
import { LocaleToggle, useLocale } from '../i18n';
import { EqualizerBars, IconBell, IconCheck, IconDownload, IconMedal, IconPin, IconPlay, IconStar } from '../components/Icons';
import { usePlayer } from '../player';
import { api } from '../api';
import { clearPrivateServiceWorkerCaches } from '../sw-client';
import { openAuthHome, storageGet, storageRemove, storageSet } from '../storage';
import { ExportCard } from './export-card';
import { reconcileAudio, savedAudio, type SavedAudio } from '../offline-audio';
import { LastfmCard } from './lastfm-card';

type Profile = {
  id: string;
  name: string;
  isDefault: boolean;
  kidMode: boolean;
  _count?: { likes: number; plays: number };
};

/** A track the service worker cached for offline playback (`jm_pins`). */
type OfflinePin = SavedAudio;

type PlaylistRole = 'owner' | 'editor' | 'viewer';

type PlaylistSummary = {
  id: string;
  title: string;
  role: PlaylistRole;
  inviteCode?: string | null;
  members?: Array<{ userId: string; role: string; user: { id: string; displayName: string } }>;
};

type SectionKey = 'me' | 'playlists' | 'profiles' | 'likes' | 'recent' | 'follows' | 'notifs' | 'badges';
type SectionStatus = 'idle' | 'loading' | 'ok' | 'error' | 'unauthorized';
const IDLE_SECTIONS: Record<SectionKey, SectionStatus> = {
  me: 'idle', playlists: 'idle', profiles: 'idle', likes: 'idle',
  recent: 'idle', follows: 'idle', notifs: 'idle', badges: 'idle',
};

/** Account roles are stored as English enum codes; show a localized label. */
function accountRoleLabel(role: string, locale: 'fa' | 'en'): string {
  const labels: Record<string, { fa: string; en: string }> = {
    superadmin: { fa: 'مدیر کل', en: 'Superadmin' },
    admin: { fa: 'مدیر', en: 'Admin' },
    moderator: { fa: 'ناظر', en: 'Moderator' },
    user: { fa: 'کاربر', en: 'Listener' },
  };
  return labels[role]?.[locale] ?? role;
}

const iconBtn: React.CSSProperties = {
  background: 'transparent',
  color: 'var(--muted)',
  border: 'none',
  cursor: 'pointer',
  fontSize: 14,
  minWidth: 44,
  minHeight: 44,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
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
  minHeight: 44,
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
  const [authReady, setAuthReady] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [sections, setSections] = useState<Record<SectionKey, SectionStatus>>(IDLE_SECTIONS);
  const loadSeq = useRef(0);
  const [followMsg, setFollowMsg] = useState('');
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

  const load = useCallback(async () => {
    if (!token) return;
    const seq = loadSeq.current + 1;
    loadSeq.current = seq;
    setSignedOut(false);
    setFollowMsg('');
    setSections(Object.fromEntries(Object.keys(IDLE_SECTIONS).map((key) => [key, 'loading'])) as Record<SectionKey, SectionStatus>);

    // Phase 1: account, playlists, family profiles, follows and notifications in parallel.
    const [meS, plS, profS, folS, nS] = await Promise.allSettled([
      api.get<{ user: { id: string; displayName: string; email: string; role: string } }>('/auth/me'),
      api.get<{ playlists: PlaylistSummary[] }>('/playlists'),
      api.get<{ profiles: Profile[] }>('/profiles'),
      api.get<{ artists: { id: string; name: string }[] }>('/follows'),
      api.get<{ notifications: { trackId: string; title: string; artistName: string; at: string }[] }>('/notifications'),
    ] as const);
    if (loadSeq.current !== seq) return;

    const meR = meS.status === 'fulfilled' ? meS.value : null;
    const plR = plS.status === 'fulfilled' ? plS.value : null;
    const profR = profS.status === 'fulfilled' ? profS.value : null;
    const folR = folS.status === 'fulfilled' ? folS.value : null;
    const nR = nS.status === 'fulfilled' ? nS.value : null;

    // An expired session is a signed-out state, not a broken page.
    if (meR && meR.status === 401) {
      clearPrivateServiceWorkerCaches();
      storageRemove('jm_token');
      setToken(null);
      setSignedOut(true);
      setSections(IDLE_SECTIONS);
      window.dispatchEvent(new Event('jm-auth-changed'));
      return;
    }

    const meUser = meR?.ok && meR.data ? meR.data.user : null;
    if (meUser) setMe(meUser);

    if (plR?.ok) setPlaylists(plR.data?.playlists ?? []);
    const profs = profR?.ok ? (profR.data?.profiles ?? []) : [];
    if (profR?.ok) setProfiles(profs);
    if (folR?.ok) setFollows(folR.data?.artists ?? []);
    if (nR?.ok) setNotifs(nR.data?.notifications ?? []);

    const saved = storageGet('jm_profile');
    const pick = profs.find((p) => p.id === saved)?.id ?? profs.find((p) => p.isDefault)?.id ?? profs[0]?.id ?? null;
    setActiveProfile(pick);
    if (pick) storageSet('jm_profile', pick);

    // Phase 2: likes/history for the active profile and badges in parallel.
    const [likeS, recS, badgeS] = await Promise.allSettled([
      api.get<{ tracks: Track[] }>(pick ? `/profiles/${pick}/likes` : '/likes'),
      api.get<{ tracks: Track[] }>(pick ? `/profiles/${pick}/history` : '/recent'),
      meUser
        ? api.get<{ badges?: typeof badges }>(`/users/${encodeURIComponent(meUser.id)}/badges`)
        : Promise.resolve(null),
    ] as const);
    if (loadSeq.current !== seq) return;

    const likeR = likeS.status === 'fulfilled' ? likeS.value : null;
    const recR = recS.status === 'fulfilled' ? recS.value : null;
    const badgeR = badgeS.status === 'fulfilled' ? badgeS.value : null;
    if (likeR?.ok) setLikes(likeR.data?.tracks ?? []);
    if (recR?.ok) setRecent(recR.data?.tracks ?? []);
    if (badgeR?.ok && badgeR.data?.badges) setBadges(badgeR.data.badges);

    const next: Record<SectionKey, SectionStatus> = {
      me: meR?.ok ? 'ok' : (meR?.status === 401 ? 'unauthorized' : 'error'),
      playlists: plR?.ok ? 'ok' : (plR?.status === 401 ? 'unauthorized' : 'error'),
      profiles: profR?.ok ? 'ok' : (profR?.status === 401 ? 'unauthorized' : 'error'),
      likes: likeR?.ok ? 'ok' : (likeR?.status === 401 ? 'unauthorized' : 'error'),
      recent: recR?.ok ? 'ok' : (recR?.status === 401 ? 'unauthorized' : 'error'),
      follows: folR?.ok ? 'ok' : (folR?.status === 401 ? 'unauthorized' : 'error'),
      notifs: nR?.ok ? 'ok' : (nR?.status === 401 ? 'unauthorized' : 'error'),
      badges: !meUser || badgeR === null ? (meUser ? 'error' : 'ok') : badgeR.ok ? 'ok' : 'error',
    };
    setSections(next);
  }, [token]);

  useEffect(() => {
    const sync = () => {
      const saved = storageGet('jm_token');
      setToken(saved);
      setSignedOut(!saved);
      setAuthReady(true);
    };
    sync();
    window.addEventListener('jm-auth-changed', sync);
    return () => window.removeEventListener('jm-auth-changed', sync);
  }, []);

  useEffect(() => {
    if (authReady && token && !signedOut) void load();
  }, [authReady, token, signedOut, load]);

  /** Offline pins live in localStorage and the service-worker cache, so they
   *  need no network call - read them on mount and after the tab regains focus
   *  (another surface may have pinned something while we were away). */
  useEffect(() => {
    const readPins = () => {
      const stored = savedAudio();
      setPins(stored);
      // Reconcile against the real media cache so an evicted download does not
      // stay listed as saved; the worker event keeps other tabs in sync.
      void reconcileAudio().then(setPins).catch(() => {});
    };
    readPins();
    window.addEventListener('focus', readPins);
    window.addEventListener('jm-pins-changed', readPins);
    return () => {
      window.removeEventListener('focus', readPins);
      window.removeEventListener('jm-pins-changed', readPins);
    };
  }, []);

  /** Drop a pin from the cache and the list. The player page keeps its own copy
   *  of `jm_pins`, so tell it to refresh when the tab is revisited. */
  const unpinOffline = (url: string) => {
    const next = pins.filter((p) => p.url !== url);
    setPins(next);
    try {
      storageSet('jm_pins', JSON.stringify(next));
    } catch {
      /* storage blocked - the cache entry is still dropped below */
    }
    navigator.serviceWorker?.controller?.postMessage({ type: 'jm-unpin', url });
    window.dispatchEvent(new Event('jm-pins-changed'));
  };

  const unfollow = async (id: string) => {
    setFollowMsg('');
    const res = await api.del(`/artists/${id}/follow`);
    if (res.ok) {
      setFollows((prev) => prev.filter((artist) => artist.id !== id));
      void load();
    } else {
      setFollowMsg(res.error ?? tr('msgGenericError'));
    }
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
   * a leaked token stops working - it answers 401 when the current password is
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
    clearPrivateServiceWorkerCaches();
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
    if (res.ok) {
      setProfMsg('');
      void load();
    } else {
      setProfMsg(res.error ?? tr('msgGenericError'));
    }
  };

  const deleteProfile = async (id: string) => {
    // Deleting a family profile drops its likes and history - confirm first, the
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
    // The new playlist lives in the collab card; refresh it immediately.
    void load();
  };

  const player = usePlayer();
  const playFrom = (list: Track[], index: number) => {
    const start = list[index];
    if (start) player.playTrack(start, list);
  };
  const libraryLinks = (
    <span className="jm-page-actions">
      <LocaleToggle />
      <Link href="/podcasts/offline" className="jm-ctl">{tr('podcastOfflineLink')}</Link>
      <Link href="/feed" className="jm-ctl">{tr('feedTitle')}</Link>
      {me && <Link href={`/u/${me.id}`} className="jm-ctl">{tr('myPublicProfile')}</Link>}
      {me && <Link href={`/radio/${me.id}`} className="jm-ctl">{tr('myRadio')}</Link>}
      <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
    </span>
  );
  const header = (title: string) => (
    <PageHeader
      title={title}
      right={libraryLinks}
    />
  );

  if (!authReady) {
    return (
      <main id="main" className="jm-page">
        {header(tr('profileTitle'))}
        <div style={{ display: 'grid', gap: 12 }} role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 140, borderRadius: 20 }} />
          <div className="jm-skeleton" style={{ height: 72 }} />
          <div className="jm-skeleton" style={{ height: 160 }} />
        </div>
      </main>
    );
  }

  if (!token || signedOut) {
    return (
      <main id="main" className="jm-page">
        {header(tr('profileTitle'))}
        <p style={mutedText}>{tr('profileLoginRequired')}</p>
        <button
          type="button"
          onClick={openAuthHome}
          style={{ background: 'var(--accent)', color: 'var(--on-accent)', border: 0, borderRadius: 999, padding: '10px 22px', fontWeight: 700, cursor: 'pointer', marginBottom: 18 }}
        >
          {tr('login')}
        </button>
        {/* The account cards still render signed out - their own copy says what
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
      <div className="jm-tbar" role="navigation" aria-label={tr('libSectionsLabel')}>
        <span className="jm-tbar-label">{tr('topNavLibrary')}</span>
        <a className="jm-ctl" href="#jm-lib-pins">{tr('offline')}</a>
        <a className="jm-ctl" href="#jm-lib-liked">{tr('libLiked')}</a>
        <a className="jm-ctl" href="#jm-lib-recent">{tr('libRecent')}</a>
        <a className="jm-ctl" href="#jm-lib-playlists">{tr('libPlaylists')}</a>
        <a className="jm-ctl" href="#jm-lib-follows">{tr('libFollows')}</a>
        <Link className="jm-ctl" href="/podcasts/offline">{tr('offlineManage')}</Link>
      </div>

      {me && (
        <section className="jm-liquid-glass" style={{ borderRadius: 20, padding: '20px 22px', marginBottom: 20 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginBottom: 18 }}>
            <div style={{
              width: 60,
              height: 60,
              borderRadius: 16,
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
                <span className="jm-hero-badge">{accountRoleLabel(me.role, locale)}</span>
              </div>
              <div style={{ color: 'var(--muted)', fontSize: 13, marginTop: 4 }} dir="ltr">{me.email}</div>
            </div>
          </div>
          <div className="jm-bento-grid">
            <div className="jm-stat-bento">
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>{tr('likes')}</div>
              <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4, color: 'var(--accent)' }}>{sections.likes === 'ok' ? num(likes.length) : '…'}</div>
            </div>
            <div className="jm-stat-bento">
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>{tr('recentPlays')}</div>
              <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{sections.recent === 'ok' ? num(recent.length) : '…'}</div>
            </div>
            <div className="jm-stat-bento">
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>{tr('following')}</div>
              <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{sections.follows === 'ok' ? num(follows.length) : '…'}</div>
            </div>
            <div className="jm-stat-bento">
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>{tr('badgesOpened')}</div>
              <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{sections.badges === 'ok' ? num(badges.filter((b) => b.unlocked).length) : '…'}</div>
            </div>
          </div>
        </section>
      )}

      {(sections.badges === 'loading' || badges.length > 0) && (
        <Card>
          <SectionTitle><IconMedal size={18} /> {locale === 'fa' ? 'نشان‌ها و دستاوردهای شنیداری' : 'Listening badges and achievements'}</SectionTitle>
          {sections.badges === 'loading' ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 10 }} role="status" aria-live="polite" aria-label={tr('loading')}>
              <div className="jm-skeleton" style={{ height: 92 }} />
              <div className="jm-skeleton" style={{ height: 92 }} />
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))', gap: 10 }}>
              {badges.map((b) => (
                <div
                  key={b.id}
                  style={{
                    border: b.unlocked ? '1px solid var(--accent)' : '1px solid var(--border)',
                    borderRadius: 10,
                    padding: '10px 12px',
                    opacity: b.unlocked ? 1 : 0.65,
                    background: b.unlocked ? 'var(--accent-soft)' : 'transparent',
                  }}
                >
                  <div style={{ fontSize: 20 }}>{b.icon}</div>
                  <div style={{ fontWeight: 700, marginTop: 4 }}>{b.title}</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>{b.description}</div>
                  <div style={{ fontSize: 11, color: b.unlocked ? 'var(--accent)' : 'var(--muted)', marginTop: 6 }}>
                    {b.unlocked ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <IconCheck size={13} /> {locale === 'fa' ? 'باز شده' : 'Unlocked'}
                      </span>
                    ) : `${num(b.progress)} / ${num(b.target)}`}
                  </div>
                </div>
              ))}
            </div>
          )}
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
              {tr('securitySessionsLink')}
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
                aria-label={`${p.name} · ${tr('activateProfile')}`}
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
          {sections.profiles === 'loading' && (
            <li aria-hidden="true"><div className="jm-skeleton" style={{ height: 32, width: 180 }} /></li>
          )}
          {sections.profiles === 'error' && <li style={mutedText} role="alert">{tr('errLoad')}</li>}
          {sections.profiles === 'ok' && profiles.length === 0 && <li style={mutedText}>{tr('noProfiles')}</li>}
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
          {sections.playlists === 'loading' && (
            <li aria-hidden="true"><div className="jm-skeleton" style={{ height: 58 }} /></li>
          )}
          {sections.playlists === 'error' && <li style={mutedText} role="alert">{tr('errLoad')}</li>}
          {sections.playlists === 'ok' && playlists.length === 0 && <li style={mutedText}>{tr('collabEmpty')}</li>}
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
              <b>{n.artistName}</b> · {n.title}
              <span style={{ ...mutedText, fontSize: 12, marginInlineStart: 8 }}>{date(n.at)}</span>
            </li>
          ))}
          {sections.notifs === 'loading' && (
            <li aria-hidden="true"><div className="jm-skeleton" style={{ height: 40 }} /></li>
          )}
          {sections.notifs === 'error' && <li style={mutedText} role="alert">{tr('errLoad')}</li>}
          {sections.notifs === 'ok' && notifs.length === 0 && <li style={mutedText}>{tr('noReleases')}</li>}
        </ul>
      </Card>

      <Card>
        <SectionTitle id="jm-lib-follows">{tr('followedArtistsTitle', { n: num(follows.length) })}</SectionTitle>
        <ul style={{ listStyle: 'none', padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {follows.map((a) => (
            <li key={a.id} style={{ ...chip, display: 'flex', alignItems: 'center' }}>
              {a.name}
              <button
                onClick={() => void unfollow(a.id)}
                style={{ background: 'transparent', color: 'var(--muted)', border: 'none', cursor: 'pointer', fontSize: 14, marginInlineStart: 6, minWidth: 44, minHeight: 44, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', padding: 0 }}
                title={tr('unfollow')}
                aria-label={`${tr('unfollow')} ${a.name}`}
              >
                ×
              </button>
            </li>
          ))}
          {sections.follows === 'loading' && (
            <li aria-hidden="true"><div className="jm-skeleton" style={{ height: 32, width: 140 }} /></li>
          )}
          {sections.follows === 'error' && <li style={mutedText} role="alert">{tr('errLoad')}</li>}
          {sections.follows === 'ok' && follows.length === 0 && <li style={mutedText}>{tr('noFollows')}</li>}
        </ul>
        {followMsg && <p role="alert" style={{ color: 'var(--danger-fg)', fontSize: 13, marginBottom: 0 }}>{followMsg}</p>}
      </Card>

      <Card>
        <SectionTitle>{activeName ? tr('statsTitleProfile', { name: activeName }) : tr('statsTitleMe')}</SectionTitle>
        <p style={mutedText}>
          {tr('statsCounts', { likes: num(likes.length), recent: num(recent.length) })}
        </p>
      </Card>

      <Card>
        <SectionTitle id="jm-lib-pins"><IconPin size={18} /> {tr('offlinePinsTitle', { n: num(pins.length) })}</SectionTitle>
        <p style={{ ...mutedText, fontSize: 12, marginTop: 0 }}>
          {tr('offlinePinsHintPrefix')}{' '}
          <Link href="/podcasts/offline" style={{ color: 'var(--accent-text)' }}>{tr('offlinePageLink')}</Link>{tr('offlinePinsHintSuffix')}
        </p>
        <ul className="jm-list">
          {pins.map((p) => (
            <li key={p.url} className="jm-row">
              <span className="jm-ctl jm-ctl-icon jm-lib-offline" aria-hidden="true">
                <IconPin size={16} />
              </span>
              <div className="jm-row-main">
                <span className="jm-row-title">{p.title || p.url}</span>
                <span className="jm-row-sub">{tr('savedOnDevice')}</span>
              </div>
              <button
                type="button"
                className="jm-ctl"
                aria-label={`${tr('play')}: ${p.title || p.url}`}
                onClick={() => player.playTrack(p.track ?? { id: p.id, title: p.title, artistName: '', streamUrl: p.url, duration: 0, coverUrl: '' })}
              >
                <IconPlay size={15} /> {tr('play')}
              </button>
              <button
                type="button"
                className="jm-ctl jm-ctl-icon"
                aria-label={tr('removeOfflineDownload', { title: p.title || p.url })}
                title={tr('removeFromDevice')}
                onClick={() => unpinOffline(p.url)}
              >
                ×
              </button>
            </li>
          ))}
          {pins.length === 0 && (
            <li className="jm-row" style={mutedText}>
              {tr('offlineEmpty')}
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
          {sections.likes === 'loading' && (
            <li className="jm-row" aria-hidden="true"><div className="jm-skeleton" style={{ height: 44, width: '100%' }} /></li>
          )}
          {sections.likes === 'error' && <li className="jm-row" style={mutedText} role="alert">{tr('errLoad')}</li>}
          {sections.likes === 'ok' && likes.length === 0 && <li className="jm-row" style={mutedText}>{tr('nothingLiked')}</li>}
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
          {sections.recent === 'loading' && (
            <li className="jm-row" aria-hidden="true"><div className="jm-skeleton" style={{ height: 44, width: '100%' }} /></li>
          )}
          {sections.recent === 'error' && <li className="jm-row" style={mutedText} role="alert">{tr('errLoad')}</li>}
          {sections.recent === 'ok' && recent.length === 0 && <li className="jm-row" style={mutedText}>{tr('noHistory')}</li>}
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
