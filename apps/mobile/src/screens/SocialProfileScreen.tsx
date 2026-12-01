import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import type { Track } from '@jamiomusic/core';
import { AuthScreen } from '../AuthScreen';
import { absoluteUrl, apiUrl } from '../config';
import { CoverArt } from '../CoverArt';
import { loadDataSaver, setDataSaverEnabled } from '../data-saver';
import { useAppLang } from '../i18n';
import { normalizePersian } from '../persian';
import { loadRecentHistory, subscribeRecentHistory } from '../recent-history';
import { RecapModal } from '../RecapModal';
import { ListeningStatsModal } from './ListeningStatsModal';
import { RoomPanel, type PartyQueueEntry } from '../RoomPanel';
import { SettingsModal } from './SettingsModal';
import { useAppTheme, type Theme } from '../theme';
import type { Profile, RoomSummary } from '../types';
import { authHeader } from '../api';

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
  onLogout,
  onChooseProfile,
  onToggleRooms,
  onChangeRoomCode,
  onJoinRoom,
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
  const [recentTracks, setRecentTracks] = useState<Track[]>([]);
  const [dataSaver, setDataSaver] = useState(false);
  useEffect(() => {
    void loadDataSaver().then(setDataSaver);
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
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={[styles.heading, { textAlign: dynAlign }]}>{m.profileHeading}</Text>
        <Pressable
          onPress={() => setShowSettings(true)}
          accessibilityLabel={lang === 'fa' ? 'تنظیمات' : 'Settings'}
          style={{ flexDirection: rowDir, alignItems: 'center', gap: 6, backgroundColor: theme.card, borderWidth: 1, borderColor: theme.border, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12 }}
        >
          <Ionicons name="settings-outline" size={18} color={theme.accent} />
          <Text style={{ color: theme.fg, fontSize: 12, fontWeight: '700' }}>
            {lang === 'fa' ? 'تنظیمات' : 'Settings'}
          </Text>
        </Pressable>
      </View>

      {recentTracks.length > 0 && onPlayTrack && (
        <View style={styles.sectionCard}>
          <View style={[styles.titleRow, { flexDirection: rowDir }]}>
            <Ionicons name="time-outline" size={17} color={theme.accent} />
            <Text style={styles.cardTitle}>{lang === 'fa' ? 'اخیراً پخش‌شده' : 'Recently Played'}</Text>
          </View>
          <View style={{ gap: 6 }}>
            {recentTracks.slice(0, 5).map((t) => (
              <Pressable
                key={t.id}
                onPress={() => onPlayTrack(t, recentTracks)}
                style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ color: theme.fg, fontSize: 13, fontWeight: '600', textAlign: dynAlign }}>{t.title}</Text>
                  <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 11, textAlign: dynAlign }}>{t.artistName}</Text>
                </View>
                <Ionicons name="play-circle-outline" size={20} color={theme.accent} />
              </Pressable>
            ))}
          </View>
        </View>
      )}

      {/* Bilingual Language Switcher (Persian RTL / English LTR) */}
      <View style={[styles.sectionCard, { flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between' }]}>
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
      </View>

      {token && me ? (
        <>
          <LinearGradient colors={[theme.accentSoft, theme.card]} style={styles.heroCard}>
            <View style={[styles.profileTop, { flexDirection: rowDir }]}>
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>{me.displayName.slice(0, 1).toUpperCase()}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.name, { textAlign: dynAlign }]}>{me.displayName}</Text>
                {me.email && <Text style={[styles.email, { textAlign: dynAlign }]}>{me.email}</Text>}
              </View>
              <Pressable onPress={onLogout} style={styles.logoutBtn}>
                <Ionicons name="log-out-outline" size={16} color={theme.danger} />
                <Text style={styles.logoutText}>{m.logout}</Text>
              </Pressable>
            </View>
            <View style={[styles.kpiRow, { flexDirection: rowDir }]}>
              <View style={styles.kpiBox}>
                <Text style={styles.kpiVal}>{num(likedIds.length)}</Text>
                <Text style={styles.kpiLabel}>{m.likedStat}</Text>
              </View>
              <View style={styles.kpiBox}>
                <Text style={styles.kpiVal}>{num(playlistCount)}</Text>
                <Text style={styles.kpiLabel}>{m.playlistStat}</Text>
              </View>
              <View style={styles.kpiBox}>
                <Text style={styles.kpiVal}>{num(followedArtists.length)}</Text>
                <Text style={styles.kpiLabel}>{m.followedStat}</Text>
              </View>
            </View>
          </LinearGradient>

          {/* Quick actions: the profile used to be a stack of identical grey cards,
              so the things a listener actually does here were invisible. Four tiles,
              one row, right under the identity card. */}
          <View style={styles.actionGrid}>
            <Pressable style={styles.actionTile} onPress={() => setShowStats(true)}>
              <View style={[styles.actionIcon, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="stats-chart" size={19} color={theme.accent} />
              </View>
              <Text style={styles.actionLabel}>{lang === 'fa' ? 'آمار شنیداری' : 'Listening stats'}</Text>
            </Pressable>
            <Pressable style={styles.actionTile} onPress={() => setShowRecap(true)}>
              <View style={[styles.actionIcon, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="sparkles" size={19} color={theme.accent} />
              </View>
              <Text style={styles.actionLabel}>{lang === 'fa' ? 'بازپخش سالانه' : 'Your recap'}</Text>
            </Pressable>
            <Pressable style={styles.actionTile} onPress={() => setShowSettings(true)}>
              <View style={[styles.actionIcon, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="options" size={19} color={theme.accent} />
              </View>
              <Text style={styles.actionLabel}>{lang === 'fa' ? 'تنظیمات' : 'Settings'}</Text>
            </Pressable>
            {isAdmin && onOpenAdmin ? (
              <Pressable style={styles.actionTile} onPress={onOpenAdmin}>
                <View style={[styles.actionIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="shield-checkmark" size={19} color={theme.accent} />
                </View>
                <Text style={styles.actionLabel}>{lang === 'fa' ? 'مدیریت' : 'Admin'}</Text>
              </Pressable>
            ) : (
              <Pressable style={styles.actionTile} onPress={() => setShowSettings(true)}>
                <View style={[styles.actionIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="download-outline" size={19} color={theme.accent} />
                </View>
                <Text style={styles.actionLabel}>{lang === 'fa' ? 'آفلاین' : 'Offline'}</Text>
              </Pressable>
            )}
          </View>

          {playlists.length > 0 && (
            <View style={{ gap: 10 }}>
              <View style={[styles.sectionHead, { flexDirection: rowDir }]}>
                <Ionicons name="albums-outline" size={17} color={theme.accent} />
                <Text style={styles.sectionTitle}>{lang === 'fa' ? 'پلی‌لیست‌های من' : 'My playlists'}</Text>
                <Text style={styles.sectionCount}>{num(playlists.length)}</Text>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingHorizontal: 2, flexDirection: rowDir }}>
                {playlists.slice(0, 12).map((pl) => (
                  <Pressable
                    key={pl.id}
                    onPress={() => onOpenPlaylist?.(pl.id, pl.name)}
                    style={{ width: 118, gap: 6 }}
                  >
                    <CoverArt uri={pl.coverUrl ? absoluteUrl(pl.coverUrl) : undefined} size={118} radius={14} />
                    <Text numberOfLines={1} style={[styles.plName, { textAlign: dynAlign }]}>{pl.name}</Text>
                    <Text numberOfLines={1} style={[styles.plMeta, { textAlign: dynAlign }]}>
                      {num(pl.trackCount ?? pl.trackIds?.length ?? 0)} {lang === 'fa' ? 'قطعه' : 'tracks'}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          )}

          {likedIds.length > 0 && (
            <View style={styles.sectionCard}>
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
            </View>
          )}

          {isAdmin && onOpenAdmin && (
            <Pressable
              onPress={onOpenAdmin}
              style={[styles.sectionCard, { flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between' }]}
            >
              <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 10 }}>
                <Ionicons name="shield-checkmark-outline" size={20} color={theme.accent} />
                <Text style={styles.cardTitle}>{m.adminPanelTitle}</Text>
              </View>
              <Ionicons name={lang === 'fa' ? 'chevron-back' : 'chevron-forward'} size={18} color={theme.muted} />
            </Pressable>
          )}

          <Pressable
            onPress={() => setShowStats(true)}
            style={[styles.sectionCard, { flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between' }]}
          >
            <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 10 }}>
              <Ionicons name="stats-chart-outline" size={20} color={theme.warning} />
              <Text style={styles.cardTitle}>{m.recapTitle}</Text>
            </View>
            <Ionicons name={lang === 'fa' ? 'chevron-back' : 'chevron-forward'} size={18} color={theme.muted} />
          </Pressable>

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
            <View style={styles.sectionCard}>
              <View style={[styles.titleRow, { flexDirection: rowDir, justifyContent: 'space-between' }]}>
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 8 }}>
                  <Ionicons name="pulse-outline" size={18} color={theme.accent} />
                  <Text style={styles.cardTitle}>
                    {lang === 'fa' ? 'DNA سلیقه و فعالیت شنیداری' : 'Taste DNA & Listening Streak'}
                  </Text>
                </View>
                <Text style={{ color: theme.warning, fontSize: 12, fontWeight: '800' }}>
                  🔥 {num(dashboard.streakDays)} {lang === 'fa' ? 'روز' : 'd'} · {num(dashboard.totalPlays)} {lang === 'fa' ? 'پخش' : 'plays'}
                </Text>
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
                    <Text style={{ color: theme.muted, fontSize: 11, fontWeight: '700', textAlign: dynAlign }}>
                      {lang === 'fa' ? 'هنرمندان محبوب شما:' : 'Your Top Artists:'}
                    </Text>
                    <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 6 }}>
                      {topArtists.map(([name, cnt]) => (
                        <Pressable
                          key={name}
                          onPress={() => onOpenArtist?.(name)}
                          style={{ backgroundColor: theme.accentSoft, borderWidth: 1, borderColor: theme.accent, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 }}
                        >
                          <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '700' }}>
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
                    <Text style={{ color: theme.fg, fontSize: 12, fontWeight: '700' }}>{g.genre}</Text>
                    <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }}>{num(g.percent)}%</Text>
                  </View>
                  <View style={{ height: 6, borderRadius: 3, backgroundColor: theme.surfaceElevated, overflow: 'hidden', flexDirection: rowDir }}>
                    <View style={{ width: `${Math.max(8, g.percent)}%`, backgroundColor: theme.accent, borderRadius: 3 }} />
                  </View>
                </View>
              ))}
            </View>
          )}

          {profiles.length > 0 && (
            <View style={styles.sectionCard}>
              <Text style={styles.cardTitle}>پروفایل فعال</Text>
              <View style={styles.chips}>
                {profiles.map((p) => {
                  const active = p.id === profileId;
                  return (
                    <Pressable
                      key={p.id}
                      onPress={() => onChooseProfile(p.id)}
                      style={[styles.chip, active && styles.chipActive]}
                    >
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>{p.name}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}

          {followedArtists.length > 0 && (
            <View style={styles.sectionCard}>
              <View style={styles.titleRow}>
                <Ionicons name="people-outline" size={17} color={theme.accent} />
                <Text style={styles.cardTitle}>هنرمندان دنبال‌شده</Text>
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
            </View>
          )}

          {badges.length > 0 && (
            <View style={styles.sectionCard}>
              <View style={styles.titleRow}>
                <Ionicons name="ribbon-outline" size={17} color={theme.warning} />
                <Text style={styles.cardTitle}>نشان‌های شنیداری</Text>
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
                      {b.unlocked ? 'باز شده' : `${b.progress}/${b.target}`}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          )}

          <View style={styles.sectionCard}>
            <RoomPanel
              rooms={rooms}
              showRooms={showRooms}
              roomCode={roomCode}
              partyQueue={partyQueue}
              onToggle={onToggleRooms}
              onChangeCode={onChangeRoomCode}
              onJoin={onJoinRoom}
              onVote={onVoteParty}
            />
          </View>
        </>
      ) : (
        <View style={styles.sectionCard}>
          <AuthScreen
            compact
            busy={authBusy}
            msg={authMsg}
            needsTotp={needsTotp}
            onCancelTotp={onCancelTotp}
            onSubmit={onAuthSubmit}
          />
        </View>
      )}

      <Pressable
        onPress={() => {
          const next = !dataSaver;
          setDataSaver(next);
          void setDataSaverEnabled(next);
        }}
        style={styles.serverBtn}
      >
        <Ionicons name={dataSaver ? 'cellular' : 'wifi'} size={16} color={dataSaver ? theme.accent : theme.muted} />
        <Text style={[styles.serverText, dataSaver && { color: theme.accent }]}>
          {lang === 'fa'
            ? (dataSaver ? 'ذخیره داده فعال (۱۲۸kbps)' : 'کیفیت بالا فعال (۳۲۰kbps) — لمس برای ذخیره داده')
            : (dataSaver ? 'Data Saver ON (128kbps)' : 'High Quality (320kbps) — Tap for Data Saver')}
        </Text>
      </Pressable>

      <Pressable onPress={onChangeServer} style={styles.serverBtn}>
        <Ionicons name="server-outline" size={16} color={theme.muted} />
        <Text style={styles.serverText}>تغییر آدرس سرور</Text>
      </Pressable>

      <SettingsModal
        visible={showSettings}
        onClose={() => setShowSettings(false)}
        me={me}
        onChangeServer={onChangeServer}
        onLogout={onLogout}
      />
    </ScrollView>
  );
}

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse', alignStart: 'left' | 'right') => StyleSheet.create({
  scroll: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24, gap: 14 },
  heading: { color: theme.fg, fontSize: 24, fontWeight: '800', textAlign: alignStart },
  profileCard: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 16,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  heroCard: {
    borderRadius: 20,
    padding: 16,
    gap: 14,
    borderWidth: 1,
    borderColor: theme.accentSoft,
  },
  profileTop: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 12,
  },
  kpiRow: {
    flexDirection: rowDir,
    gap: 8,
  },
  sectionHead: { alignItems: 'center', gap: 8 },
  sectionTitle: { color: theme.fg, fontSize: 15, fontWeight: '800' },
  sectionCount: { color: theme.muted, fontSize: 11.5, fontWeight: '700' },
  plName: { color: theme.fg, fontSize: 12.5, fontWeight: '700' },
  plMeta: { color: theme.muted, fontSize: 10.5 },
  playAll: { alignItems: 'center', gap: 5, backgroundColor: theme.accent, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999 },
  playAllText: { color: theme.bg, fontSize: 11, fontWeight: '800' },
  likedRow: { alignItems: 'center', gap: 8, paddingVertical: 5 },
  likedTitle: { flex: 1, minWidth: 0, color: theme.fg, fontSize: 12.5, fontWeight: '600' },
  likedArtist: { color: theme.muted, fontSize: 11, maxWidth: '38%' },
  actionGrid: { flexDirection: rowDir, gap: 10 },
  actionTile: {
    flex: 1,
    alignItems: 'center',
    gap: 7,
    paddingVertical: 12,
    borderRadius: 16,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  actionIcon: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  actionLabel: { color: theme.fg, fontSize: 11.5, fontWeight: '700', textAlign: 'center' },
  kpiBox: {
    flex: 1,
    backgroundColor: theme.surfaceElevated,
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
    gap: 2,
  },
  kpiVal: { color: theme.fg, fontSize: 17, fontWeight: '800' },
  kpiLabel: { color: theme.muted, fontSize: 11 },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: theme.accent,
    borderWidth: 2,
    borderColor: theme.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { color: theme.onAccent, fontSize: 20, fontWeight: '800' },
  name: { color: theme.fg, fontSize: 16, fontWeight: '800', textAlign: alignStart },
  email: { color: theme.muted, fontSize: 12, marginTop: 2, textAlign: alignStart },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.border,
  },
  logoutText: { color: theme.danger, fontSize: 12, fontWeight: '700' },
  sectionCard: {
    padding: 14,
    borderRadius: 16,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
    gap: 10,
  },
  titleRow: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 6,
  },
  cardTitle: { color: theme.fg, fontSize: 15, fontWeight: '700', textAlign: alignStart },
  chips: {
    flexDirection: rowDir,
    flexWrap: 'wrap',
    gap: 8,
  },
  chip: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.border,
  },
  chipActive: {
    backgroundColor: theme.accent,
    borderColor: theme.accent,
  },
  chipText: { color: theme.fg, fontSize: 12, fontWeight: '600' },
  chipTextActive: { color: theme.onAccent, fontWeight: '800' },
  badgeGrid: {
    flexDirection: rowDir,
    flexWrap: 'wrap',
    gap: 8,
  },
  badgeItem: {
    width: '48%',
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.border,
    opacity: 0.7,
    gap: 4,
  },
  badgeUnlocked: {
    borderColor: theme.accent,
    backgroundColor: theme.accentSoft,
    opacity: 1,
  },
  badgeTitle: { color: theme.fg, fontSize: 12, fontWeight: '700', textAlign: alignStart },
  badgeSub: { color: theme.muted, fontSize: 11, textAlign: alignStart },
  serverBtn: {
    flexDirection: 'row',
    gap: 6,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  serverText: { color: theme.muted, fontSize: 13, fontWeight: '600' },
});
