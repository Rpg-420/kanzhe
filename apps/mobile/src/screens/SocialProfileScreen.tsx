import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '../ui/Icon';
import { LinearGradient } from 'expo-linear-gradient';
import type { Track } from '@kanzhe/core';
import { formatJalaliNumeric } from '@kanzhe/core';
import { AuthScreen } from '../AuthScreen';
import { absoluteUrl, apiUrl } from '../config';
import { getAppSettings } from '../settings-store';
import { verifyKidPin } from '../kid-lock';
import { useAppLang } from '../i18n';
import { normalizePersian } from '../persian';
import { formatBirthDate } from '../profile-meta';
import { loadRecentHistory, subscribeRecentHistory } from '../recent-history';
import { RecapModal } from '../RecapModal';
import { ListeningStatsModal } from './ListeningStatsModal';
import { RoomPanel, type PartyQueueEntry } from '../RoomPanel';
import type { RoomChatMessage, RoomLiveReaction } from '../features/social/rooms-ws';
import { SettingsModal } from './SettingsModal';
import { ShareCardModal } from '../ShareCardModal';
import { useAppTheme, type Theme } from '../theme';
import {
  ActionBtn,
  CardBox,
  PLItem,
  RailItem,
  RoundBtn,
  ScreenHead,
  SecRow,
  SetList,
  SetRow,
  protoText,
} from '../ui/proto';
import { FONT, GUTTER, SPACE, safeTopInset } from '../ui/tokens';
import type { Profile, RoomSummary } from '../types';
import { authHeader } from '../api';
import { listDirectDownloads } from '../direct-downloads';
import { APP_VERSION_NAME } from '../version';
import type { Me } from '../features/authentication/useAuthSession';
import { AccountPanel, MetaChip, NotificationsPanel, ProDashboardPanel, SecurityPanel } from './ProfilePanels';

/**
 * Horizontal rail that starts on the RTL end in Persian.
 *
 * Android's horizontal ScrollView keeps its scroll origin on the LEFT even when
 * the app is RTL, so the right-most first card is clipped on first paint. Once
 * the content has been measured, scroll to the end so the first card is fully
 * visible; the user can still scroll left to older items.
 */
function RtlRail({
  lang,
  itemCount,
  contentStyle,
  children,
}: {
  lang: 'fa' | 'en';
  itemCount: number;
  contentStyle: React.ComponentProps<typeof ScrollView>['contentContainerStyle'];
  children: React.ReactNode;
}) {
  const ref = useRef<ScrollView>(null);
  const snapped = useRef('');
  const snapToStart = useCallback(() => {
    if (lang !== 'fa') return;
    const key = `fa:${itemCount}`;
    if (snapped.current === key) return;
    snapped.current = key;
    requestAnimationFrame(() => ref.current?.scrollToEnd({ animated: false }));
  }, [lang, itemCount]);
  return (
    <ScrollView
      ref={ref}
      horizontal
      showsHorizontalScrollIndicator={false}
      onContentSizeChange={snapToStart}
      onLayout={snapToStart}
      contentContainerStyle={contentStyle}
    >
      {children}
    </ScrollView>
  );
}

interface Badge {
  id: string;
  icon: string;
  title: string;
  unlocked: boolean;
  progress: number;
  target: number;
}

export interface SocialProfileScreenProps {
  token: string | null;
  me: Me | null;
  profiles: Profile[];
  profileId: string | null;
  rooms: RoomSummary[];
  showRooms: boolean;
  roomCode: string;
  partyQueue: PartyQueueEntry[];
  liveMembers?: number | null;
  roomMessages?: RoomChatMessage[];
  liveReactions?: RoomLiveReaction[];
  canAdvanceQueue?: boolean;
  onSendChat?: (body: string) => void | Promise<boolean>;
  onAdvanceQueue?: () => void;
  authBusy: boolean;
  authMsg: string;
  /** Password verified, 2FA code outstanding. */
  needsTotp?: boolean;
  onCancelTotp?: () => void;
  /** SMS one-time-code sign-in succeeded; the shell persists the session. */
  onPhoneAuthed?: (token: string, user: { id: string; displayName: string; email?: string }) => Promise<void> | void;
  onAuthSubmit: (
    path: 'login' | 'register',
    email: string,
    password: string,
    displayName: string,
    username?: string,
    totpCode?: string,
  ) => Promise<void>;
  onLogout: () => void;
  onChooseProfile: (id: string) => void;
  onToggleRooms: (next: boolean) => void;
  onChangeRoomCode: (code: string) => void;
  onJoinRoom: () => void;
  onCreateRoom?: () => void;
  onLeaveRoom?: () => void;
  onReactRoom?: (emoji: string) => void;
  activeRoomId?: string | null;
  activeRoomCode?: string | null;
  onVoteParty: (itemId: string) => void;
  onChangeServer: () => void;
  isAdmin?: boolean;
  onOpenAdmin?: () => void;
  onOpenArtist?: (artistName: string, artistId?: string | null) => void;
  onPlayTrack?: (track: Track, list?: Track[]) => void;
  tracks?: Track[];
  likedIds?: string[];
  playlistCount?: number;
  /** The listener's own playlists, so the profile can show them instead of a number. */
  playlists?: Array<{ id: string; name: string; coverUrl?: string | null; trackCount?: number; trackIds?: string[] }>;
  onOpenPlaylist?: (playlistId: string, playlistName: string) => void;
  /** Switch to the library tab (offline tile). */
  onOpenLibrary?: () => void;
  /** Opens the app-level settings modal (hosted by App so any tab can trigger it). */
  onOpenSettings?: () => void;
  /** Propagate partial profile updates (PATCH /me/profile, 2FA) back to the session. */
  onMeUpdated?: (user: Partial<Me>) => void;
}

type ProfilePanel = 'main' | 'account' | 'security' | 'notifications' | 'pro';

export function SocialProfileScreen({
  token,
  me,
  profiles,
  profileId,
  rooms,
  showRooms,
  roomCode,
  partyQueue,
  liveMembers,
  roomMessages,
  liveReactions,
  canAdvanceQueue,
  onSendChat,
  onAdvanceQueue,
  authBusy,
  authMsg,
  needsTotp,
  onCancelTotp,
  onAuthSubmit,
  onPhoneAuthed,
  onLogout,
  onChooseProfile,
  onToggleRooms,
  onChangeRoomCode,
  onJoinRoom,
  onCreateRoom,
  onLeaveRoom,
  onReactRoom,
  activeRoomId,
  activeRoomCode,
  onVoteParty,
  onChangeServer,
  isAdmin,
  onOpenAdmin,
  onOpenArtist,
  onPlayTrack,
  tracks = [],
  likedIds = [],
  playlistCount = 0,
  playlists = [],
  onOpenPlaylist,
  onOpenLibrary,
  onOpenSettings,
  onMeUpdated,
}: SocialProfileScreenProps) {
  const { lang, setLang, rowDir, alignStart, isRTL, m, num } = useAppLang();
  const { theme } = useAppTheme();
  const fa = lang === 'fa';
  const t = (a: string, b: string) => (fa ? a : b);
  const [badges, setBadges] = useState<Badge[]>([]);
  const [followedArtists, setFollowedArtists] = useState<Array<{ id: string; name: string }>>([]);
  const [showRecap, setShowRecap] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [panel, setPanel] = useState<ProfilePanel>('main');
  const [pendingProfileId, setPendingProfileId] = useState<string | null>(null);
  const [pinAttempt, setPinAttempt] = useState('');
  const [pinError, setPinError] = useState('');
  const [recentTracks, setRecentTracks] = useState<Track[]>([]);
  const [downloadCount, setDownloadCount] = useState(0);
  const [shareTrack, setShareTrack] = useState<Track | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  // App hosts the settings modal so the Library gear works even before this tab mounts.
  const openSettings = () => { if (onOpenSettings) onOpenSettings(); else setShowSettings(true); };

  useEffect(() => {
    void loadRecentHistory().then(setRecentTracks);
    return subscribeRecentHistory(() => { void loadRecentHistory().then(setRecentTracks); });
  }, []);

  useEffect(() => {
    let active = true;
    void listDirectDownloads()
      .then((rows) => { if (active) setDownloadCount(rows.length); })
      .catch(() => { });
    return () => { active = false; };
  }, [token]);

  const [dashboard, setDashboard] = useState<{
    streakDays: number;
    totalPlays: number;
    topGenres: Array<{ genre: string; count: number; percent: number }>;
  } | null>(null);

  useEffect(() => {
    if (!token) { setFollowedArtists([]); setDashboard(null); return; }
    let active = true;
    void fetch(apiUrl('/api/v1/follows'), { headers: { ...authHeader(token) } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { artists?: Array<{ id: string; name: string }> } | null) => {
        if (active && Array.isArray(d?.artists)) setFollowedArtists(d.artists);
      })
      .catch(() => { });
    void fetch(apiUrl('/api/v1/me/dashboard'), { headers: { ...authHeader(token) } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { streakDays?: number; totalPlays?: number; topGenres?: Array<{ genre: string; count: number; percent: number }> } | null) => {
        if (active && d && typeof d.totalPlays === 'number') {
          setDashboard({
            streakDays: d.streakDays ?? 0,
            totalPlays: d.totalPlays,
            topGenres: Array.isArray(d.topGenres) ? d.topGenres : [],
          });
        }
      })
      .catch(() => { });
    return () => { active = false; };
  }, [token]);

  useEffect(() => {
    if (!me?.id) { setBadges([]); return; }
    let active = true;
    void fetch(apiUrl(`/api/v1/users/${encodeURIComponent(me.id)}/badges`))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { badges?: Badge[] } | null) => {
        if (active && d?.badges) setBadges(d.badges);
      })
      .catch(() => { });
    return () => { active = false; };
  }, [me?.id]);

  // If the session ends while a sub-panel is open, drop back to the guest view.
  useEffect(() => {
    if (!token && panel !== 'main') setPanel('main');
  }, [token, panel]);

  const handleMeUpdated = useCallback(
    (user: Partial<Me>) => {
      onMeUpdated?.(user);
    },
    [onMeUpdated],
  );

  const likedTracks = useMemo(() => {
    const set = new Set(likedIds);
    return tracks.filter((x) => set.has(x.id));
  }, [tracks, likedIds]);

  const openShareCard = () => {
    const track = likedTracks[0] ?? recentTracks[0];
    if (!track) {
      setHint(t('برای ساختن کارت اشتراک، اول یک قطعه پخش کن.', 'Play a track first to make a share card.'));
      return;
    }
    setHint(null);
    setShareTrack(track);
  };

  const settingsModal = (
    <SettingsModal
      visible={showSettings}
      onClose={() => setShowSettings(false)}
      me={me}
      isAdmin={isAdmin}
      onChangeServer={onChangeServer}
      onLogout={onLogout}
    />
  );

  const connectionGroup = (
    <SetList>
      <SetRow
        icon="language-outline"
        title={t('زبان برنامه', 'App language')}
        value={fa ? 'فارسی' : 'English'}
        onPress={() => setLang(fa ? 'en' : 'fa')}
      />
      <SetRow
        icon="server-outline"
        title={m.changeServer}
        sub={t('نشانی سرور و تست اتصال', 'Server address and connection test')}
        onPress={onChangeServer}
        last
      />
    </SetList>
  );

  if (token && me && panel === 'account') {
    return (
      <View style={styles.scroll}>
        <AccountPanel token={token} me={me} onBack={() => setPanel('main')} onMeUpdated={handleMeUpdated} />
        {settingsModal}
      </View>
    );
  }
  if (token && me && panel === 'security') {
    return (
      <View style={styles.scroll}>
        <SecurityPanel token={token} me={me} onBack={() => setPanel('main')} onMeUpdated={handleMeUpdated} />
        {settingsModal}
      </View>
    );
  }
  if (token && me && panel === 'pro') {
    return (
      <View style={styles.scroll}>
        <ProDashboardPanel
          token={token}
          me={me}
          onBack={() => setPanel('main')}
          onOpenAccount={() => setPanel('account')}
        />
        {settingsModal}
      </View>
    );
  }
  if (token && me && panel === 'notifications') {
    return (
      <View style={styles.scroll}>
        <NotificationsPanel
          token={token}
          onBack={() => setPanel('main')}
          tracks={tracks}
          onPlayTrack={onPlayTrack}
          onOpenArtist={onOpenArtist}
        />
        {settingsModal}
      </View>
    );
  }

  const topArtistEntries = (() => {
    const counts = new Map<string, number>();
    for (const tr of [...recentTracks, ...likedTracks]) {
      if (!tr.artistName) continue;
      counts.set(tr.artistName, (counts.get(tr.artistName) ?? 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  })();

  const memberSince = me?.createdAt ? formatJalaliNumeric(new Date(me.createdAt)) : null;

  return (
    <View style={styles.scroll}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <ScreenHead
          title={t('پروفایل', 'Profile')}
          sub={t('حساب و فعالیت تو', 'Your account and activity')}
          actions={
            <>
              {token && me ? (
                <RoundBtn
                  name="notifications-outline"
                  dot
                  accessibilityLabel={t('اعلان‌ها', 'Notifications')}
                  onPress={() => setPanel('notifications')}
                />
              ) : null}
              <RoundBtn
                name="settings-outline"
                accessibilityLabel={t('تنظیمات', 'Settings')}
                onPress={() => openSettings()}
              />
            </>
          }
        />

        {token && me ? (
          <>
            {/* .prof-hero */}
            <View style={[styles.hero, { backgroundColor: theme.card, borderColor: theme.border }]}>
              <LinearGradient
                pointerEvents="none"
                colors={[theme.accentSoft, 'transparent']}
                start={{ x: 1, y: 0 }}
                end={{ x: 0.2, y: 1 }}
                style={StyleSheet.absoluteFill}
              />
              <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 11 }}>
                <View style={[styles.avatar, { backgroundColor: theme.accentSoft, borderWidth: 1, borderColor: theme.accent }]}>
                  {me.avatarUrl ? (
                    <Image
                      source={{ uri: absoluteUrl(me.avatarUrl) }}
                      style={{ width: '100%', height: '100%' }}
                      resizeMode="cover"
                      accessibilityLabel={t('عکس پروفایل', 'Profile photo')}
                    />
                  ) : (
                    <Text style={[styles.avatarText, { color: theme.accentText }]}>{(me.displayName || '?').slice(0, 1).toUpperCase()}</Text>
                  )}
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={[protoText.h2, { color: theme.fg, fontSize: 16, fontFamily: FONT.black, textAlign: alignStart }]}>
                    {me.displayName}
                  </Text>
                  <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 11, marginTop: 2, textAlign: alignStart }}>
                    {me.username ? `@${me.username}` : me.email ?? ''}
                  </Text>
                  {me.bio ? (
                    <Text numberOfLines={2} style={{ color: theme.muted, fontSize: 10.5, lineHeight: 16, marginTop: 3, textAlign: alignStart }}>
                      {normalizePersian(me.bio)}
                    </Text>
                  ) : null}
                </View>
                <RoundBtn
                  name="create-outline"
                  accessibilityLabel={t('ویرایش حساب', 'Edit account')}
                  onPress={() => setPanel('account')}
                />
              </View>
              <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 5 }}>
                {memberSince ? (
                  <MetaChip icon="star-outline" label={`${t('عضو از', 'Member since')} ${memberSince}`} />
                ) : null}
                {me.birthDate && formatBirthDate(me.birthDate, lang === 'fa') ? (
                  <MetaChip
                    icon="calendar-outline"
                    label={`${t('زادروز', 'Born')} ${formatBirthDate(me.birthDate, lang === 'fa')}`}
                  />
                ) : null}
                {me.phoneVerifiedAt ? <MetaChip icon="phone-portrait-outline" label={t('تأیید‌شده', 'Verified')} on /> : null}
                {me.googleLinked ? <MetaChip icon="globe-outline" label={t('گوگل متصل', 'Google linked')} /> : null}
                {me.totpEnabled ? <MetaChip icon="shield-checkmark-outline" label={t('ورود دومرحله‌ای', '2FA')} on /> : null}
              </View>
            </View>

            {/* .stat-row */}
            <View style={{ flexDirection: rowDir, gap: 6 }}>
              <StatBox value={num(likedIds.length)} label={t('پسندیده', 'Liked')} theme={theme} />
              <StatBox value={num(playlistCount)} label={t('پلی‌لیست', 'Playlists')} theme={theme} />
              <StatBox value={num(downloadCount)} label={t('آفلاین', 'Offline')} theme={theme} />
              <StatBox value={num(dashboard?.streakDays ?? 0)} label={t('روز همراه', 'Day streak')} theme={theme} />
            </View>

            {/* .act-grid */}
            <View style={styles.actGrid}>
              <ActTile icon="stats-chart-outline" label={t('داشبورد حرفه‌ای', 'Pro dashboard')} onPress={() => setPanel('pro')} theme={theme} />
              <ActTile icon="person-outline" label={t('حساب کاربری', 'Account')} onPress={() => setPanel('account')} theme={theme} />
              <ActTile icon="shield-checkmark-outline" label={t('امنیت حساب', 'Security')} onPress={() => setPanel('security')} theme={theme} />
              <ActTile
                icon="cloud-download-outline"
                label={t('آفلاین من', 'My offline')}
                onPress={() => onOpenLibrary?.()}
                theme={theme}
              />
              <ActTile icon="sparkles-outline" label={t('خلاصهٔ ماهانه', 'Monthly recap')} onPress={() => setShowStats(true)} theme={theme} />
              <ActTile icon="share-outline" label={t('کارت اشتراک', 'Share card')} onPress={openShareCard} theme={theme} />
              <ActTile icon="settings-outline" label={t('تنظیمات', 'Settings')} onPress={() => openSettings()} theme={theme} />
            </View>
            {hint ? (
              <Text style={{ color: theme.muted, fontSize: 11, textAlign: alignStart }}>{hint}</Text>
            ) : null}

            {/* .room-card */}
            <Pressable
              onPress={() => onToggleRooms(!(showRooms || Boolean(activeRoomId)))}
              accessibilityRole="button"
              accessibilityLabel={t('اتاق گوش دادن', 'Listening room')}
              style={({ pressed }) => [styles.roomCard, { borderColor: theme.border, opacity: pressed ? 0.85 : 1 }]}
            >
              <LinearGradient
                pointerEvents="none"
                colors={[`${theme.accent}30`, 'transparent']}
                start={{ x: 0, y: 0.5 }}
                end={{ x: 1, y: 0.5 }}
                style={StyleSheet.absoluteFill}
              />
              <View style={[styles.roomArt, { backgroundColor: theme.accentSoft, borderWidth: 1, borderColor: theme.border }]}>
                <Ionicons name="people-outline" size={22} color={theme.accentText} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: theme.fg, fontFamily: FONT.bold, fontSize: 12.5, textAlign: alignStart }}>
                  {t('اتاق گوش دادن', 'Listening room')}
                </Text>
                <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 10, marginTop: 2, textAlign: alignStart }}>
                  {showRooms || activeRoomId
                    ? t('اتاق را ببند', 'Hide rooms')
                    : t('با دوستان هم‌زمان گوش بده', 'Listen together with friends')}
                </Text>
              </View>
              <View style={[styles.roomBtn, { backgroundColor: theme.card, borderColor: theme.border }]}>
                <Text style={{ color: theme.fg, fontFamily: FONT.bold, fontSize: 11 }}>
                  {showRooms || activeRoomId ? t('بستن', 'Close') : t('ورود', 'Enter')}
                </Text>
              </View>
            </Pressable>

            {showRooms || activeRoomId ? (
              <CardBox>
                <RoomPanel
                  rooms={rooms}
                  showRooms={showRooms}
                  roomCode={roomCode}
                  activeRoomId={activeRoomId}
                  activeRoomCode={activeRoomCode}
                  partyQueue={partyQueue}
                  liveMembers={liveMembers}
                  messages={roomMessages}
                  liveReactions={liveReactions}
                  userId={me?.id ?? null}
                  canAdvance={canAdvanceQueue}
                  onToggle={onToggleRooms}
                  onChangeCode={onChangeRoomCode}
                  onJoin={onJoinRoom}
                  onCreate={onCreateRoom}
                  onLeave={onLeaveRoom}
                  onReact={onReactRoom}
                  onVote={onVoteParty}
                  onSendChat={onSendChat}
                  onAdvance={onAdvanceQueue}
                />
              </CardBox>
            ) : null}

            {/* .recap-banner */}
            <Pressable
              onPress={() => setShowStats(true)}
              accessibilityRole="button"
              accessibilityLabel={t('خلاصهٔ ماهانه', 'Monthly recap')}
              style={({ pressed }) => [styles.recapBanner, { borderColor: theme.accent, opacity: pressed ? 0.85 : 1 }]}
            >
              <LinearGradient
                pointerEvents="none"
                colors={[`${theme.accent}44`, `${theme.accent}1f`]}
                start={{ x: 0, y: 0.5 }}
                end={{ x: 1, y: 0.5 }}
                style={StyleSheet.absoluteFill}
              />
              <View style={[styles.recapIcon, { backgroundColor: theme.surfaceElevated }]}>
                <Ionicons name="sparkles-outline" size={18} color={theme.accentText} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ color: theme.fg, fontFamily: FONT.bold, fontSize: 12.5, textAlign: alignStart }}>
                  {t('خلاصهٔ شنیداری‌ات آماده است', 'Your listening recap is ready')}
                </Text>
                <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 10, marginTop: 1, textAlign: alignStart }}>
                  {num(dashboard?.totalPlays ?? 0)} {t('پخش', 'plays')} · {num(dashboard?.streakDays ?? 0)} {t('روز همراه', 'day streak')}
                </Text>
              </View>
              <Ionicons name={isRTL ? 'chevron-back' : 'chevron-forward'} size={15} color={theme.muted} />
            </Pressable>

            {/* recent rail */}
            {recentTracks.length > 0 && onPlayTrack ? (
              <View style={{ gap: 8 }}>
                <SecRow title={t('اخیراً پخش‌شده', 'Recently played')} trailing={num(Math.min(recentTracks.length, 10))} />
                <RtlRail
                  lang={lang}
                  itemCount={Math.min(recentTracks.length, 10)}
                  contentStyle={{ gap: 10, paddingHorizontal: 2, flexDirection: 'row' }}
                >
                  {recentTracks.slice(0, 10).map((tr) => (
                    <RailItem
                      key={`rec-${tr.id}`}
                      uri={tr.coverUrl ? absoluteUrl(tr.coverUrl) : undefined}
                      title={normalizePersian(tr.title)}
                      sub={normalizePersian(tr.artistName)}
                      onPress={() => onPlayTrack(tr, recentTracks)}
                    />
                  ))}
                </RtlRail>
              </View>
            ) : null}

            {/* my playlists */}
            {playlists.length > 0 ? (
              <View style={{ gap: 8 }}>
                <SecRow
                  title={t('پلی‌لیست‌های من', 'My playlists')}
                  action={playlists.length > 3 ? t('همه', 'All') : undefined}
                  onAction={onOpenLibrary}
                />
                <View style={{ gap: 7 }}>
                  {playlists.slice(0, 3).map((pl) => (
                    <PLItem
                      key={pl.id}
                      uri={pl.coverUrl ? absoluteUrl(pl.coverUrl) : undefined}
                      title={normalizePersian(pl.name)}
                      sub={`${num(pl.trackCount ?? pl.trackIds?.length ?? 0)} ${t('قطعه', 'tracks')}`}
                      onPress={() => onOpenPlaylist?.(pl.id, pl.name)}
                      icon={isRTL ? 'chevron-back' : 'chevron-forward'}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            {likedTracks.length > 0 && onPlayTrack ? (
              <PLItem
                uri={likedTracks[0]!.coverUrl ? absoluteUrl(likedTracks[0]!.coverUrl) : undefined}
                title={t('آهنگ‌های پسندیده', 'Liked songs')}
                sub={`${num(likedTracks.length)} ${t('قطعه', 'tracks')}`}
                onPress={() => onPlayTrack(likedTracks[0]!, likedTracks)}
                trailing={<Ionicons name="play" size={16} color={theme.accentText} />}
              />
            ) : null}

            {/* followed artists + taste */}
            {followedArtists.length > 0 || dashboard ? (
              <View style={[styles.listCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
                <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6 }}>
                    <Ionicons name="pulse-outline" size={15} color={theme.accentText} />
                    <Text style={{ color: theme.fg, fontFamily: FONT.bold, fontSize: 12.5 }}>
                      {t('سلیقه و دنبال‌شده‌ها', 'Taste and following')}
                    </Text>
                  </View>
                  {dashboard ? (
                    <Text style={{ color: theme.muted, fontSize: 10 }}>
                      {num(dashboard.streakDays)} {t('روز', 'd')} · {num(dashboard.totalPlays)} {t('پخش', 'plays')}
                    </Text>
                  ) : null}
                </View>
                {topArtistEntries.length > 0 ? (
                  <View style={{ gap: 5 }}>
                    <Text style={{ color: theme.muted, fontSize: 10.5, fontFamily: FONT.bold, textAlign: alignStart }}>
                      {t('هنرمندان محبوب تو', 'Your top artists')}
                    </Text>
                    <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 6 }}>
                      {topArtistEntries.map(([name, cnt]) => (
                        <Pressable
                          key={name}
                          onPress={() => onOpenArtist?.(name)}
                          style={{
                            backgroundColor: theme.accentSoft,
                            borderWidth: 1,
                            borderColor: theme.accent,
                            borderRadius: 999,
                            paddingHorizontal: 10,
                            paddingVertical: 4,
                          }}
                        >
                          <Text style={{ color: theme.accentText, fontSize: 11, fontFamily: FONT.bold }}>
                            {normalizePersian(name)} ({num(cnt)})
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ) : null}
                {dashboard?.topGenres.slice(0, 3).map((g) => (
                  <View key={g.genre} style={{ gap: 4 }}>
                    <View style={{ flexDirection: rowDir, justifyContent: 'space-between' }}>
                      <Text style={{ color: theme.fg, fontSize: 11.5, fontFamily: FONT.bold, textAlign: alignStart }}>
                        {normalizePersian(g.genre)}
                      </Text>
                      <Text style={{ color: theme.accentText, fontSize: 11.5, fontFamily: FONT.bold }}>
                        {num(g.percent)}٪
                      </Text>
                    </View>
                    <View style={{ height: 6, borderRadius: 999, backgroundColor: theme.surfaceElevated, overflow: 'hidden' }}>
                      <View style={{ width: `${Math.max(8, Math.min(100, g.percent))}%`, backgroundColor: theme.accent, borderRadius: 999, height: '100%' }} />
                    </View>
                  </View>
                ))}
                {followedArtists.length > 0 ? (
                  <View style={{ gap: 5 }}>
                    <Text style={{ color: theme.muted, fontSize: 10.5, fontFamily: FONT.bold, textAlign: alignStart }}>
                      {m.followedArtists}
                    </Text>
                    <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 6 }}>
                      {followedArtists.map((a) => (
                        <Pressable
                          key={a.id}
                          onPress={() => onOpenArtist?.(a.name, a.id)}
                          style={{
                            borderWidth: 1,
                            borderColor: theme.border,
                            borderRadius: 999,
                            paddingHorizontal: 10,
                            paddingVertical: 4,
                            backgroundColor: theme.card,
                          }}
                        >
                          <Text style={{ color: theme.fg, fontSize: 11, fontFamily: FONT.semi }}>
                            {normalizePersian(a.name)}
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                ) : null}
              </View>
            ) : null}

            {badges.length > 0 ? (
              <View style={[styles.listCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6 }}>
                  <Ionicons name="ribbon-outline" size={15} color={theme.warning} />
                  <Text style={{ color: theme.fg, fontFamily: FONT.bold, fontSize: 12.5 }}>
                    {m.badgesTitle}
                  </Text>
                </View>
                <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 7 }}>
                  {badges.map((b) => (
                    <View
                      key={b.id}
                      style={{
                        width: '48%',
                        padding: 10,
                        borderRadius: 12,
                        borderWidth: 1,
                        borderColor: b.unlocked ? theme.accent : theme.border,
                        backgroundColor: b.unlocked ? theme.accentSoft : theme.card,
                        opacity: b.unlocked ? 1 : 0.72,
                        gap: 3,
                      }}
                    >
                      <Ionicons
                        name={b.unlocked ? 'trophy' : 'trophy-outline'}
                        size={16}
                        color={b.unlocked ? theme.warning : theme.muted}
                      />
                      <Text style={{ color: theme.fg, fontSize: 11.5, fontFamily: FONT.bold, textAlign: alignStart }}>
                        {b.title}
                      </Text>
                      <Text style={{ color: theme.muted, fontSize: 10, textAlign: alignStart }}>
                        {b.unlocked ? m.badgeUnlocked : `${num(b.progress)}/${num(b.target)}`}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {/* active family profile */}
            {profiles.length > 0 ? (
              <View style={[styles.listCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
                <Text style={{ color: theme.fg, fontFamily: FONT.bold, fontSize: 12.5, textAlign: alignStart }}>
                  {t('پروفایل فعال', 'Active profile')}
                </Text>
                <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 7 }}>
                  {profiles.map((p) => {
                    const active = p.id === profileId;
                    const currentProfile = profiles.find((x) => x.id === profileId);
                    return (
                      <Pressable
                        key={p.id}
                        onPress={() => {
                          if (active) return;
                          const pin = getAppSettings().kidPin;
                          if (currentProfile?.kidMode && !p.kidMode && pin) {
                            setPendingProfileId(p.id);
                            setPinAttempt('');
                            setPinError('');
                            return;
                          }
                          onChooseProfile(p.id);
                        }}
                        style={{
                          minHeight: 44,
                          justifyContent: 'center',
                          paddingHorizontal: 14,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: active ? theme.accent : theme.border,
                          backgroundColor: active ? theme.accent : theme.card,
                        }}
                      >
                        <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 4 }}>
                          {p.kidMode ? (
                            <Ionicons name="lock-closed" size={12} color={active ? theme.onAccent : theme.fg} />
                          ) : null}
                          <Text style={{ fontFamily: FONT.semi, fontSize: 12, color: active ? theme.onAccent : theme.fg }}>
                            {p.name}
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
                {pendingProfileId ? (
                  <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 8, marginTop: 8 }}>
                    <TextInput
                      style={{
                        flex: 1,
                        minHeight: 44,
                        borderWidth: 1,
                        borderColor: theme.border,
                        borderRadius: 10,
                        paddingHorizontal: 10,
                        color: theme.fg,
                        textAlign: 'center',
                        backgroundColor: theme.bg,
                      }}
                      placeholderTextColor={theme.muted}
                      placeholder={t('پین ۴ رقمی والدین', '4-digit Kid PIN')}
                      keyboardType="number-pad"
                      secureTextEntry
                      maxLength={4}
                      value={pinAttempt}
                      onChangeText={setPinAttempt}
                    />
                    <ActionBtn
                      variant="primary"
                      small
                      label={t('تأیید', 'Unlock')}
                      onPress={() => {
                        void (async () => {
                          const target = pendingProfileId;
                          const result = await verifyKidPin(pinAttempt);
                          if (result.ok) {
                            setPendingProfileId(null);
                            setPinAttempt('');
                            setPinError('');
                            onChooseProfile(target);
                            return;
                          }
                          const mins = result.lockedForMs ? Math.ceil(result.lockedForMs / 60_000) : 0;
                          setPinError(
                            result.lockedForMs
                              ? t(`تلاش بیش از حد؛ ${num(mins)} دقیقه بعد دوباره`, `Too many tries; retry in ${mins} min`)
                              : t(`پین نادرست است (${num(result.left ?? 0)} تلاش باقی مانده)`, `Wrong PIN (${result.left} left)`),
                          );
                          setPinAttempt('');
                        })();
                      }}
                    />
                  </View>
                ) : null}
                {pinError ? <Text style={{ color: theme.danger, fontSize: 11, textAlign: alignStart }}>{pinError}</Text> : null}
              </View>
            ) : null}

            {isAdmin && onOpenAdmin ? (
              <View style={[styles.listCard, { backgroundColor: theme.card, borderColor: theme.border }]}>
                <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6 }}>
                    <Ionicons name="grid-outline" size={15} color={theme.accentText} />
                    <Text style={{ color: theme.fg, fontFamily: FONT.bold, fontSize: 12.5 }}>{t('مدیریت', 'Admin')}</Text>
                  </View>
                  <Text style={{ color: theme.accentText, fontFamily: FONT.bold, fontSize: 10 }}>{t('ادمین', 'Admin')}</Text>
                </View>
                <Text style={{ color: theme.muted, fontSize: 10.5, lineHeight: 18, textAlign: alignStart }}>
                  {t('دسترسی مدیریتی برای بررسی وضعیت سرور، کاربران و کتابخانه.', 'Admin access to review server health, users and the library.')}
                </Text>
                <ActionBtn variant="ghost" block icon="grid-outline" label={t('باز کردن پنل ادمین', 'Open admin panel')} onPress={onOpenAdmin} />
              </View>
            ) : null}

            {/* .set-list */}
            <SetList>
              <SetRow
                icon="person-outline"
                title={t('حساب کاربری', 'Account')}
                sub={t('نام، ایمیل، شماره موبایل', 'Name, email, phone number')}
                onPress={() => setPanel('account')}
              />
              <SetRow
                icon="shield-checkmark-outline"
                title={t('امنیت حساب', 'Account security')}
                sub={t('گذرواژه، ورود دومرحله‌ای، نشست‌ها', 'Password, two-factor login, sessions')}
                onPress={() => setPanel('security')}
              />
              <SetRow
                icon="settings-outline"
                title={t('تنظیمات', 'Settings')}
                sub={t('پخش، ظاهر، اعلان‌ها', 'Playback, appearance, notifications')}
                onPress={() => openSettings()}
              />
              <SetRow icon="log-out-outline" title={m.logout} danger onPress={onLogout} last />
            </SetList>
          </>
        ) : (
          <>
            <AuthScreen
              compact
              busy={authBusy}
              msg={authMsg}
              needsTotp={needsTotp}
              onCancelTotp={onCancelTotp}
              onSubmit={onAuthSubmit}
              onPhoneAuthed={onPhoneAuthed}
            />

            {recentTracks.length > 0 && onPlayTrack ? (
              <View style={{ gap: 8 }}>
                <SecRow title={t('اخیراً پخش‌شده', 'Recently played')} trailing={num(Math.min(recentTracks.length, 10))} />
                <RtlRail
                  lang={lang}
                  itemCount={Math.min(recentTracks.length, 10)}
                  contentStyle={{ gap: 10, paddingHorizontal: 2, flexDirection: 'row' }}
                >
                  {recentTracks.slice(0, 10).map((tr) => (
                    <RailItem
                      key={`rec-guest-${tr.id}`}
                      uri={tr.coverUrl ? absoluteUrl(tr.coverUrl) : undefined}
                      title={normalizePersian(tr.title)}
                      sub={normalizePersian(tr.artistName)}
                      onPress={() => onPlayTrack(tr, recentTracks)}
                    />
                  ))}
                </RtlRail>
              </View>
            ) : null}
          </>
        )}

        {connectionGroup}

        <Text style={{ color: theme.muted, fontSize: 10, textAlign: 'center', marginTop: 2 }}>
          {t('رادیو کانژه', 'Kanzhe Radio')} · {t('نسخهٔ', 'v')} {num(String(APP_VERSION_NAME ?? ''))}
        </Text>
      </ScrollView>

      {token && me ? (
        <>
          <ListeningStatsModal
            visible={showStats}
            onClose={() => setShowStats(false)}
            token={token}
            onOpenRecap={() => { setShowStats(false); setShowRecap(true); }}
          />
          <RecapModal
            visible={showRecap}
            displayName={me.displayName}
            tracks={tracks}
            likedIds={likedIds}
            playlistCount={playlistCount}
            followedCount={followedArtists.length}
            onClose={() => setShowRecap(false)}
          />
          {shareTrack ? (
            <ShareCardModal
              visible={Boolean(shareTrack)}
              track={shareTrack}
              coverUri={shareTrack.coverUrl ? absoluteUrl(shareTrack.coverUrl) : undefined}
              onClose={() => setShareTrack(null)}
            />
          ) : null}
        </>
      ) : null}

      {settingsModal}
    </View>
  );
}

function StatBox({ value, label, theme }: { value: string; label: string; theme: Theme }) {
  return (
    <View
      style={{
        flex: 1,
        minWidth: 0,
        alignItems: 'center',
        paddingVertical: 10,
        paddingHorizontal: 6,
        borderRadius: 13,
        backgroundColor: theme.card,
        borderWidth: 1,
        borderColor: theme.border,
      }}
    >
      <Text style={{ color: theme.fg, fontFamily: FONT.black, fontSize: 14, fontVariant: ['tabular-nums'] }}>{value}</Text>
      <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 9.5, marginTop: 1 }}>{label}</Text>
    </View>
  );
}

function ActTile({
  icon,
  label,
  onPress,
  theme,
}: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  onPress: () => void;
  theme: Theme;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => ({
        flexBasis: '31%',
        flexGrow: 1,
        minWidth: 0,
        minHeight: 74,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
        paddingVertical: 8,
        paddingHorizontal: 6,
        borderRadius: 13,
        borderWidth: 1,
        borderColor: theme.border,
        backgroundColor: pressed ? theme.surfaceElevated : theme.card,
      })}
    >
      <Ionicons name={icon} size={18} color={theme.accentText} />
      <Text style={{ color: theme.fg, fontSize: 10.5, fontFamily: FONT.semi, textAlign: 'center' }} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: {
    paddingHorizontal: GUTTER,
    paddingTop: safeTopInset(SPACE.sm),
    paddingBottom: SPACE.xxl,
    gap: 12,
  },
  hero: {
    position: 'relative',
    overflow: 'hidden',
    borderRadius: 18,
    borderWidth: 1,
    padding: 15,
    gap: 11,
  },
  avatar: {
    width: 62,
    height: 62,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarText: { fontSize: 24, fontFamily: FONT.black },
  actGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  roomCard: {
    position: 'relative',
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
    padding: 11,
    borderRadius: 14,
    borderWidth: 1,
  },
  roomArt: {
    width: 48,
    height: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roomBtn: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  recapBanner: {
    position: 'relative',
    overflow: 'hidden',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 15,
    borderWidth: 1,
  },
  recapIcon: {
    width: 40,
    height: 40,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listCard: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    gap: 6,
  },
});
