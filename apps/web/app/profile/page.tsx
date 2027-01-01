'use client';

import studio from '../catalog-studio.module.css';
/** Public profile & insights - family profiles, follows, release radar, all from real tables. */
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { formatDuration, type Track } from '@kanzhe/core';
import { field } from '@kanzhe/ui';
import Image from 'next/image';
import { LocaleToggle, useLocale } from '../i18n';
import {
  EqualizerBars,
  IconBell,
  IconChat,
  IconCheck,
  IconClock,
  IconClose,
  IconCrown,
  IconDownload,
  IconExternal,
  IconFlame,
  IconHeadphones,
  IconHeart,
  IconLayers,
  IconList,
  IconLock,
  IconMedal,
  IconMic,
  IconMoon,
  IconMusic,
  IconPin,
  IconPlay,
  IconRadio,
  IconSettings,
  IconShield,
  IconStar,
  IconUser,
  IconUsers,
} from '../components/Icons';
import { usePlayer } from '../player';
import { api } from '../api';
import { clearPrivateServiceWorkerCaches } from '../sw-client';
import { openAuthModal, storageGet, storageRemove, storageSet } from '../storage';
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

type MeAccount = {
  id: string;
  displayName: string;
  email: string;
  role: string;
  kind?: string;
  username?: string | null;
  phone?: string | null;
  phoneVerifiedAt?: string | null;
  googleLinked?: boolean;
  githubLinked?: boolean;
  telegramLinked?: boolean;
  showActivity?: boolean;
  totpEnabled?: boolean;
  createdAt?: string;
};

const LIST_PREVIEW = 5;

type PlaylistRole = 'owner' | 'editor' | 'viewer';

type PlaylistSummary = {
  id: string;
  title: string;
  role: PlaylistRole;
  inviteCode?: string | null;
  members?: Array<{ userId: string; role: string; user: { id: string; displayName: string } }>;
};

type ProfileNotif = {
  type?: 'release' | 'notice';
  noticeId?: string;
  trackId?: string;
  title: string;
  body?: string | null;
  artistName?: string;
  href?: string | null;
  tone?: string;
  at: string;
};

type SectionKey = 'me' | 'playlists' | 'profiles' | 'likes' | 'recent' | 'follows' | 'notifs' | 'badges';
type ProfileTab = 'library' | 'account';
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

export default function ProfilePage() {
  const { locale, t: tr, num, date } = useLocale();
  const [token, setToken] = useState<string | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [sections, setSections] = useState<Record<SectionKey, SectionStatus>>(IDLE_SECTIONS);
  const loadSeq = useRef(0);
  const [followMsg, setFollowMsg] = useState('');
  const [me, setMe] = useState<MeAccount | null>(null);
  const [providers, setProviders] = useState<{ google: boolean; github: boolean }>({ google: false, github: false });
  const [profileMsg, setProfileMsg] = useState('');
  const [profileErr, setProfileErr] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);
  const [displayNameDraft, setDisplayNameDraft] = useState<string | null>(null);
  const [usernameDraft, setUsernameDraft] = useState<string | null>(null);
  const [showActivityDraft, setShowActivityDraft] = useState<boolean | null>(null);
  const [phoneInput, setPhoneInput] = useState('');
  const [phoneCode, setPhoneCode] = useState('');
  const [phoneStage, setPhoneStage] = useState<'idle' | 'sent'>('idle');
  const [phoneMsg, setPhoneMsg] = useState('');
  const [phoneErr, setPhoneErr] = useState('');
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [googleMsg, setGoogleMsg] = useState('');
  const [googleErr, setGoogleErr] = useState('');
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googlePassword, setGooglePassword] = useState('');
  const [showAllLikes, setShowAllLikes] = useState(false);
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [playlists, setPlaylists] = useState<PlaylistSummary[]>([]);
  const [joinCode, setJoinCode] = useState('');
  const [collabMsg, setCollabMsg] = useState('');
  const [likes, setLikes] = useState<Track[]>([]);
  const [recent, setRecent] = useState<Track[]>([]);
  const [follows, setFollows] = useState<Array<{ id: string; name: string }>>([]);
  const [notifs, setNotifs] = useState<ProfileNotif[]>([]);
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
  /** One-time token the Bale (بله) bot hands out for /linktoken. */
  const [baleToken, setBaleToken] = useState('');
  const [baleMsg, setBaleMsg] = useState('');
  const [baleBusy, setBaleBusy] = useState(false);
  const [badges, setBadges] = useState<Array<{ id: string; icon: string; title: string; description: string; unlocked: boolean; progress: number; target: number }>>([]);
  const [pins, setPins] = useState<OfflinePin[]>([]);
  const [tab, setTab] = useState<ProfileTab>('library');

  const load = useCallback(async () => {
    if (!token) return;
    const seq = loadSeq.current + 1;
    loadSeq.current = seq;
    setSignedOut(false);
    setFollowMsg('');
    setSections(Object.fromEntries(Object.keys(IDLE_SECTIONS).map((key) => [key, 'loading'])) as Record<SectionKey, SectionStatus>);

    // Phase 1: account, playlists, family profiles, follows and notifications in parallel.
    const [meS, plS, profS, folS, nS, provS] = await Promise.allSettled([
      api.get<{ user: MeAccount }>('/auth/me'),
      api.get<{ playlists: PlaylistSummary[] }>('/playlists'),
      api.get<{ profiles: Profile[] }>('/profiles'),
      api.get<{ artists: { id: string; name: string }[] }>('/follows'),
      api.get<{ notifications: ProfileNotif[] }>('/notifications'),
      api.get<{ google?: boolean; github?: boolean }>('/auth/oauth/status'),
    ] as const);
    if (loadSeq.current !== seq) return;

    const meR = meS.status === 'fulfilled' ? meS.value : null;
    const plR = plS.status === 'fulfilled' ? plS.value : null;
    const profR = profS.status === 'fulfilled' ? profS.value : null;
    const folR = folS.status === 'fulfilled' ? folS.value : null;
    const nR = nS.status === 'fulfilled' ? nS.value : null;
    const provR = provS.status === 'fulfilled' ? provS.value : null;
    if (provR?.ok && provR.data) {
      setProviders({ google: Boolean(provR.data.google), github: Boolean(provR.data.github) });
    }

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

  /** Deep links: `/profile?tab=account` and the Google link return (`oauth=google&linked=1`). */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'account') setTab('account');
    if (params.get('oauth') === 'google') {
      if (params.get('linked') === '1') setGoogleMsg(tr('pfGoogleLinked'));
      else setGoogleErr(tr('pfGoogleFailed'));
    }
    if (params.has('tab') || params.has('oauth')) {
      params.delete('oauth');
      params.delete('linked');
      const qs = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- run once on mount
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

  /** Link the Bale (بله) chat the bot just gave us a one-time token for. */
  const linkBale = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = baleToken.trim();
    if (!value) return;
    setBaleBusy(true);
    setBaleMsg('');
    const res = await api.post<{ ok: true }>('/me/bale/linktoken', { token: value });
    setBaleBusy(false);
    if (!res.ok) {
      setBaleMsg(res.error ?? 'اتصال بله ناموفق بود.');
      return;
    }
    setBaleMsg('حساب بله شما با موفقیت وصل شد. ✅');
    setBaleToken('');
  };

  /** Save display name, public ID and the activity visibility switch. */
  const saveProfile = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!me) return;
    setProfileMsg('');
    setProfileErr('');
    const displayName = (displayNameDraft ?? me.displayName).trim();
    if (!displayName) { setProfileErr(tr('pfDisplayName')); return; }
    const rawUsername = (usernameDraft ?? me.username ?? '').trim().toLowerCase();
    const body: Record<string, unknown> = { displayName, showActivity: showActivityDraft ?? Boolean(me.showActivity) };
    if (rawUsername) {
      if (!/^[a-z0-9._-]{3,32}$/.test(rawUsername)) { setProfileErr(tr('pfUsernameHint')); return; }
      body.username = rawUsername;
    }
    setProfileBusy(true);
    const res = await api.patch<{ user: MeAccount }>('/me/profile', body);
    setProfileBusy(false);
    if (!res.ok || !res.data?.user) { setProfileErr(res.error ?? tr('msgGenericError')); return; }
    setMe(res.data.user);
    setDisplayNameDraft(null);
    setUsernameDraft(null);
    setShowActivityDraft(null);
    setProfileMsg(tr('pfProfileSaved'));
    window.dispatchEvent(new Event('jm-auth-changed'));
  };

  const requestPhoneCode = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPhoneMsg('');
    setPhoneErr('');
    const phone = phoneInput.trim();
    if (!phone) return;
    setPhoneBusy(true);
    const res = await api.post<{ ok: true; ttlSeconds?: number }>('/me/phone/request', { phone });
    setPhoneBusy(false);
    if (!res.ok) { setPhoneErr(res.error ?? tr('msgGenericError')); return; }
    setPhoneStage('sent');
    setPhoneMsg(tr('pfPhoneSent'));
  };

  const verifyPhoneCode = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setPhoneMsg('');
    setPhoneErr('');
    const phone = phoneInput.trim();
    const code = phoneCode.trim();
    if (!phone || !code) return;
    setPhoneBusy(true);
    const res = await api.post<{ ok: true; phone?: string }>('/me/phone/verify', { phone, code });
    setPhoneBusy(false);
    if (!res.ok) { setPhoneErr(res.error ?? tr('msgGenericError')); return; }
    const verifiedPhone = res.data?.phone ?? phone;
    setMe((prev) => (prev ? { ...prev, phone: verifiedPhone, phoneVerifiedAt: new Date().toISOString() } : prev));
    setPhoneStage('idle');
    setPhoneCode('');
    setPhoneInput('');
    setPhoneMsg(tr('pfPhoneVerifiedMsg'));
  };

  const removePhone = async () => {
    if (!window.confirm(tr('pfPhoneRemoveConfirm'))) return;
    setPhoneMsg('');
    setPhoneErr('');
    setPhoneBusy(true);
    const res = await api.del('/me/phone');
    setPhoneBusy(false);
    if (!res.ok) { setPhoneErr(res.error ?? tr('msgGenericError')); return; }
    setMe((prev) => (prev ? { ...prev, phone: null, phoneVerifiedAt: null } : prev));
    setPhoneStage('idle');
    setPhoneMsg(tr('pfPhoneRemoved'));
  };

  const connectGoogle = async () => {
    setGoogleMsg('');
    setGoogleErr('');
    setGoogleBusy(true);
    const res = await api.post<{ url?: string }>('/me/oauth/google/link');
    if (!res.ok) {
      setGoogleBusy(false);
      setGoogleErr(res.error ?? tr('pfGoogleFailed'));
      return;
    }
    if (!res.data?.url) {
      setGoogleBusy(false);
      setGoogleErr(tr('pfGoogleFailed'));
      return;
    }
    window.location.assign(res.data.url);
  };

  const disconnectGoogle = async () => {
    setGoogleMsg('');
    setGoogleErr('');
    const hasPhone = Boolean(me?.phone && me.phoneVerifiedAt);
    if (!hasPhone && !googlePassword) {
      setGoogleErr(tr('pfGooglePasswordPrompt'));
      return;
    }
    setGoogleBusy(true);
    const res = await api.post('/me/oauth/google/unlink', hasPhone ? {} : { password: googlePassword });
    setGoogleBusy(false);
    if (!res.ok) { setGoogleErr(res.error ?? tr('msgGenericError')); return; }
    setMe((prev) => (prev ? { ...prev, googleLinked: false } : prev));
    setGooglePassword('');
    setGoogleMsg(tr('pfGoogleUnlinked'));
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

  const pageLinks = (
    <span className="jm-page-actions">
      <LocaleToggle />
      {me && <Link href={`/u/${me.id}`} className="jm-ctl">{tr('myPublicProfile')}</Link>}
      {me && <Link href={`/radio/${me.id}`} className="jm-ctl">{tr('myRadio')}</Link>}
      <Link href="/feed" className="jm-ctl">{tr('feedTitle')}</Link>
      <Link href="/podcasts/offline" className="jm-ctl">{tr('podcastOfflineLink')}</Link>
      <Link href="/" className="jm-ctl">{tr('backToPlayer')}</Link>
    </span>
  );
  const pageHead = (
    <header className="greet-row">
      <h1>{tr('topNavLibrary')}</h1>
      {pageLinks}
    </header>
  );

  if (!authReady) {
    return (
      <div id="main" className="profile-page" tabIndex={-1}>
        {pageHead}
        <div className="profile-page" role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 150, borderRadius: 14 }} />
          <div className="jm-skeleton" style={{ height: 84, borderRadius: 12 }} />
          <div className="jm-skeleton" style={{ height: 220, borderRadius: 12 }} />
        </div>
      </div>
    );
  }

  if (!token || signedOut) {
    return (
      <div id="main" className={`profile-page ${studio.library}`} tabIndex={-1}>
        {pageHead}
        <div className={studio.guest}>
          <section className="profile-pass-banner">
            <div>
              <span className="ph-badge"><IconUser size={11} />{tr('menuAccountName')}</span>
              <h2 style={{ marginTop: 8 }}>{tr('menuSignIn')}</h2>
              <p>{tr('profileLoginRequired')}</p>
            </div>
            <div className="profile-pass-actions">
              <button type="button" className="btn-primary" onClick={() => openAuthModal()}>{tr('login')}</button>
            </div>
          </section>
          <div className={studio.services}>
            <ExportCard signedIn={false} />
            <LastfmCard signedIn={false} />
          </div>
        </div>
      </div>
    );
  }

  const activeName = profiles.find((p) => p.id === activeProfile)?.name;
  const statValue = (status: SectionStatus, count: number) => (status === 'ok' ? num(count) : '…');

  const renderTracks = (
    tracks: Track[],
    status: SectionStatus,
    emptyText: string,
    onPlay: (track: Track) => void,
  ) => (
    <ul className="jm-list">
      {tracks.map((track) => {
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
              onClick={() => onPlay(track)}
            >
              <IconPlay size={16} />
            </button>
          </li>
        );
      })}
      {status === 'loading' && (
        <li className="jm-row" aria-hidden="true"><div className="jm-skeleton" style={{ height: 44, width: '100%' }} /></li>
      )}
      {status === 'error' && <li className="jm-row pf-muted" role="alert">{tr('errLoad')}</li>}
      {status === 'ok' && tracks.length === 0 && <li className="jm-row pf-muted">{emptyText}</li>}
    </ul>
  );

  const offlineCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconPin size={16} />{tr('offlinePinsTitle', { n: num(pins.length) })}</h3>
        <Link href="/podcasts/offline" className="back-link">{tr('offlineManage')}</Link>
      </div>
      <p className="pf-muted">
        {tr('offlinePinsHintPrefix')}{' '}
        <Link href="/podcasts/offline" className="pf-link">{tr('offlinePageLink')}</Link>{tr('offlinePinsHintSuffix')}
      </p>
      <ul className="jm-list">
        {pins.map((p) => (
          <li key={p.url} className="jm-row">
            <span className="jm-ctl jm-ctl-icon jm-lib-offline" aria-hidden="true">
              <IconPin size={16} />
            </span>
            <div className="jm-row-main">
              <span className="jm-row-title"><span>{p.title || p.url}</span></span>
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
              <IconClose size={15} />
            </button>
          </li>
        ))}
        {pins.length === 0 && <li className="jm-row pf-muted">{tr('offlineEmpty')}</li>}
      </ul>
    </section>
  );

  const playlistsCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconList size={16} />{tr('collabTitle')}</h3>
      </div>
      <p className="pf-muted">{tr('collabDesc')}</p>
      <ul className="pf-list">
        {playlists.map((p) => (
          <li key={p.id} className="pf-list-row">
            <div className="pf-list-head">
              <span className="pf-list-name">
                <Link href={`/playlist/${p.id}`}><b>{p.title}</b></Link>
                <span className="pf-role">{roleLabel(p.role)}</span>
              </span>
              <span className="pf-list-actions">
                {p.role === 'owner' ? (
                  p.inviteCode ? (
                    <>
                      <code className="pf-code" dir="ltr">{p.inviteCode}</code>
                      <button type="button" className="pf-mini" onClick={() => void revokeInvite(p.id)}>{tr('collabRevokeInvite')}</button>
                    </>
                  ) : (
                    <button type="button" className="pf-mini" onClick={() => void createInvite(p.id)}>{tr('collabCreateInvite')}</button>
                  )
                ) : (
                  <button type="button" className="pf-mini" onClick={() => void leavePlaylist(p.id)}>{tr('collabLeave')}</button>
                )}
              </span>
            </div>
            <small className="pref-hint">
              {tr('collabMembers', { n: num(p.members?.length ?? 0) })}
              {p.members && p.members.length > 0 ? ` · ${p.members.map((m) => m.user.displayName).join(tr('listSeparator'))}` : ''}
            </small>
          </li>
        ))}
        {sections.playlists === 'loading' && (
          <li aria-hidden="true"><div className="jm-skeleton" style={{ height: 44 }} /></li>
        )}
        {sections.playlists === 'error' && <li className="pf-muted" role="alert">{tr('errLoad')}</li>}
        {sections.playlists === 'ok' && playlists.length === 0 && <li className="pf-muted">{tr('collabEmpty')}</li>}
      </ul>
      <form className="pf-form" onSubmit={(e) => { e.preventDefault(); void joinPlaylist(); }}>
        <input
          value={joinCode}
          onChange={(e) => setJoinCode(e.target.value)}
          placeholder={tr('collabJoinPlaceholder')}
          aria-label={tr('collabJoinTitle')}
          autoComplete="off"
          style={{ ...field, flex: '1 1 160px', minWidth: 0 }}
        />
        <button type="submit" className="btn-primary" disabled={!joinCode.trim()}>{tr('collabJoinAction')}</button>
      </form>
      {collabMsg && <p className="pf-note" role="status" aria-live="polite">{collabMsg}</p>}
    </section>
  );

  const followsCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconUsers size={16} />{tr('followedArtistsTitle', { n: num(follows.length) })}</h3>
      </div>
      <ul className="pf-chip-list">
        {follows.map((a) => (
          <li key={a.id} className="ph-chip pf-chip">
            <span>{a.name}</span>
            <button
              type="button"
              className="pf-chip-x"
              onClick={() => void unfollow(a.id)}
              title={tr('unfollow')}
              aria-label={`${tr('unfollow')} ${a.name}`}
            >
              <IconClose size={12} />
            </button>
          </li>
        ))}
        {sections.follows === 'loading' && (
          <li aria-hidden="true"><div className="jm-skeleton" style={{ height: 28, width: 120, borderRadius: 999 }} /></li>
        )}
        {sections.follows === 'error' && <li className="pf-muted" role="alert">{tr('errLoad')}</li>}
        {sections.follows === 'ok' && follows.length === 0 && <li className="pf-muted">{tr('noFollows')}</li>}
      </ul>
      {followMsg && <p className="pf-note pf-err" role="alert">{followMsg}</p>}
    </section>
  );

  const badgesCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconMedal size={16} />{tr('badgesTitle')}</h3>
        <span className="pf-count">{num(badges.filter((b) => b.unlocked).length)} / {num(badges.length)}</span>
      </div>
      {sections.badges === 'loading' ? (
        <div className="pf-badge-grid" role="status" aria-live="polite" aria-label={tr('loading')}>
          <div className="jm-skeleton" style={{ height: 104, borderRadius: 10 }} />
          <div className="jm-skeleton" style={{ height: 104, borderRadius: 10 }} />
        </div>
      ) : badges.length === 0 ? (
        <p className="pf-muted">{sections.badges === 'error' ? tr('errLoad') : tr('badgesEmpty')}</p>
      ) : (
        <div className="pf-badge-grid">
          {badges.map((b) => (
            <div key={b.id} className={`pf-badge${b.unlocked ? ' on' : ''}`}>
              <span className="pf-badge-icon" aria-hidden="true">{badgeIcon(b.id, b.title)}</span>
              <b>{b.title}</b>
              <small>{b.description}</small>
              <span className="pf-badge-foot">
                {b.unlocked ? (
                  <><IconCheck size={12} />{tr('badgeUnlocked')}</>
                ) : (
                  `${num(b.progress)} / ${num(b.target)}`
                )}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );

  const releasesCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconBell size={16} />{tr('releasesTitle')}</h3>
      </div>
      <ul className="jm-list">
        {notifs.map((n, index) => (
          <li key={n.noticeId ?? n.trackId ?? String(index)} className="jm-row">
            <span className="act-icon" aria-hidden="true"><IconBell size={15} /></span>
            <div className="jm-row-main">
              <span className="jm-row-title"><span>{n.title}</span></span>
              <span className="jm-row-sub" style={n.type === 'notice' ? { whiteSpace: 'pre-wrap' } : undefined}>
                {n.type === 'notice' ? (n.body ?? '') : (n.artistName ?? '')}
              </span>
              {n.type === 'notice' && n.href && n.href.startsWith('/') && (
                <Link href={n.href} className="back-link">{tr('noticeOpen')}</Link>
              )}
            </div>
            <span className="jm-row-dur">{date(n.at)}</span>
          </li>
        ))}
        {sections.notifs === 'loading' && (
          <li aria-hidden="true"><div className="jm-skeleton" style={{ height: 40, width: '100%' }} /></li>
        )}
        {sections.notifs === 'error' && <li className="jm-row pf-muted" role="alert">{tr('errLoad')}</li>}
        {sections.notifs === 'ok' && notifs.length === 0 && <li className="jm-row pf-muted">{tr('noReleases')}</li>}
      </ul>
    </section>
  );

  const securityCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconLock size={16} />{tr('securityTitle')}</h3>
        <Link href="/profile/security" className="back-link">{tr('securitySessionsLink')}</Link>
      </div>
      <p className="pf-muted">{tr('securityDesc')}</p>
      <form className="pf-form" onSubmit={(e) => { void changePassword(e); }}>
        <input
          name="currentPassword"
          type="password"
          autoComplete="current-password"
          placeholder={tr('currentPassword')}
          aria-label={tr('currentPassword')}
          required
          style={{ ...field, flex: '1 1 160px', minWidth: 0 }}
        />
        <input
          name="newPassword"
          type="password"
          autoComplete="new-password"
          minLength={8}
          placeholder={tr('newPassword')}
          aria-label={tr('newPassword')}
          required
          style={{ ...field, flex: '1 1 160px', minWidth: 0 }}
        />
        <div className="pf-form-actions">
          <button type="submit" className="btn-primary" disabled={secBusy}>{tr('save')}</button>
          <button type="button" className="btn-ghost" onClick={() => void logoutEverywhere()}>{tr('logoutAll')}</button>
        </div>
      </form>
      {secMsg && <p className="pf-note" role="status" aria-live="polite">{secMsg}</p>}
    </section>
  );

  const telegramCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconChat size={16} />{tr('tgSectionTitle')}</h3>
      </div>
      <p className="pf-muted">{tr('tgLinkHelp')}</p>
      <form className="pf-form" onSubmit={(e) => { void linkTelegram(e); }}>
        <input
          value={tgToken}
          onChange={(e) => setTgToken(e.target.value)}
          placeholder={tr('tgTokenPlaceholder')}
          aria-label={tr('tgTokenLabel')}
          autoComplete="off"
          dir="ltr"
          required
          style={{ ...field, flex: '1 1 160px', minWidth: 0 }}
        />
        <button type="submit" className="btn-primary" disabled={tgBusy || !tgToken.trim()}>{tr('tgLinkAction')}</button>
      </form>
      {tgMsg && <p className="pf-note" role="status" aria-live="polite" dir="auto">{tgMsg}</p>}
    </section>
  );

  const baleCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconChat size={16} />اتصال بله</h3>
      </div>
      <p className="pf-muted">
        در اپ بله به ربات <span dir="ltr">@kanzhebot</span> دستور <span dir="ltr">/linktoken</span> را بفرستید و توکنی که می‌دهد را اینجا وارد کنید؛ کد بازیابی رمز و اطلاع‌رسانی‌ها از طریق بله هم برایتان می‌آید.
      </p>
      <form className="pf-form" onSubmit={(e) => { void linkBale(e); }}>
        <input
          value={baleToken}
          onChange={(e) => setBaleToken(e.target.value)}
          placeholder="توکن اتصال بله"
          aria-label="توکن اتصال بله"
          autoComplete="off"
          dir="ltr"
          required
          style={{ ...field, flex: '1 1 160px', minWidth: 0 }}
        />
        <button type="submit" className="btn-primary" disabled={baleBusy || !baleToken.trim()}>اتصال به بله</button>
      </form>
      {baleMsg && <p className="pf-note" role="status" aria-live="polite" dir="auto">{baleMsg}</p>}
    </section>
  );

  const phoneVerified = Boolean(me?.phone && me.phoneVerifiedAt);
  const statusPill = (done: boolean, label: string) => (
    <li className={`ph-chip pf-chip${done ? ' on' : ''}`}>
      <IconCheck size={12} />{label}: {done ? tr('pfStatusDone') : tr('pfStatusNotDone')}
    </li>
  );

  const statusCard = me ? (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconShield size={16} />{tr('pfStatusTitle')}</h3>
      </div>
      <p className="pf-muted">
        {tr('pfStatusMember')} · {accountRoleLabel(me.role, locale)}
        {me.createdAt ? ` · ${tr('pfStatusJoined')} ${date(me.createdAt)}` : ''}
      </p>
      <ul className="pf-chip-list">
        {statusPill(phoneVerified, tr('pfStatusPhone'))}
        {statusPill(Boolean(me.googleLinked), tr('pfStatusGoogle'))}
        {statusPill(Boolean(me.totpEnabled), tr('pfStatusTwoFactor'))}
      </ul>
      <p className="pf-form-actions">
        <Link href="/profile/security" className="back-link">{tr('securitySessionsLink')}</Link>
      </p>
    </section>
  ) : null;

  const personalCard = me ? (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconUser size={16} />{tr('pfPersonalTitle')}</h3>
      </div>
      <p className="pf-muted">{tr('pfPersonalDesc')}</p>
      <form className="pf-form" onSubmit={(e) => { void saveProfile(e); }}>
        <input
          value={displayNameDraft ?? me.displayName}
          onChange={(e) => setDisplayNameDraft(e.target.value)}
          placeholder={tr('pfDisplayName')}
          aria-label={tr('pfDisplayName')}
          maxLength={80}
          required
          style={{ ...field, flex: '1 1 140px', minWidth: 0 }}
        />
        <input
          value={usernameDraft ?? me.username ?? ''}
          onChange={(e) => setUsernameDraft(e.target.value)}
          placeholder={tr('pfUsername')}
          aria-label={tr('pfUsername')}
          autoComplete="off"
          dir="ltr"
          maxLength={32}
          style={{ ...field, flex: '1 1 140px', minWidth: 0 }}
        />
        <p className="pf-muted" style={{ flexBasis: '100%', margin: 0, fontSize: 12 }}>{tr('pfUsernameHint')}</p>
        <input
          value={me.email}
          readOnly
          disabled
          aria-label={tr('pfEmail')}
          title={tr('pfEmailHint')}
          dir="ltr"
          style={{ ...field, flex: '1 1 160px', minWidth: 0, opacity: 0.7 }}
        />
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, flexBasis: '100%', fontSize: 13, minHeight: 44 }}>
          <input
            type="checkbox"
            checked={showActivityDraft ?? Boolean(me.showActivity)}
            onChange={(e) => setShowActivityDraft(e.target.checked)}
          />
          <span>{tr('pfShowActivity')}</span>
        </label>
        <div className="pf-form-actions">
          <button type="submit" className="btn-primary" disabled={profileBusy}>
            {profileBusy ? tr('loading') : tr('pfSaveProfile')}
          </button>
        </div>
      </form>
      {profileMsg && <p className="pf-note" role="status" aria-live="polite">{profileMsg}</p>}
      {profileErr && <p className="pf-note pf-err" role="alert">{profileErr}</p>}
    </section>
  ) : null;

  const phoneCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconPin size={16} />{tr('pfPhoneTitle')}</h3>
      </div>
      <p className="pf-muted">{tr('pfPhoneDesc')}</p>
      {phoneVerified && me?.phone ? (
        <>
          <p className="pf-note" style={{ marginTop: 0 }}>
            <IconCheck size={13} /> {tr('pfPhoneVerified')}: <span dir="ltr">{me.phone}</span>
          </p>
          <div className="pf-form-actions">
            <button type="button" className="btn-ghost" disabled={phoneBusy} onClick={() => void removePhone()}>
              {tr('pfPhoneRemove')}
            </button>
          </div>
        </>
      ) : phoneStage === 'sent' ? (
        <form className="pf-form" onSubmit={(e) => { void verifyPhoneCode(e); }}>
          <input
            value={phoneCode}
            onChange={(e) => setPhoneCode(e.target.value)}
            placeholder={tr('pfPhoneCodePlaceholder')}
            aria-label={tr('pfPhoneCodePlaceholder')}
            inputMode="numeric"
            autoComplete="one-time-code"
            dir="ltr"
            maxLength={6}
            required
            style={{ ...field, flex: '1 1 120px', minWidth: 0 }}
          />
          <div className="pf-form-actions">
            <button type="submit" className="btn-primary" disabled={phoneBusy || !phoneCode.trim()}>
              {tr('pfPhoneVerify')}
            </button>
            <button type="button" className="btn-ghost" disabled={phoneBusy} onClick={() => { setPhoneStage('idle'); setPhoneCode(''); setPhoneMsg(''); }}>
              {tr('cancel')}
            </button>
          </div>
        </form>
      ) : (
        <form className="pf-form" onSubmit={(e) => { void requestPhoneCode(e); }}>
          <input
            value={phoneInput}
            onChange={(e) => setPhoneInput(e.target.value)}
            placeholder={tr('pfPhonePlaceholder')}
            aria-label={tr('pfPhoneTitle')}
            inputMode="tel"
            autoComplete="tel"
            dir="ltr"
            required
            style={{ ...field, flex: '1 1 140px', minWidth: 0 }}
          />
          <button type="submit" className="btn-primary" disabled={phoneBusy || !phoneInput.trim()}>
            {phoneBusy ? tr('loading') : tr('pfPhoneSendCode')}
          </button>
        </form>
      )}
      {phoneMsg && <p className="pf-note" role="status" aria-live="polite">{phoneMsg}</p>}
      {phoneErr && <p className="pf-note pf-err" role="alert">{phoneErr}</p>}
    </section>
  );

  const googleCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconExternal size={16} />{tr('pfGoogleTitle')}</h3>
      </div>
      <p className="pf-muted">{tr('pfGoogleDesc')}</p>
      <p className="pf-note" style={{ marginTop: 0 }}>
        {me?.googleLinked ? <><IconCheck size={13} /> {tr('pfGoogleConnected')}</> : tr('pfGoogleNotConnected')}
      </p>
      {me?.googleLinked ? (
        <div className="pf-form">
          {!phoneVerified && (
            <input
              type="password"
              value={googlePassword}
              onChange={(e) => setGooglePassword(e.target.value)}
              placeholder={tr('pfGooglePasswordPlaceholder')}
              aria-label={tr('pfGooglePasswordPlaceholder')}
              autoComplete="current-password"
              style={{ ...field, flex: '1 1 160px', minWidth: 0 }}
            />
          )}
          <div className="pf-form-actions">
            <button type="button" className="btn-ghost" disabled={googleBusy} onClick={() => void disconnectGoogle()}>
              {tr('pfGoogleDisconnect')}
            </button>
          </div>
          {!phoneVerified && <p className="pf-muted" style={{ flexBasis: '100%', margin: 0, fontSize: 12 }}>{tr('pfGooglePasswordPrompt')}</p>}
        </div>
      ) : providers.google ? (
        <div className="pf-form-actions">
          <button type="button" className="btn-primary" disabled={googleBusy} onClick={() => void connectGoogle()}>
            {tr('pfGoogleConnect')}
          </button>
        </div>
      ) : (
        <p className="pf-muted">{tr('pfGoogleUnavailable')}</p>
      )}
      {googleMsg && <p className="pf-note" role="status" aria-live="polite">{googleMsg}</p>}
      {googleErr && <p className="pf-note pf-err" role="alert">{googleErr}</p>}
    </section>
  );

  const familyCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconUsers size={16} />{tr('familyTitle')}</h3>
      </div>
      <p className="pf-muted">{tr('familyDesc')}</p>
      <ul className="pf-chip-list">
        {profiles.map((p) => (
          <li key={p.id} className={`ph-chip pf-chip${p.id === activeProfile ? ' on' : ''}`}>
            <button
              type="button"
              className="pf-chip-btn"
              onClick={() => switchProfile(p.id)}
              aria-pressed={p.id === activeProfile}
              aria-label={`${p.name} · ${tr('activateProfile')}`}
            >
              {p.name}{p.isDefault ? ` ${tr('defaultTag')}` : ''}{p.kidMode ? ` · ${tr('kidTag')}` : ''}
            </button>
            {!p.isDefault && (
              <>
                <button
                  type="button"
                  className="pf-chip-x"
                  onClick={() => makeDefault(p.id)}
                  title={tr('makeDefault')}
                  aria-label={tr('makeDefault')}
                >
                  <IconStar size={12} />
                </button>
                <button
                  type="button"
                  className="pf-chip-x"
                  onClick={() => deleteProfile(p.id)}
                  title={tr('deleteAction')}
                  aria-label={`${tr('deleteAction')} ${p.name}`}
                >
                  <IconClose size={12} />
                </button>
              </>
            )}
          </li>
        ))}
        {sections.profiles === 'loading' && (
          <li aria-hidden="true"><div className="jm-skeleton" style={{ height: 28, width: 150, borderRadius: 999 }} /></li>
        )}
        {sections.profiles === 'error' && <li className="pf-muted" role="alert">{tr('errLoad')}</li>}
        {sections.profiles === 'ok' && profiles.length === 0 && <li className="pf-muted">{tr('noProfiles')}</li>}
      </ul>
      <form className="pf-form" onSubmit={(e) => { e.preventDefault(); void createProfile(); }}>
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder={tr('newMemberPlaceholder')}
          aria-label={tr('newMemberPlaceholder')}
          style={{ ...field, flex: '1 1 160px', minWidth: 0 }}
        />
        <button type="submit" className="btn-primary" disabled={!newName.trim()}>{tr('add')}</button>
      </form>
      {profMsg && <p className="pf-note" role="status" aria-live="polite">{profMsg}</p>}
    </section>
  );

  const importCard = (
    <section className="pref-card">
      <div className="pref-card-head">
        <h3><IconDownload size={16} />{tr('importTitle')}</h3>
      </div>
      <p className="pf-muted">{tr('importDesc')}</p>
      <input
        value={impTitle}
        onChange={(e) => setImpTitle(e.target.value)}
        placeholder={tr('importNamePlaceholder')}
        aria-label={tr('importNamePlaceholder')}
        style={{ ...field, width: '100%', boxSizing: 'border-box' }}
      />
      <textarea
        value={impText}
        onChange={(e) => setImpText(e.target.value)}
        placeholder={tr('importTextPlaceholder')}
        aria-label={tr('importTextPlaceholder')}
        rows={5}
        style={{ ...field, width: '100%', boxSizing: 'border-box', resize: 'vertical', lineHeight: 1.7 }}
      />
      <div>
        <button type="button" className="btn-primary" onClick={importPlaylist} disabled={!impText.trim()}>{tr('importAction')}</button>
      </div>
      {impMsg && <p className="pf-note" role="status" aria-live="polite">{impMsg}</p>}
    </section>
  );

  return (
    <div id="main" className={`profile-page ${studio.library}`} tabIndex={-1}>
      {pageHead}

      {me && (
        <section className="profile-hero">
          <div className="ph-avatar" aria-hidden="true">{(me.displayName || 'ک').trim().slice(0, 1)}</div>
          <div className="ph-main">
            <div className="ph-name-row">
              <h2>{me.displayName}</h2>
              <span className="ph-badge"><IconShield size={11} />{accountRoleLabel(me.role, locale)}</span>
            </div>
            <span className="ph-handle" dir="ltr">{me.username ? `@${me.username}` : me.email}</span>
            <div className="ph-meta">
              {activeName && <span className="ph-chip on"><IconStar size={12} />{activeName}</span>}
              <span className="ph-chip"><IconPin size={12} />{tr('offlinePinsTitle', { n: num(pins.length) })}</span>
              <span className="ph-chip"><IconUsers size={12} />{tr('followedArtistsTitle', { n: num(follows.length) })}</span>
            </div>
          </div>
          <div className="ph-actions">
            <Link href="/profile/security" className="btn-ghost"><IconLock size={15} />{tr('securityTitle')}</Link>
            <button type="button" className="btn-ghost" onClick={() => void logoutEverywhere()}><IconExternal size={15} />{tr('logoutAll')}</button>
          </div>
        </section>
      )}

      <div className="stat-grid">
        <div className="stat-card">
          <small>{tr('libLiked')}</small>
          <b className="tnum">{statValue(sections.likes, likes.length)}</b>
        </div>
        <div className="stat-card">
          <small>{tr('recentPlays')}</small>
          <b className="tnum">{statValue(sections.recent, recent.length)}</b>
        </div>
        <div className="stat-card">
          <small>{tr('libFollows')}</small>
          <b className="tnum">{statValue(sections.follows, follows.length)}</b>
        </div>
        <div className="stat-card">
          <small>{tr('badgesOpened')}</small>
          <b className="tnum">{statValue(sections.badges, badges.filter((b) => b.unlocked).length)}</b>
        </div>
      </div>

      <div className="pf-tabs" role="tablist" aria-label={tr('libSectionsLabel')}>
        <button
          type="button"
          role="tab"
          id="pf-tab-library"
          aria-controls="pf-panel-library"
          aria-selected={tab === 'library'}
          className="pf-tab"
          onClick={() => setTab('library')}
        >
          <IconLayers size={15} />{tr('topNavLibrary')}
        </button>
        <button
          type="button"
          role="tab"
          id="pf-tab-account"
          aria-controls="pf-panel-account"
          aria-selected={tab === 'account'}
          className="pf-tab"
          onClick={() => setTab('account')}
        >
          <IconSettings size={15} />{tr('menuAccount')}
        </button>
      </div>

      {tab === 'library' ? (
        <div id="pf-panel-library" role="tabpanel" aria-labelledby="pf-tab-library" className="pf-panel">
          <div className="pd-grid">
            <section className="pref-card">
              <div className="pref-card-head">
                <h3><IconHeart size={16} />{tr('likedTitle', { n: num(likes.length) })}</h3>
                {likes.length > 0 && <button type="button" className="back-link" onClick={() => playFrom(likes, 0)}><IconPlay size={16} /> {tr('playAll')}</button>}
              </div>
              {renderTracks(
                showAllLikes ? likes : likes.slice(0, LIST_PREVIEW),
                sections.likes,
                tr('nothingLiked'),
                (track) => playFrom(likes, likes.indexOf(track)),
              )}
              {likes.length > LIST_PREVIEW && (
                <div className="pf-form-actions">
                  <button type="button" className="btn-ghost" onClick={() => setShowAllLikes((v) => !v)} aria-expanded={showAllLikes}>
                    {showAllLikes ? tr('pfShowLess') : tr('pfShowAll', { n: num(likes.length) })}
                  </button>
                </div>
              )}
            </section>

            <section className="pref-card">
              <div className="pref-card-head">
                <h3><IconClock size={16} />{tr('recentPlays')}</h3>
                {recent.length > LIST_PREVIEW && (
                  <button type="button" className="back-link" onClick={() => setShowAllRecent((v) => !v)} aria-expanded={showAllRecent}>
                    {showAllRecent ? tr('pfShowLess') : tr('pfShowAll', { n: num(recent.length) })}
                  </button>
                )}
              </div>
              {renderTracks(
                showAllRecent ? recent : recent.slice(0, LIST_PREVIEW),
                sections.recent,
                tr('noHistory'),
                (track) => playFrom(recent, recent.indexOf(track)),
              )}
            </section>

          </div>

          <div className="pd-grid">
            {playlistsCard}
            {offlineCard}
          </div>

          <div className="pd-grid">
            {badgesCard}
            {releasesCard}
          </div>
          {followsCard}
        </div>
      ) : (
        <div id="pf-panel-account" role="tabpanel" aria-labelledby="pf-tab-account" className="pf-panel">
          <div className="pd-grid">
            {statusCard}
            {personalCard}
          </div>
          <div className="pd-grid">
            {phoneCard}
            {googleCard}
          </div>
          <div className="pd-grid">
            {securityCard}
            {telegramCard}
            {baleCard}
          </div>
          <div className="pd-grid">
            {familyCard}
            {importCard}
          </div>
          <div className="pd-grid">
            <ExportCard signedIn />
            <LastfmCard signedIn />
          </div>
        </div>
      )}
    </div>
  );
}

/** Badge rows carry an emoji in the API data; the UI draws a real icon instead. */
function badgeIcon(id: string, title: string) {
  const key = `${id} ${title}`.toLowerCase();
  if (key.includes('flame') || key.includes('streak') || key.includes('fire')) return <IconFlame size={16} />;
  if (key.includes('heart') || key.includes('like')) return <IconHeart size={16} />;
  if (key.includes('headphone') || key.includes('listen') || key.includes('hour') || key.includes('time')) return <IconHeadphones size={16} />;
  if (key.includes('crown')) return <IconCrown size={16} />;
  if (key.includes('mic') || key.includes('karaoke')) return <IconMic size={16} />;
  if (key.includes('radio')) return <IconRadio size={16} />;
  if (key.includes('music') || key.includes('note') || key.includes('track')) return <IconMusic size={16} />;
  if (key.includes('star')) return <IconStar size={16} />;
  if (key.includes('clock') || key.includes('night')) return <IconMoon size={16} />;
  if (key.includes('users') || key.includes('friend') || key.includes('social')) return <IconUsers size={16} />;
  return <IconMedal size={16} />;
}
