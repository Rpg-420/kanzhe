import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import type { Track } from '@jamiomusic/core';
import { absoluteUrl, apiUrl } from '../config';
import { authHeader } from '../api';
import { CoverArt } from '../CoverArt';
import { useAppLang } from '../i18n';
import { loadRecentHistory, subscribeRecentHistory } from '../recent-history';
import { useAppTheme, type Theme } from '../theme';

interface AlbumCard {
  albumTitle: string;
  artistName: string;
  coverUrl: string | null;
  trackCount: number;
}

interface SmartPlaylistCard {
  id: string;
  title: string;
  coverUrl?: string | null;
  _count?: { items?: number };
}

interface HomeArtistCard {
  id: string;
  name: string;
  avatarUrl?: string | null;
  verified?: boolean;
}

interface RadioStationCard {
  slug: string;
  nameFa: string;
  nameEn: string;
  subtitleFa: string;
  subtitleEn: string;
  color: string;
  currentTrack: Track | null;
  elapsedSeconds: number;
  queue: Track[];
}

type HomeFilter = 'all' | 'music' | 'albums' | 'playlists';

export interface HomeScreenProps {
  tracks: Track[];
  currentTrackId?: string;
  offline: boolean;
  pendingCount: number;
  onToggleOffline: () => void;
  onPlayTrack: (track: Track, list?: Track[]) => void;
  onPlayQueue: (list: Track[]) => void;
  onOpenAlbum?: (artist: string, title: string) => void;
  onOpenArtist?: (artistName: string, artistId?: string | null) => void;
  onOpenPlaylist?: (playlistId: string, playlistName: string) => void;
  onRefresh?: () => Promise<void>;
  /** Present when signed in: the personal rails are read from the listener's history. */
  token?: string | null;
}

export function HomeScreen({
  tracks,
  currentTrackId,
  offline,
  pendingCount,
  onToggleOffline,
  onPlayTrack,
  onPlayQueue,
  onOpenAlbum,
  onOpenArtist,
  onOpenPlaylist,
  onRefresh,
  token,
}: HomeScreenProps) {
  const { lang, rowDir, alignStart: dynAlign, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme, rowDir), [theme, rowDir]);
  const [trending, setTrending] = useState<Track[]>([]);
  const [continueRails, setContinueRails] = useState<Track[]>([]);
  const [forYou, setForYou] = useState<Track[]>([]);
  const [newAlbums, setNewAlbums] = useState<AlbumCard[]>([]);
  const [smartPlaylists, setSmartPlaylists] = useState<SmartPlaylistCard[]>([]);
  const [artists, setArtists] = useState<HomeArtistCard[]>([]);
  const [radioStations, setRadioStations] = useState<RadioStationCard[]>([]);
  const [filter, setFilter] = useState<HomeFilter>('all');

  useEffect(() => {
    if (!token) {
      setContinueRails([]);
      setForYou([]);
      return;
    }
    let active = true;
    void fetch(apiUrl('/api/v1/me/rails'), { headers: { ...authHeader(token) } })
      .then((res) => (res.ok ? res.json() : null))
      .then((d: { continue?: Track[]; forYou?: Track[] } | null) => {
        if (!active || !d) return;
        setContinueRails(Array.isArray(d.continue) ? d.continue : []);
        setForYou(Array.isArray(d.forYou) ? d.forYou : []);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [token]);
  const [aiBusy, setAiBusy] = useState(false);
  const [activeMood, setActiveMood] = useState<string | null>(null);
  const [aiStatus, setAiStatus] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState('');
  const [recentHistory, setRecentHistory] = useState<Track[]>([]);

  useEffect(() => {
    void loadRecentHistory().then(setRecentHistory);
    return subscribeRecentHistory(() => { void loadRecentHistory().then(setRecentHistory); });
  }, []);

  async function loadHomeShelves() {
    const bust = `ts=${Date.now()}`;
    await Promise.all([
      fetch(apiUrl(`/api/v1/discover/home?${bust}`), { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { trending?: Track[]; newAlbums?: AlbumCard[] } | null) => {
          if (!d) return;
          if (d.trending?.length) setTrending(d.trending);
          if (d.newAlbums?.length) setNewAlbums(d.newAlbums);
        })
        .catch(() => { }),
      fetch(apiUrl(`/api/v1/playlists/discover?${bust}`), { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { playlists?: SmartPlaylistCard[] } | null) => {
          if (Array.isArray(d?.playlists)) setSmartPlaylists(d.playlists);
        })
        .catch(() => { }),
      fetch(apiUrl(`/api/v1/artists?limit=12&${bust}`), { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { artists?: HomeArtistCard[] } | null) => {
          if (Array.isArray(d?.artists)) setArtists(d.artists);
        })
        .catch(() => { }),
      fetch(apiUrl(`/api/v1/radio/stations?${bust}`), { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { stations?: RadioStationCard[] } | null) => {
          if (Array.isArray(d?.stations)) setRadioStations(d.stations);
        })
        .catch(() => { }),
    ]);
  }

  async function handleRefresh() {
    setRefreshing(true);
    setRefreshNote('');
    try {
      await Promise.all([onRefresh?.(), loadHomeShelves()]);
      setRefreshNote(lang === 'fa' ? 'کاتالوگ بروزرسانی شد' : 'Catalog refreshed');
      setTimeout(() => setRefreshNote(''), 2500);
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void loadHomeShelves();
  }, []);

  async function playAiMood(label: string, prompt: string) {
    setAiBusy(true);
    setActiveMood(label);
    setAiStatus('');
    try {
      // The real route is /ai/prompt-playlist (it returns { title, tracks });
      // /ai/mix was never registered, so this always 404'd.
      const res = await fetch(apiUrl('/api/v1/ai/prompt-playlist'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, limit: 15 }),
      });
      if (res.ok) {
        const data = (await res.json()) as { tracks?: Track[] };
        if (data.tracks?.length) {
          onPlayQueue(data.tracks);
          setAiStatus(`${label} (${num(data.tracks.length)} ${m.tracksUnit})`);
          return;
        }
      }
      // Smart local fallback if AI endpoint returns empty
      const shuffled = [...tracks].sort(() => Math.random() - 0.5).slice(0, 15);
      if (shuffled.length > 0) {
        onPlayQueue(shuffled);
        setAiStatus(`${label} (${num(shuffled.length)} ${m.tracksUnit})`);
      } else {
        setAiStatus('—');
      }
    } catch {
      const shuffled = [...tracks].sort(() => Math.random() - 0.5).slice(0, 15);
      if (shuffled.length > 0) {
        onPlayQueue(shuffled);
        setAiStatus(`${label} (${num(shuffled.length)} ${m.tracksUnit})`);
      }
    } finally {
      setAiBusy(false);
    }
  }

  const hour = new Date().getHours();
  const greeting = hour < 12 ? m.morning : hour < 18 ? m.afternoon : m.evening;
  const timeMood = hour < 11
    ? { key: 'morning', prompt: 'شاد و پرانرژی صبحگاهی', label: lang === 'fa' ? 'میکس انرژی صبح' : 'Morning Energy Mix', icon: 'sunny-outline' as const }
    : hour < 16
      ? { key: 'noon', prompt: 'پاپ و تمرکز روزانه', label: lang === 'fa' ? 'میکس تمرکز ظهر' : 'Midday Focus Mix', icon: 'headset-outline' as const }
      : hour < 21
        ? { key: 'evening', prompt: 'جاده و رانندگی عصرگاهی', label: lang === 'fa' ? 'میکس جاده عصر' : 'Evening Drive Mix', icon: 'car-outline' as const }
        : { key: 'night', prompt: 'آرامش و دلتنگی شبانه فارسی', label: lang === 'fa' ? 'میکس آرامش شبانه' : 'Late Night Chill Mix', icon: 'moon-outline' as const };
  // Six rows of the same album used to fill this grid — six identical covers and
  // six near-identical titles. One card per album (or per artist when the row has
  // no album) reads like a shelf instead of a duplicate list.
  const quickPicks = useMemo(() => {
    const seen = new Set<string>();
    const picks: Track[] = [];
    for (const track of tracks) {
      const key = (track.albumTitle || track.title || track.id).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      picks.push(track);
      if (picks.length === 6) break;
    }
    return picks;
  }, [tracks]);
  const shelfTracks = trending.length > 0 ? trending : tracks.slice(0, 10);

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} tintColor={theme.accent} />
      }
    >
      {/* Top App Bar */}
      <View style={[styles.topBar, { flexDirection: rowDir }]}>
        <View>
          <Text style={[styles.greeting, { textAlign: dynAlign }]}>{greeting}</Text>
          <Text style={[styles.brandSub, { textAlign: dynAlign }]}>{m.brand}</Text>
        </View>
        <View style={{ flexDirection: rowDir, gap: 8, alignItems: 'center' }}>
          <Pressable
            onPress={() => void playAiMood(timeMood.label, timeMood.prompt)}
            style={{ flexDirection: rowDir, alignItems: 'center', gap: 5, backgroundColor: theme.accentSoft, borderWidth: 1, borderColor: theme.accent, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999 }}
          >
            <Ionicons name={timeMood.icon} size={14} color={theme.accent} />
            <Text style={{ color: theme.accent, fontSize: 11.5, fontWeight: '700' }}>{timeMood.label}</Text>
          </Pressable>
          <Pressable
            onPress={onToggleOffline}
          style={[styles.offlinePill, offline && styles.offlinePillOn]}
        >
          <Ionicons
            name={offline ? 'cloud-offline-outline' : 'cloud-done-outline'}
            size={14}
            color={offline ? theme.accent : theme.muted}
          />
          <Text style={[styles.offlineText, offline && styles.offlineTextOn]}>
            {offline ? m.offline : m.online}
            {pendingCount > 0 ? ` (${num(pendingCount)})` : ''}
          </Text>
        </Pressable>
        </View>
      </View>

      {refreshNote ? (
        <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700', textAlign: dynAlign }}>
          ✓ {refreshNote} ({num(tracks.length)} {m.tracksUnit})
        </Text>
      ) : null}

      {/* Spotify-style Filter Chips */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.filterRow, { flexDirection: rowDir }]}>
        {([
          { key: 'all', label: m.filterAll },
          { key: 'music', label: m.filterMusic },
          { key: 'albums', label: m.filterAlbums },
          { key: 'playlists', label: m.filterPlaylists },
        ] as const).map((pill) => {
          const active = filter === pill.key;
          return (
            <Pressable
              key={pill.key}
              onPress={() => setFilter(pill.key)}
              style={[styles.filterChip, active && styles.filterChipActive]}
            >
              <Text style={[styles.filterText, active && styles.filterTextActive]}>{pill.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* Continue Listening Card */}
      {recentHistory[0] && (
        <Pressable
          onPress={() => onPlayTrack(recentHistory[0]!, recentHistory)}
          style={[styles.quickCard, { flexDirection: rowDir, width: '100%', paddingHorizontal: 10, paddingVertical: 8, gap: 10 }]}
        >
          <CoverArt uri={absoluteUrl(recentHistory[0].coverUrl)} size={48} radius={10} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '700', textAlign: dynAlign }}>
              {lang === 'fa' ? 'ادامه شنیدن' : 'Continue Listening'}
            </Text>
            <Text numberOfLines={1} style={[styles.quickTitle, { textAlign: dynAlign, paddingHorizontal: 0 }]}>
              {text(recentHistory[0].title)}
            </Text>
            <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 11, textAlign: dynAlign }}>
              {text(recentHistory[0].artistName)}
            </Text>
          </View>
          <Ionicons name="play-circle" size={32} color={theme.accent} />
        </Pressable>
      )}

      {/* Spotify-style 2-Column Quick-Pick Grid */}
      {quickPicks.length > 0 && (
        <View style={[styles.quickGrid, { flexDirection: rowDir }]}>
          {quickPicks.map((t) => {
            const cover = absoluteUrl(t.coverUrl);
            const active = t.id === currentTrackId;
            return (
              <Pressable
                key={t.id}
                onPress={() => onPlayTrack(t, tracks)}
                style={[styles.quickCard, { flexDirection: rowDir }, active && styles.quickCardActive]}
              >
                <CoverArt uri={cover} size={54} radius={0} />
                <Text numberOfLines={2} style={[styles.quickTitle, { textAlign: dynAlign }, active && { color: theme.accent }]}>
                  {text(t.title)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      {/* AI Mix Studio Highlight */}
      <LinearGradient
        colors={[theme.accentSoft, theme.card]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={styles.aiCard}
      >
        <View style={[styles.aiHeader, { flexDirection: rowDir }]}>
          <View style={[styles.aiTitleRow, { flexDirection: rowDir }]}>
            <Ionicons name="sparkles" size={18} color={theme.accent} />
            <Text style={styles.aiTitle}>{m.aiMixTitle}</Text>
          </View>
          {aiBusy && <ActivityIndicator size="small" color={theme.accent} />}
        </View>
        <Text style={[styles.aiSub, { textAlign: dynAlign }]}>{m.aiMixSub}</Text>
        <View style={[styles.moodRow, { flexDirection: rowDir }]}>
          {([
            { label: m.moodGym, icon: 'barbell-outline' as const, prompt: 'workout energy' },
            { label: m.moodChill, icon: 'cafe-outline' as const, prompt: 'chill calm' },
            { label: m.moodDrive, icon: 'car-sport-outline' as const, prompt: 'drive road' },
            { label: m.moodParty, icon: 'sparkles-outline' as const, prompt: 'party dance' },
          ]).map((mood) => {
            const selected = activeMood === mood.label;
            return (
              <Pressable
                key={mood.label}
                onPress={() => void playAiMood(mood.label, mood.prompt)}
                style={({ pressed }) => [
                  styles.moodChip,
                  selected && { borderColor: theme.accent, backgroundColor: theme.accent },
                  pressed && { opacity: 0.78, transform: [{ scale: 0.96 }] },
                ]}
              >
                <Ionicons name={mood.icon} size={14} color={selected ? theme.onAccent : theme.accent} />
                <Text style={[styles.moodText, selected && { color: theme.onAccent }]}>{mood.label}</Text>
              </Pressable>
            );
          })}
        </View>
        {aiStatus ? (
          <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700', textAlign: dynAlign, marginTop: 4 }}>
            {aiStatus}
          </Text>
        ) : null}
      </LinearGradient>

      {/* Horizontal Cover-Art Carousel: 24/7 Live Radio */}
      {filter === 'all' && radioStations.length > 0 && (
        <View style={styles.section}>
          <View style={[styles.sectionHeader, { flexDirection: rowDir }]}>
            <Ionicons name="radio-outline" size={18} color={theme.danger} />
            <Text style={styles.sectionTitle}>
              {lang === 'fa' ? 'رادیو ۲۴ ساعته زنده' : '24/7 Live Radio'}
            </Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.carousel, { flexDirection: rowDir }]}>
            {radioStations.map((st) => (
              <Pressable
                key={st.slug}
                onPress={() => {
                  if (st.currentTrack && st.queue.length > 0) {
                    onPlayTrack(st.currentTrack, st.queue);
                  } else if (st.queue.length > 0) {
                    onPlayQueue(st.queue);
                  }
                }}
                style={{
                  width: 170,
                  backgroundColor: theme.card,
                  borderWidth: 1,
                  borderColor: st.color,
                  borderRadius: 14,
                  padding: 12,
                  gap: 6,
                }}
              >
                <View style={{ flexDirection: rowDir, alignItems: 'center', justifyContent: 'space-between' }}>
                  <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 5 }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: theme.danger }} />
                    <Text style={{ color: theme.danger, fontSize: 10, fontWeight: '800' }}>LIVE</Text>
                  </View>
                  <Ionicons name="radio" size={16} color={st.color} />
                </View>
                <Text numberOfLines={1} style={[styles.artTitle, { textAlign: dynAlign }]}>
                  {lang === 'fa' ? st.nameFa : st.nameEn}
                </Text>
                <Text numberOfLines={1} style={[styles.artSub, { textAlign: dynAlign }]}>
                  {st.currentTrack ? text(st.currentTrack.title) : (lang === 'fa' ? st.subtitleFa : st.subtitleEn)}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Personal rails — the listener's own history, before anything editorial */}
      {continueRails.length > 0 && (
        <View style={styles.section}>
          <View style={[styles.sectionHeader, { flexDirection: rowDir }]}>
            <Ionicons name="play-circle-outline" size={18} color={theme.accent} />
            <Text style={styles.sectionTitle}>{lang === 'fa' ? 'ادامه بده' : 'Pick up where you left'}</Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.carousel, { flexDirection: rowDir }]}>
            {continueRails.map((t) => (
              <Pressable key={`cont-${t.id}`} onPress={() => onPlayTrack(t, continueRails)} style={styles.artCard}>
                <CoverArt uri={absoluteUrl(t.coverUrl)} size={142} radius={12} />
                <Text numberOfLines={1} style={[styles.artTitle, { textAlign: dynAlign }]}>{text(t.title)}</Text>
                <Text numberOfLines={1} style={[styles.artSub, { textAlign: dynAlign }]}>{text(t.artistName)}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {forYou.length > 0 && (
        <View style={styles.section}>
          <View style={[styles.sectionHeader, { flexDirection: rowDir }]}>
            <Ionicons name="sparkles" size={18} color={theme.accent} />
            <Text style={styles.sectionTitle}>{lang === 'fa' ? 'برای تو' : 'For you'}</Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.carousel, { flexDirection: rowDir }]}>
            {forYou.map((t) => (
              <Pressable key={`foryou-${t.id}`} onPress={() => onPlayTrack(t, forYou)} style={styles.artCard}>
                <CoverArt uri={absoluteUrl(t.coverUrl)} size={142} radius={12} />
                <Text numberOfLines={1} style={[styles.artTitle, { textAlign: dynAlign }]}>{text(t.title)}</Text>
                <Text numberOfLines={1} style={[styles.artSub, { textAlign: dynAlign }]}>{text(t.artistName)}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Horizontal Cover-Art Carousel: Freshly Added */}
      {(filter === 'all' || filter === 'music') && tracks.length > 0 && (
        <View style={styles.section}>
          <View style={[styles.sectionHeader, { flexDirection: rowDir }]}>
            <Ionicons name="sparkles-outline" size={18} color={theme.accent} />
            <Text style={styles.sectionTitle}>
              {lang === 'fa' ? 'تازه‌ترین‌های اضافه‌شده' : 'Recently Added'}
            </Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.carousel, { flexDirection: rowDir }]}>
            {tracks.slice(0, 14).map((t) => {
              const cover = absoluteUrl(t.coverUrl);
              return (
                <Pressable key={`fresh-${t.id}`} onPress={() => onPlayTrack(t, tracks)} style={styles.artCard}>
                  <CoverArt uri={cover} size={142} radius={12} />
                  <Text numberOfLines={1} style={[styles.artTitle, { textAlign: dynAlign }]}>{text(t.title)}</Text>
                  <Pressable onPress={() => onOpenArtist?.(t.artistName, t.artistId)}>
                    <Text numberOfLines={1} style={[styles.artSub, { textAlign: dynAlign }]}>{text(t.artistName)}</Text>
                  </Pressable>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* Horizontal Cover-Art Carousel: Trending */}
      {shelfTracks.length > 0 && (
        <View style={styles.section}>
          <View style={[styles.sectionHeader, { flexDirection: rowDir }]}>
            <Ionicons name="flame-outline" size={18} color={theme.warning} />
            <Text style={styles.sectionTitle}>{m.trendingWeek}</Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.carousel, { flexDirection: rowDir }]}>
            {shelfTracks.map((t) => {
              const cover = absoluteUrl(t.coverUrl);
              return (
                <Pressable key={t.id} onPress={() => onPlayTrack(t, shelfTracks)} style={styles.artCard}>
                  <CoverArt uri={cover} size={142} radius={12} />
                  <Text numberOfLines={1} style={[styles.artTitle, { textAlign: dynAlign }]}>{text(t.title)}</Text>
                  <Pressable onPress={() => onOpenArtist?.(t.artistName, t.artistId)}>
                    <Text numberOfLines={1} style={[styles.artSub, { textAlign: dynAlign }]}>{text(t.artistName)}</Text>
                  </Pressable>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* Horizontal Cover-Art Carousel: Smart Playlists */}
      {(filter === 'all' || filter === 'playlists') && smartPlaylists.length > 0 && (
        <View style={styles.section}>
          <View style={[styles.sectionHeader, { flexDirection: rowDir }]}>
            <Ionicons name="sparkles-outline" size={18} color={theme.accent} />
            <Text style={styles.sectionTitle}>{m.smartPlaylists}</Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.carousel, { flexDirection: rowDir }]}>
            {smartPlaylists.map((pl) => (
              <Pressable
                key={pl.id}
                onPress={() => onOpenPlaylist?.(pl.id, pl.title)}
                style={styles.artCard}
              >
                <CoverArt uri={pl.coverUrl ? absoluteUrl(pl.coverUrl) : undefined} size={142} radius={12} />
                <Text numberOfLines={1} style={[styles.artTitle, { textAlign: dynAlign }]}>{text(pl.title)}</Text>
                <Text numberOfLines={1} style={[styles.artSub, { textAlign: dynAlign }]}>
                  {pl._count?.items ? `${num(pl._count.items)} ${m.tracksUnit}` : m.smartMixFallback}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      {/* Horizontal Cover-Art Carousel: New Albums */}
      {(filter === 'all' || filter === 'albums') && newAlbums.length > 0 && (
        <View style={styles.section}>
          <View style={[styles.sectionHeader, { flexDirection: rowDir }]}>
            <Ionicons name="disc-outline" size={18} color={theme.accent} />
            <Text style={styles.sectionTitle}>{m.newAlbums}</Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.carousel, { flexDirection: rowDir }]}>
            {newAlbums.map((alb) => {
              const cover = alb.coverUrl ? absoluteUrl(alb.coverUrl) : undefined;
              return (
                <Pressable
                  key={`${alb.artistName}-${alb.albumTitle}`}
                  onPress={() => {
                    if (onOpenAlbum) {
                      onOpenAlbum(alb.artistName, alb.albumTitle);
                      return;
                    }
                    const match = tracks.filter((x) => x.albumTitle === alb.albumTitle && x.artistName === alb.artistName);
                    if (match.length > 0) onPlayQueue(match);
                  }}
                  style={styles.artCard}
                >
                  <CoverArt uri={cover} size={142} radius={12} />
                  <Text numberOfLines={1} style={[styles.artTitle, { textAlign: dynAlign }]}>{text(alb.albumTitle)}</Text>
                  <Text numberOfLines={1} style={[styles.artSub, { textAlign: dynAlign }]}>
                    {text(alb.artistName)} · {num(alb.trackCount)} {m.tracksUnit}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}

      {/* Circular Artists Carousel */}
      {(filter === 'all' || filter === 'music') && artists.length > 0 && (
        <View style={styles.section}>
          <View style={[styles.sectionHeader, { flexDirection: rowDir }]}>
            <Ionicons name="people-outline" size={18} color={theme.accent} />
            <Text style={styles.sectionTitle}>{m.popularArtists}</Text>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.carousel, { flexDirection: rowDir }]}>
            {artists.map((a) => (
              <Pressable
                key={a.id}
                onPress={() => onOpenArtist?.(a.name, a.id)}
                style={styles.artistCard}
              >
                <CoverArt uri={a.avatarUrl ? absoluteUrl(a.avatarUrl) : undefined} size={92} radius={46} />
                <View style={styles.artistNameRow}>
                  <Text numberOfLines={1} style={styles.artistName}>{text(a.name)}</Text>
                  {a.verified && <Ionicons name="checkmark-circle" size={13} color={theme.accent} />}
                </View>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}
    </ScrollView>
  );
}

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse') => StyleSheet.create({
  scroll: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24, gap: 18 },
  topBar: {
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  greeting: { color: theme.fg, fontSize: 24, fontWeight: '800' },
  brandSub: { color: theme.accent, fontSize: 12, fontWeight: '700', marginTop: 2 },
  filterRow: { gap: 8 },
  filterChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  filterChipActive: { backgroundColor: theme.accent, borderColor: theme.accent },
  filterText: { color: theme.muted, fontSize: 12, fontWeight: '700' },
  filterTextActive: { color: theme.onAccent },
  artistCard: { width: 98, alignItems: 'center', gap: 7 },
  artistNameRow: { flexDirection: rowDir, alignItems: 'center', gap: 4, maxWidth: 96 },
  artistName: { color: theme.fg, fontSize: 12, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  offlinePill: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  offlinePillOn: {
    borderColor: theme.accent,
    backgroundColor: theme.accentSoft,
  },
  offlineText: { color: theme.muted, fontSize: 12, fontWeight: '700' },
  offlineTextOn: { color: theme.accent },
  quickGrid: {
    flexWrap: 'wrap',
    gap: 8,
  },
  quickCard: {
    width: '48.5%',
    alignItems: 'center',
    backgroundColor: theme.card,
    borderRadius: 10,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: theme.border,
    gap: 8,
  },
  quickCardActive: {
    borderColor: theme.accent,
    backgroundColor: theme.accentSoft,
  },
  quickTitle: { flex: 1, color: theme.fg, fontSize: 12, fontWeight: '700', paddingHorizontal: 6 },
  aiCard: {
    borderRadius: 16,
    padding: 15,
    borderWidth: 1,
    borderColor: theme.border,
    gap: 8,
  },
  aiHeader: {
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  aiTitleRow: {
    alignItems: 'center',
    gap: 7,
  },
  aiTitle: { color: theme.fg, fontSize: 16, fontWeight: '800' },
  aiSub: { color: theme.muted, fontSize: 12 },
  moodRow: {
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 4,
  },
  moodChip: {
    alignItems: 'center',
    gap: 6,
    backgroundColor: theme.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 999,
    paddingHorizontal: 13,
    paddingVertical: 7,
  },
  moodText: { color: theme.fg, fontSize: 12, fontWeight: '600' },
  section: { gap: 10 },
  sectionHeader: {
    alignItems: 'center',
    gap: 6,
  },
  sectionTitle: { color: theme.fg, fontSize: 17, fontWeight: '800' },
  carousel: { gap: 12, paddingVertical: 2 },
  artCard: { width: 142, gap: 6 },
  artTitle: { color: theme.fg, fontSize: 13, fontWeight: '700' },
  artSub: { color: theme.muted, fontSize: 11 },
});
