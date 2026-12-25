import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '../ui/Icon';
import type { Track } from '@kanzhe/core';
import { AuthScreen } from '../AuthScreen';
import { absoluteUrl, apiUrl } from '../config';
import { CoverArt } from '../CoverArt';
import { getAppSettings } from '../settings-store';
import { verifyKidPin } from '../kid-lock';
import { useAppLang } from '../i18n';
import { normalizePersian } from '../persian';
import { loadRecentHistory, subscribeRecentHistory } from '../recent-history';
import { RecapModal } from '../RecapModal';
import { ListeningStatsModal } from './ListeningStatsModal';
import { RoomPanel, type PartyQueueEntry } from '../RoomPanel';
import { SettingsModal } from './SettingsModal';
import { useAppTheme, type Theme } from '../theme';
import { Card, IconButton, PressableScale, SectionHeader } from '../ui';
import { FONT, GUTTER, RADIUS, SPACE, TYPE, safeBottomInset, safeTopInset, typeStyle } from '../ui/tokens';
import type { Profile, RoomSummary } from '../types';
import { authHeader } from '../api';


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
  me: { id: string; displayName: string; email?: string } | null;
  profiles: Profile[];
  profileId: string | null;
  rooms: RoomSummary[];
  showRooms: boolean;
  roomCode: string;
  partyQueue: PartyQueueEntry[];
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
}

export function SocialProfileScreen({
  token,
  me,
  profiles,
  profileId,
  rooms,
  showRooms,
  roomCode,
  partyQueue,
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
}: SocialProfileScreenProps) {
  const { lang, setLang, rowDir, alignStart: dynAlign, m, num } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme, rowDir, dynAlign), [theme, rowDir, dynAlign]);
  const [badges, setBadges] = useState<Badge[]>([]);
  const [followedArtists, setFollowedArtists] = useState<Array<{ id: string; name: string }>>([]);
  const [showRecap, setShowRecap] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [pendingProfileId, setPendingProfileId] = useState<string | null>(null);
  const [pinAttempt, setPinAttempt] = useState('');
  const [pinError, setPinError] = useState('');
  const [recentTracks, setRecentTracks] = useState<Track[]>([]);
  useEffect(() => {
    void loadRecentHistory().then(setRecentTracks);
    return subscribeRecentHistory(() => { void loadRecentHistory().then(setRecentTracks); });
  }, []);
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

  return (
    <View style={styles.scroll}>
      {/* Cinematic wash behind the identity header; the lists below sit on the
          plain surface so they scan like a document. */}
      <LinearGradient
        pointerEvents="none"
        colors={[theme.accentSoft, 'transparent']}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 300 }}
      />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between' }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[styles.heading, { textAlign: dynAlign }]}>{m.profileHeading}</Text>
          <Text style={[styles.headingSub, { textAlign: dynAlign }]}>{m.profileSub}</Text>
        </View>
        <IconButton
          name="settings-outline"
          size={48}
          iconSize={20}
          tone="ghost"
          onPress={() => setShowSettings(true)}
          accessibilityLabel={lang === 'fa' ? 'تنظیمات' : 'Settings'}
        />
      </View>

      {token && me ? (
        <>
          {/* Identity card: a plain surface with a hairline border. The old
              accent gradient + white KPI blocks read as three pasted layers in the
              light theme, and the avatar's white ring looked like a second card. */}
          <View style={styles.heroCard}>
            <View style={[styles.profileTop, { flexDirection: rowDir }]}>
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>{me.displayName.slice(0, 1).toUpperCase()}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text numberOfLines={1} style={[typeStyle(TYPE.bodyStrong), { color: theme.fg, fontSize: 17, fontFamily: FONT.black, textAlign: dynAlign }]}>
                  {me.displayName}
                </Text>
                {me.email ? (
                  <Text numberOfLines={1} style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: dynAlign }]}>
                    {me.email}
                  </Text>
                ) : null}
              </View>
              <Pressable
                onPress={onLogout}
                style={({ pressed }) => [styles.logoutBtn, pressed && { opacity: 0.7 }]}
                accessibilityRole="button"
                accessibilityLabel={m.logout}
              >
                <Ionicons name="log-out-outline" size={15} color={theme.danger} />
                <Text style={styles.logoutText}>{m.logout}</Text>
              </Pressable>
            </View>

            <View style={[styles.kpiRow, { flexDirection: rowDir }]}>
              <View style={styles.kpiBox}>
                <Text style={styles.kpiVal}>{num(likedIds.length)}</Text>
                <Text numberOfLines={1} style={styles.kpiLabel}>{m.likedStat}</Text>
              </View>
              <View style={styles.kpiBox}>
                <Text style={styles.kpiVal}>{num(playlistCount)}</Text>
                <Text numberOfLines={1} style={styles.kpiLabel}>{m.playlistStat}</Text>
              </View>
              <View style={styles.kpiBox}>
                <Text style={styles.kpiVal}>{num(followedArtists.length)}</Text>
                <Text numberOfLines={1} style={styles.kpiLabel}>{m.followedStat}</Text>
              </View>
            </View>
          </View>

          {/* Quick actions: the profile used to be a stack of identical grey cards,
              so the things a listener actually does here were invisible. Four tiles,
              one row, right under the identity card. */}
          <View style={styles.actionGrid}>
            <PressableScale style={styles.actionTile} onPress={() => setShowStats(true)} accessibilityLabel={lang === 'fa' ? 'آمار شنیداری' : 'Listening stats'}>
              <View style={[styles.actionIcon, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="stats-chart" size={18} color={theme.accentText} />
              </View>
              <Text style={styles.actionLabel}>{lang === 'fa' ? 'آمار شنیداری' : 'Listening stats'}</Text>
            </PressableScale>
            <PressableScale style={styles.actionTile} onPress={() => setShowRecap(true)} accessibilityLabel={lang === 'fa' ? 'بازپخش سالانه' : 'Your recap'}>
              <View style={[styles.actionIcon, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="sparkles" size={18} color={theme.accentText} />
              </View>
              <Text style={styles.actionLabel}>{lang === 'fa' ? 'بازپخش سالانه' : 'Your recap'}</Text>
            </PressableScale>
            <PressableScale style={styles.actionTile} onPress={() => setShowSettings(true)} accessibilityLabel={lang === 'fa' ? 'تنظیمات' : 'Settings'}>
              <View style={[styles.actionIcon, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="options" size={18} color={theme.accentText} />
              </View>
              <Text style={styles.actionLabel}>{lang === 'fa' ? 'تنظیمات' : 'Settings'}</Text>
            </PressableScale>
            {isAdmin && onOpenAdmin ? (
              <PressableScale style={styles.actionTile} onPress={onOpenAdmin} accessibilityLabel={lang === 'fa' ? 'مدیریت' : 'Admin'}>
                <View style={[styles.actionIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="shield-checkmark" size={18} color={theme.accentText} />
                </View>
                <Text style={styles.actionLabel}>{lang === 'fa' ? 'مدیریت' : 'Admin'}</Text>
              </PressableScale>
            ) : (
              <PressableScale style={styles.actionTile} onPress={() => setShowSettings(true)} accessibilityLabel={lang === 'fa' ? 'آفلاین' : 'Offline'}>
                <View style={[styles.actionIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="download-outline" size={18} color={theme.accentText} />
                </View>
                <Text style={styles.actionLabel}>{lang === 'fa' ? 'آفلاین' : 'Offline'}</Text>
              </PressableScale>
            )}
          </View>

          <Card style={styles.sectionCard}>
            <RoomPanel
              rooms={rooms}
              showRooms={showRooms}
              roomCode={roomCode}
              activeRoomId={activeRoomId}
              partyQueue={partyQueue}
              onToggle={onToggleRooms}
              onChangeCode={onChangeRoomCode}
              onJoin={onJoinRoom}
              onCreate={onCreateRoom}
              onLeave={onLeaveRoom}
              onReact={onReactRoom}
              onVote={onVoteParty}
            />
          </Card>

          {recentTracks.length > 0 && onPlayTrack && (
            <View style={styles.section}>
              <SectionHeader title={lang === 'fa' ? 'اخیراً پخش‌شده' : 'Recently Played'} icon="time-outline" />
              <RtlRail lang={lang} itemCount={recentTracks.slice(0, 10).length} contentStyle={{ gap: 12, paddingHorizontal: 2, flexDirection: rowDir }}>
                {recentTracks.slice(0, 10).map((t) => (
                  <PressableScale
                    key={`rec-${t.id}`}
                    onPress={() => onPlayTrack(t, recentTracks)}
                    style={styles.railItem}
                    accessibilityLabel={t.title}
                  >
                    <CoverArt uri={t.coverUrl ? absoluteUrl(t.coverUrl) : undefined} size={120} radius={RADIUS.md} />
                    <Text numberOfLines={1} style={[styles.plName, { textAlign: dynAlign }]}>{t.title}</Text>
                    <Text numberOfLines={1} style={[styles.plMeta, { textAlign: dynAlign }]}>{t.artistName}</Text>
                  </PressableScale>
                ))}
              </RtlRail>
            </View>
          )}

          {playlists.length > 0 && (
            <View style={styles.section}>
              <SectionHeader title={lang === 'fa' ? 'پلی‌لیست‌های من' : 'My playlists'} icon="albums-outline" />
              <RtlRail lang={lang} itemCount={playlists.slice(0, 12).length} contentStyle={{ gap: 12, paddingHorizontal: 2, flexDirection: rowDir }}>
                {playlists.slice(0, 12).map((pl) => (
                  <PressableScale
                    key={pl.id}
                    onPress={() => onOpenPlaylist?.(pl.id, pl.name)}
                    style={styles.railItem}
                    accessibilityLabel={pl.name}
                  >
                    <CoverArt uri={pl.coverUrl ? absoluteUrl(pl.coverUrl) : undefined} size={120} radius={RADIUS.md} />
                    <Text numberOfLines={1} style={[styles.plName, { textAlign: dynAlign }]}>{pl.name}</Text>
                    <Text numberOfLines={1} style={[styles.plMeta, { textAlign: dynAlign }]}>
                      {num(pl.trackCount ?? pl.trackIds?.length ?? 0)} {lang === 'fa' ? 'قطعه' : 'tracks'}
                    </Text>
                  </PressableScale>
                ))}
              </RtlRail>
            </View>
          )}

          {likedIds.length > 0 && (
            <Card style={styles.sectionCard}>
              <View style={[styles.titleRow, { flexDirection: rowDir, justifyContent: 'space-between' }]}>
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 8 }}>
                  <Ionicons name="heart" size={17} color={theme.danger} />
                  <Text style={styles.cardTitle}>{lang === 'fa' ? 'آهنگ‌های پسندیده' : 'Liked songs'}</Text>
                </View>
                {onPlayTrack && (
                  <Pressable
                    onPress={() => {
                      const liked = tracks.filter((t) => likedIds.includes(t.id));
                      if (liked.length > 0) onPlayTrack(liked[0]!, liked);
                    }}
                    style={[styles.playAll, { flexDirection: rowDir }]}
                  >
                    <Ionicons name="play" size={13} color={theme.bg} />
                    <Text style={styles.playAllText}>{lang === 'fa' ? 'پخش همه' : 'Play all'}</Text>
                  </Pressable>
                )}
              </View>
              <View style={{ gap: 4 }}>
                {tracks.filter((t) => likedIds.includes(t.id)).slice(0, 5).map((t) => (
                  <Pressable
                    key={t.id}
                    onPress={() => {
                      const liked = tracks.filter((x) => likedIds.includes(x.id));
                      onPlayTrack?.(t, liked);
                    }}
                    style={[styles.likedRow, { flexDirection: rowDir }]}
                  >
                    <Ionicons name="heart" size={13} color={theme.danger} />
                    <Text numberOfLines={1} style={[styles.likedTitle, { textAlign: dynAlign }]}>{normalizePersian(t.title)}</Text>
                    <Text numberOfLines={1} style={[styles.likedArtist, { textAlign: dynAlign }]}>{normalizePersian(t.artistName)}</Text>
                  </Pressable>
                ))}
              </View>
            </Card>
          )}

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

          {dashboard && (
            <Card style={styles.sectionCard}>
              <View style={[styles.titleRow, { flexDirection: rowDir, justifyContent: 'space-between' }]}>
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 8 }}>
                  <Ionicons name="pulse-outline" size={18} color={theme.accent} />
                  <Text style={styles.cardTitle}>
                    {lang === 'fa' ? 'DNA سلیقه و فعالیت شنیداری' : 'Taste DNA & Listening Streak'}
                  </Text>
                </View>
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 4 }}>
                  <Ionicons name="flame" size={13} color={theme.warning} />
                  <Text style={{ color: theme.warning, fontSize: 12, fontFamily: FONT.black }}>
                    {num(dashboard.streakDays)} {lang === 'fa' ? 'روز' : 'd'} · {num(dashboard.totalPlays)} {lang === 'fa' ? 'پخش' : 'plays'}
                  </Text>
                </View>
              </View>
              {(() => {
                const counts = new Map<string, number>();
                const likedSet = new Set(likedIds);
                for (const t of [...recentTracks, ...tracks.filter((x) => likedSet.has(x.id))]) {
                  if (!t.artistName) continue;
                  counts.set(t.artistName, (counts.get(t.artistName) ?? 0) + 1);
                }
                const topArtists = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
                if (topArtists.length === 0) return null;
                return (
                  <View style={{ gap: 6, marginTop: 8 }}>
                    <Text style={{ color: theme.muted, fontSize: 11, fontFamily: FONT.bold, textAlign: dynAlign }}>
                      {lang === 'fa' ? 'هنرمندان محبوب شما:' : 'Your Top Artists:'}
                    </Text>
                    <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 6 }}>
                      {topArtists.map(([name, cnt]) => (
                        <Pressable
                          key={name}
                          onPress={() => onOpenArtist?.(name)}
                          style={{ backgroundColor: theme.accentSoft, borderWidth: 1, borderColor: theme.accent, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}
                        >
                          <Text style={{ color: theme.accent, fontSize: 11.5, fontFamily: FONT.bold }}>
                            {name} ({num(cnt)})
                          </Text>
                        </Pressable>
                      ))}
                    </View>
                  </View>
                );
              })()}
              {dashboard.topGenres.slice(0, 3).map((g) => (
                <View key={g.genre} style={{ gap: 4 }}>
                  <View style={{ flexDirection: rowDir, justifyContent: 'space-between' }}>
                    <Text style={{ color: theme.fg, fontSize: 12, fontFamily: FONT.bold }}>{g.genre}</Text>
                    <Text style={{ color: theme.accent, fontSize: 12, fontFamily: FONT.bold }}>{num(g.percent)}%</Text>
                  </View>
                  <View style={{ height: 6, borderRadius: 3, backgroundColor: theme.surfaceElevated, overflow: 'hidden', flexDirection: rowDir }}>
                    <View style={{ width: `${Math.max(8, g.percent)}%`, backgroundColor: theme.accent, borderRadius: 3 }} />
                  </View>
                </View>
              ))}
            </Card>
          )}

          {profiles.length > 0 && (
            <Card style={styles.sectionCard}>
              <Text style={styles.cardTitle}>پروفایل فعال</Text>
              <View style={styles.chips}>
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
                      style={[styles.chip, active && styles.chipActive]}
                    >
                      <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 4 }}>
                        {p.kidMode ? (
                          <Ionicons name="lock-closed" size={12} color={active ? theme.onAccent : theme.fg} />
                        ) : null}
                        <Text style={[styles.chipText, active && styles.chipTextActive]}>{p.name}</Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
              {pendingProfileId && (
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 8, marginTop: 8 }}>
                  <TextInput
                    style={{ flex: 1, borderWidth: 1, borderColor: theme.border, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, color: theme.fg, textAlign: 'center' }}
                    placeholder={lang === 'fa' ? 'پین ۴ رقمی والدین' : '4-digit Kid PIN'}
                    placeholderTextColor={theme.placeholder}
                    keyboardType="number-pad"
                    secureTextEntry
                    maxLength={4}
                    value={pinAttempt}
                    onChangeText={setPinAttempt}
                  />
                  <Pressable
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
                        // Say what is left instead of a bare "wrong": the lockout
                        // after five misses must be visible, not a silent no-op.
                        const mins = result.lockedForMs ? Math.ceil(result.lockedForMs / 60_000) : 0;
                        setPinError(
                          result.lockedForMs
                            ? (lang === 'fa' ? `تلاش بیش از حد؛ ${mins} دقیقه بعد دوباره` : `Too many tries; retry in ${mins} min`)
                            : (lang === 'fa' ? `پین نادرست است (${result.left} تلاش باقی مانده)` : `Wrong PIN (${result.left} left)`),
                        );
                        setPinAttempt('');
                      })();
                    }}
                    style={[styles.chip, styles.chipActive]}
                  >
                    <Text style={styles.chipTextActive}>{lang === 'fa' ? 'تأیید' : 'Unlock'}</Text>
                  </Pressable>
                </View>
              )}
              {pinError ? <Text style={{ color: theme.danger, fontSize: 12 }}>{pinError}</Text> : null}
            </Card>
          )}

          {followedArtists.length > 0 && (
            <Card style={styles.sectionCard}>
              <View style={styles.titleRow}>
                <Ionicons name="people-outline" size={17} color={theme.accent} />
                <Text style={styles.cardTitle}>{m.followedArtists}</Text>
              </View>
              <View style={styles.chips}>
                {followedArtists.map((a) => (
                  <Pressable
                    key={a.id}
                    onPress={() => onOpenArtist?.(a.name, a.id)}
                    style={styles.chip}
                  >
                    <Text style={styles.chipText}>{a.name}</Text>
                  </Pressable>
                ))}
              </View>
            </Card>
          )}

          {badges.length > 0 && (
            <Card style={styles.sectionCard}>
              <View style={styles.titleRow}>
                <Ionicons name="ribbon-outline" size={17} color={theme.warning} />
                <Text style={styles.cardTitle}>{m.badgesTitle}</Text>
              </View>
              <View style={styles.badgeGrid}>
                {badges.map((b) => (
                  <View key={b.id} style={[styles.badgeItem, b.unlocked && styles.badgeUnlocked]}>
                    <Ionicons
                      name={b.unlocked ? 'trophy' : 'trophy-outline'}
                      size={18}
                      color={b.unlocked ? theme.warning : theme.muted}
                    />
                    <Text style={styles.badgeTitle}>{b.title}</Text>
                    <Text style={styles.badgeSub}>
                      {b.unlocked ? m.badgeUnlocked : `${num(b.progress)}/${num(b.target)}`}
                    </Text>
                  </View>
                ))}
              </View>
            </Card>
          )}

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

          {recentTracks.length > 0 && onPlayTrack && (
            <View style={styles.section}>
              <SectionHeader title={lang === 'fa' ? 'اخیراً پخش‌شده' : 'Recently Played'} icon="time-outline" />
              <RtlRail lang={lang} itemCount={recentTracks.slice(0, 10).length} contentStyle={{ gap: 12, paddingHorizontal: 2, flexDirection: rowDir }}>
                {recentTracks.slice(0, 10).map((t) => (
                  <PressableScale
                    key={`rec-guest-${t.id}`}
                    onPress={() => onPlayTrack(t, recentTracks)}
                    style={styles.railItem}
                    accessibilityLabel={t.title}
                  >
                    <CoverArt uri={t.coverUrl ? absoluteUrl(t.coverUrl) : undefined} size={120} radius={RADIUS.md} />
                    <Text numberOfLines={1} style={[styles.plName, { textAlign: dynAlign }]}>{t.title}</Text>
                    <Text numberOfLines={1} style={[styles.plMeta, { textAlign: dynAlign }]}>{t.artistName}</Text>
                  </PressableScale>
                ))}
              </RtlRail>
            </View>
          )}
        </>
      )}

      {/* Bilingual Language Switcher (Persian RTL / English LTR) */}
      <Card style={[styles.sectionCard, { flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between' }]}>
        <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 8 }}>
          <Ionicons name="language-outline" size={18} color={theme.accent} />
          <Text style={styles.cardTitle}>{m.languageTitle}</Text>
        </View>
        <View style={{ flexDirection: rowDir, gap: 6 }}>
          <Pressable
            onPress={() => setLang('fa')}
            style={[styles.chip, lang === 'fa' && styles.chipActive]}
          >
            <Text style={[styles.chipText, lang === 'fa' && styles.chipTextActive]}>فارسی</Text>
          </Pressable>
          <Pressable
            onPress={() => setLang('en')}
            style={[styles.chip, lang === 'en' && styles.chipActive]}
          >
            <Text style={[styles.chipText, lang === 'en' && styles.chipTextActive]}>English</Text>
          </Pressable>
        </View>
      </Card>

      {/* Server address + test-connection is useful to every listener (self-hosted
          instances, LAN servers), not only admins. */}
      <Pressable
        onPress={onChangeServer}
        style={styles.serverBtn}
        accessibilityRole="button"
        accessibilityLabel={m.changeServer}
      >
        <Ionicons name="server-outline" size={16} color={theme.muted} />
        <Text style={styles.serverText}>{m.changeServer}</Text>
      </Pressable>

      <SettingsModal
        visible={showSettings}
        onClose={() => setShowSettings(false)}
        me={me}
        isAdmin={isAdmin}
        onChangeServer={onChangeServer}
        onLogout={onLogout}
      />
      </ScrollView>
    </View>
  );
}

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse', alignStart: 'left' | 'right') => StyleSheet.create({
  scroll: { flex: 1 },
  // The mini player floats over this list and the tab bar sits under it, so the
  // content reserves both layers' height plus a breathing gap.
  content: {
    paddingHorizontal: GUTTER,
    paddingTop: safeTopInset(SPACE.sm),
    paddingBottom: safeBottomInset(148),
    gap: 14,
  },
  heading: { color: theme.fg, fontSize: 20, fontFamily: FONT.black, lineHeight: 26, textAlign: alignStart },
  headingSub: { color: theme.muted, fontSize: 11, fontFamily: FONT.regular, marginTop: 1, textAlign: alignStart },
  heroCard: {
    borderRadius: 18,
    padding: 15,
    gap: 11,
    backgroundColor: theme.card,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    overflow: 'hidden',
  },
  profileTop: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 12,
  },
  section: { gap: SPACE.md },
  railItem: { width: 120, gap: 6, alignItems: 'flex-start' },
  plName: { color: theme.fg, fontSize: 12.5, fontFamily: FONT.bold },
  plMeta: { color: theme.muted, fontSize: 12 },
  playAll: { alignItems: 'center', gap: 5, backgroundColor: theme.accent, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  playAllText: { color: theme.bg, fontSize: 11, fontFamily: FONT.black },
  likedRow: { alignItems: 'center', gap: SPACE.sm, minHeight: 48, paddingVertical: SPACE.xs },
  likedTitle: { flex: 1, minWidth: 0, color: theme.fg, fontSize: 12.5, fontFamily: FONT.semi },
  likedArtist: { color: theme.muted, fontSize: 11, maxWidth: '38%' },
  actionGrid: { flexDirection: rowDir, flexWrap: 'wrap', gap: 8 },
  actionTile: {
    flexBasis: '30%',
    flexGrow: 1,
    minWidth: 0,
    minHeight: 74,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8,
    paddingHorizontal: 6,
    borderRadius: 13,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  actionIcon: { alignItems: 'center', justifyContent: 'center' },
  actionLabel: { color: theme.fg, fontSize: 10.5, fontFamily: FONT.semi, textAlign: 'center' },
  kpiRow: {
    gap: 6,
  },
  kpiBox: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    gap: 2,
    paddingVertical: 10,
    paddingHorizontal: 4,
    borderRadius: 13,
    backgroundColor: theme.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  // Hairline separators instead of three white boxes: fewer surfaces, and it
  // survives the light theme where white-on-white looked like empty placeholders.
  kpiVal: { color: theme.fg, fontSize: 14, fontFamily: FONT.black },
  kpiLabel: { color: theme.muted, fontSize: 9.5 },
  avatar: {
    width: 62,
    height: 62,
    borderRadius: 17,
    backgroundColor: theme.accentSoft,
    borderWidth: 1,
    borderColor: theme.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: theme.accentText, fontSize: 24, fontFamily: FONT.black },
  name: { color: theme.fg, fontSize: 16, fontFamily: FONT.black, textAlign: alignStart },
  email: { color: theme.muted, fontSize: 12, marginTop: 2, textAlign: alignStart },
  logoutBtn: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    minHeight: 48,
    borderRadius: RADIUS.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  logoutText: { color: theme.danger, fontSize: 12, fontFamily: FONT.bold },
  sectionCard: {
    borderRadius: RADIUS.md,
    gap: SPACE.md,
  },
  titleRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 6,
  },
  cardTitle: { color: theme.fg, fontSize: 15, fontFamily: FONT.bold, textAlign: alignStart },
  chips: {
    flexDirection: rowDir,
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    minHeight: 48,
    justifyContent: 'center',
    borderRadius: RADIUS.pill,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
  },
  chipActive: {
    backgroundColor: theme.accent,
    borderColor: theme.accent,
  },
  chipText: { color: theme.fg, fontSize: 12, fontFamily: FONT.semi },
  chipTextActive: { color: theme.onAccent, fontFamily: FONT.black },
  badgeGrid: {
    flexDirection: rowDir,
    flexWrap: 'wrap',
    gap: 8,
  },
  badgeItem: {
    width: '48%',
    padding: SPACE.md,
    borderRadius: RADIUS.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    opacity: 0.7,
    gap: SPACE.xs,
  },
  badgeUnlocked: {
    borderColor: theme.accent,
    backgroundColor: theme.accentSoft,
    opacity: 1,
  },
  badgeTitle: { color: theme.fg, fontSize: 12, fontFamily: FONT.bold, textAlign: alignStart },
  badgeSub: { color: theme.muted, fontSize: 11, textAlign: alignStart },
  serverBtn: {
    flexDirection: rowDir,
    gap: 6,
    minHeight: 48,
    borderRadius: RADIUS.sm,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  serverText: { color: theme.muted, fontSize: 13, fontFamily: FONT.semi },
});
