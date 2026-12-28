import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '../ui/Icon';
import type { Track } from '@kanzhe/core';
import { absoluteUrl, apiUrl } from '../config';
import { authHeader } from '../api';
import { CoverArt } from '../CoverArt';
import { EqualizerBars } from '../EqualizerBars';
import { useAppLang } from '../i18n';
import { loadRecentHistory, subscribeRecentHistory } from '../recent-history';
import { fetchCached, peekCache } from '../swr-cache';
import { useAppTheme } from '../theme';
import { EmptyState, PressableScale, Skeleton } from '../ui';
import { FONT, GUTTER, SPACE, safeTopInset } from '../ui/tokens';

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
  /** The list endpoint returns only the next few tracks; the full playable
   *  queue comes from /api/v1/radio/stations/:slug when the card is pressed. */
  upNext?: Track[];
}

type HomeFilter = 'all' | 'music' | 'albums' | 'playlists';

interface DiscoverHomePayload {
  trending?: Track[];
  latest?: Track[];
  newAlbums?: AlbumCard[];
  topGenres?: Array<{ genre: string; count: number }>;
}

const HOME_CACHE_KEY = '/api/v1/discover/home';
const PLAYLISTS_CACHE_KEY = '/api/v1/playlists/discover';
const ARTISTS_CACHE_KEY = '/api/v1/artists?limit=12&sort=popular';
const RADIO_CACHE_KEY = '/api/v1/radio/stations';

/** Horizontal cover rail card - the prototype's `.rail-card` (118px). */
const RAIL_W = 118;
const ARTIST_W = 74;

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
  /** Resolves false when the server refresh failed. */
  onRefresh?: () => Promise<boolean | void>;
  /** Present when signed in: the personal rails are read from the listener's history. */
  token?: string | null;
  /** Liked songs, used by the «پسندیده‌ها» quick tile. */
  likedTracks?: Track[];
  /** Jump to the explore/search tab from the search bar. */
  onOpenSearch?: () => void;
  /** Jump to one of the main tabs from quick tiles, avatar and "see all". */
  onOpenTab?: (tab: 'explore' | 'library' | 'podcasts' | 'social') => void;
  /** Display name for the greeting. */
  userName?: string | null;
  /** User-panel button on the greeting row: opens the auth popup or the dashboard. */
  onOpenAccount?: () => void;
}

function RailCard({
  uri,
  title,
  subtitle,
  active = false,
  onPress,
}: {
  uri?: string | null;
  title: string;
  subtitle?: string;
  active?: boolean;
  onPress: () => void;
}) {
  const { theme } = useAppTheme();
  const { alignStart } = useAppLang();
  return (
    <PressableScale onPress={onPress} style={styles.railCard} accessibilityLabel={title} accessibilityRole="button">
      <View style={[styles.railCover, active && { borderColor: theme.accent, borderWidth: 2 }]}>
        <CoverArt uri={uri} size={RAIL_W} radius={13} />
      </View>
      <Text numberOfLines={1} style={[styles.railTitle, { color: active ? theme.accent : theme.fg, textAlign: alignStart }]}>
        {title}
      </Text>
      {subtitle ? (
        <Text numberOfLines={1} style={[styles.railSub, { color: theme.muted, textAlign: alignStart }]}>
          {subtitle}
        </Text>
      ) : null}
    </PressableScale>
  );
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
  likedTracks,
  onOpenSearch,
  onOpenTab,
  userName,
  onOpenAccount,
}: HomeScreenProps) {
  const { lang, alignStart: dynAlign, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  const stylesT = useMemo(() => createStyles(), []);
  const [quickGridW, setQuickGridW] = useState(0);
  const quickTileW = quickGridW > 0 ? Math.floor((quickGridW - 8) / 2) : undefined;
  // Seed from the last answer so returning to the tab paints the shelves at once.
  const [trending, setTrending] = useState<Track[]>(() => peekCache<DiscoverHomePayload>(HOME_CACHE_KEY)?.trending ?? []);
  const [latestTracks, setLatestTracks] = useState<Track[]>(() => peekCache<DiscoverHomePayload>(HOME_CACHE_KEY)?.latest ?? []);
  const [continueRails, setContinueRails] = useState<Track[]>([]);
  const [forYou, setForYou] = useState<Track[]>([]);
  const [newAlbums, setNewAlbums] = useState<AlbumCard[]>(() => peekCache<DiscoverHomePayload>(HOME_CACHE_KEY)?.newAlbums ?? []);
  const [smartPlaylists, setSmartPlaylists] = useState<SmartPlaylistCard[]>(
    () => peekCache<{ playlists?: SmartPlaylistCard[] }>(PLAYLISTS_CACHE_KEY)?.playlists ?? [],
  );
  const [artists, setArtists] = useState<HomeArtistCard[]>(
    () => peekCache<{ artists?: HomeArtistCard[] }>(ARTISTS_CACHE_KEY)?.artists ?? [],
  );
  const [radioStations, setRadioStations] = useState<RadioStationCard[]>(
    () => peekCache<{ stations?: RadioStationCard[] }>(RADIO_CACHE_KEY)?.stations ?? [],
  );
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
  const [refreshFailed, setRefreshFailed] = useState(false);
  const tracksRef = useRef<Track[]>(tracks);
  tracksRef.current = tracks;
  const [recentHistory, setRecentHistory] = useState<Track[]>([]);

  useEffect(() => {
    void loadRecentHistory().then(setRecentHistory);
    return subscribeRecentHistory(() => { void loadRecentHistory().then(setRecentHistory); });
  }, []);

  async function loadHomeShelves(force = false) {
    await Promise.all([
      fetchCached<DiscoverHomePayload>(HOME_CACHE_KEY, apiUrl('/api/v1/discover/home'), { force })
        .then((d) => {
          if (!d) return;
          if (d.trending?.length) setTrending(d.trending);
          if (Array.isArray(d.latest)) setLatestTracks(d.latest);
          if (d.newAlbums?.length) setNewAlbums(d.newAlbums);
        }),
      fetchCached<{ playlists?: SmartPlaylistCard[] }>(PLAYLISTS_CACHE_KEY, apiUrl('/api/v1/playlists/discover'), { force })
        .then((d) => {
          if (Array.isArray(d?.playlists)) setSmartPlaylists(d.playlists);
        }),
      fetchCached<{ artists?: HomeArtistCard[] }>(ARTISTS_CACHE_KEY, apiUrl('/api/v1/artists?limit=12&sort=popular'), { force })
        .then((d) => {
          if (Array.isArray(d?.artists)) setArtists(d.artists);
        }),
      fetchCached<{ stations?: RadioStationCard[] }>(RADIO_CACHE_KEY, apiUrl('/api/v1/radio/stations'), { force })
        .then((d) => {
          if (Array.isArray(d?.stations)) setRadioStations(d.stations);
        }),
    ]);
  }

  async function handleRefresh() {
    setRefreshing(true);
    setRefreshNote('');
    setRefreshFailed(false);
    const before = new Set(tracksRef.current.map((t) => t.id));
    const startedAt = new Date();
    try {
      const [refreshed] = await Promise.all([onRefresh?.(), loadHomeShelves(true)]);
      if (refreshed === false) {
        setRefreshFailed(true);
        setRefreshNote(m.refreshCatalogFailed);
        setTimeout(() => { setRefreshNote(''); setRefreshFailed(false); }, 3000);
        return;
      }
      await new Promise((r) => setTimeout(r, 400));
      const added = tracksRef.current.filter((t) => !before.has(t.id)).length;
      const time = startedAt.toLocaleTimeString(lang === 'fa' ? 'fa-IR' : undefined, {
        hour: '2-digit',
        minute: '2-digit',
      });
      const base = m.catalogRefreshed;
      const delta = added > 0 ? ` · +${num(added)} ${m.tracksUnit}` : '';
      setRefreshNote(`${base}${delta} · ${time}`);
      setTimeout(() => setRefreshNote(''), 3000);
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void loadHomeShelves();
  }, []);

  async function playAiMood(
    label: string,
    prompt: string,
    genres?: readonly string[],
    moodKey?: string,
  ) {
    setAiBusy(true);
    setActiveMood(label);
    setAiStatus('');
    try {
      const res = await fetch(apiUrl('/api/v1/ai/prompt-playlist'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, limit: 15, mood: moodKey, genres }),
      });
      if (res.ok) {
        const data = (await res.json()) as { tracks?: Track[] };
        if (data.tracks?.length) {
          onPlayQueue(data.tracks);
          setAiStatus(`${label} (${num(data.tracks.length)} ${m.tracksUnit})`);
          return;
        }
      }
      const wants = (genres ?? []).map((g) => g.toLowerCase());
      const matched = wants.length
        ? tracks.filter((t) => {
            const g = (t.genre ?? '').toLowerCase();
            return g && wants.some((w) => g.includes(w));
          })
        : [];
      const poolForMood = matched.length >= 5 ? matched : tracks;
      const shuffled = [...poolForMood].sort(() => Math.random() - 0.5).slice(0, 15);
      if (shuffled.length > 0) {
        onPlayQueue(shuffled);
        setAiStatus(`${label} · ${m.localMix} (${num(shuffled.length)})`);
      } else {
        setAiStatus('—');
      }
    } catch {
      const shuffled = [...tracks].sort(() => Math.random() - 0.5).slice(0, 15);
      if (shuffled.length > 0) {
        onPlayQueue(shuffled);
        setAiStatus(`${label} · ${m.localMix} (${num(shuffled.length)})`);
      }
    } finally {
      setAiBusy(false);
    }
  }

  const hour = new Date().getHours();
  const greeting = hour < 12 ? m.morning : hour < 18 ? m.afternoon : m.evening;
  const shelfTracks = trending.length > 0 ? trending : tracks.slice(0, 10);
  const forYouTracks = forYou.length > 0 ? forYou : shelfTracks;
  const heroStation = radioStations[0];
  const [heroLoading, setHeroLoading] = useState(false);

  // The station list is deliberately lightweight (current track + 3 upcoming,
  // no `queue`), so pressing the hero card resolves the rotated playable queue
  // from the station endpoint first. Reading .queue straight off the list item
  // threw "Cannot read property 'length' of undefined" on every radio tap.
  const playHeroStation = async () => {
    if (!heroStation || heroLoading) return;
    const upNext = Array.isArray(heroStation.upNext) ? heroStation.upNext : [];
    const fallback: Track[] = [
      ...(heroStation.currentTrack ? [heroStation.currentTrack] : []),
      ...upNext,
    ].filter((t): t is Track => Boolean(t && t.streamUrl));
    setHeroLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/v1/radio/stations/${encodeURIComponent(heroStation.slug)}`));
      const data: { station?: { queue?: Track[] }; queue?: Track[] } | null = res.ok ? await res.json() : null;
      const raw = data?.station?.queue ?? data?.queue;
      const queue = Array.isArray(raw) ? raw.filter((t) => t && t.streamUrl) : [];
      const list = queue.length > 0 ? queue : fallback;
      if (list.length > 0) onPlayTrack(list[0], list);
    } catch {
      if (fallback.length > 0) onPlayTrack(fallback[0], fallback);
    } finally {
      setHeroLoading(false);
    }
  };
  const likedList = likedTracks ?? [];

  const showMusic = filter === 'all' || filter === 'music';
  const showPlaylists = filter === 'all' || filter === 'playlists';
  const showAlbums = filter === 'all' || filter === 'albums';

  const quickTiles: Array<{
    key: string;
    icon: React.ComponentProps<typeof Ionicons>['name'];
    label: string;
    sub: string;
    onPress: () => void;
  }> = [
    {
      key: 'liked',
      icon: 'heart',
      label: m.quickLiked,
      sub: `${num(likedList.length)} ${m.songsUnit}`,
      onPress: () => {
        if (likedList.length > 0) onPlayQueue(likedList);
        else onOpenTab?.('library');
      },
    },
    {
      key: 'recent',
      icon: 'time-outline',
      label: m.quickRecent,
      sub: `${num(recentHistory.length)} ${m.itemsUnit}`,
      onPress: () => onOpenTab?.('library'),
    },
    {
      key: 'offline',
      icon: 'cloud-download-outline',
      label: m.quickOffline,
      sub: offline ? m.offline : `${num(pendingCount)} ${m.itemsUnit}`,
      onPress: onToggleOffline,
    },
    {
      key: 'playlists',
      icon: 'list-outline',
      label: m.quickPlaylists,
      sub: `${num(smartPlaylists.length)} ${lang === 'fa' ? 'فهرست' : 'lists'}`,
      onPress: () => onOpenTab?.('library'),
    },
  ];

  const moods = [
    { key: 'workout', label: m.moodGym, icon: 'barbell-outline' as const, prompt: 'workout gym energy', genres: ['rap', 'hip hop', 'pop', 'electronic'] },
    { key: 'calm', label: m.moodChill, icon: 'leaf-outline' as const, prompt: 'chill relax calm', genres: ['ambient', 'chill', 'jazz', 'lo-fi', 'acoustic'] },
    { key: 'drive', label: m.moodDrive, icon: 'car-sport-outline' as const, prompt: 'drive road trip', genres: ['rock', 'pop', 'electronic'] },
    { key: 'party', label: m.moodParty, icon: 'sparkles-outline' as const, prompt: 'party dance hits', genres: ['dance', 'electronic', 'pop', 'hip hop'] },
    { key: 'cafe', label: m.moodCafe, icon: 'cafe-outline' as const, prompt: 'cafe acoustic morning', genres: ['acoustic', 'jazz', 'lo-fi', 'folk'] },
    { key: 'rain', label: m.moodRain, icon: 'rainy-outline' as const, prompt: 'rainy night melancholy', genres: ['ambient', 'sad', 'persian traditional', 'folk'] },
    { key: 'sleep', label: m.moodSleep, icon: 'moon-outline' as const, prompt: 'sleep calm night', genres: ['ambient', 'classical', 'piano'] },
    { key: 'focus', label: m.moodFocus, icon: 'headset-outline' as const, prompt: 'focus study instrumental', genres: ['instrumental', 'classical', 'electronic', 'piano'] },
  ] as const;

  return (
    <View style={stylesT.scroll}>
      <ScrollView
        style={stylesT.scroll}
        contentContainerStyle={stylesT.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void handleRefresh()} tintColor={theme.accent} />
        }
      >
        {/* Hello row */}
        <View style={stylesT.helloRow}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[stylesT.helloTitle, { color: theme.fg, textAlign: dynAlign }]}>
              {userName ? `${m.hello} ${userName}` : greeting}
            </Text>
            <Text style={[stylesT.helloSub, { color: theme.muted, textAlign: dynAlign }]}>{m.todayPrompt}</Text>
          </View>
          <View style={stylesT.row}>
            <PressableScale
              onPress={() => onOpenTab?.('explore')}
              style={[stylesT.iconBtn, { backgroundColor: theme.card, borderColor: theme.border }]}
              accessibilityRole="button"
              accessibilityLabel={m.tabExplore}
            >
              <Ionicons name="search-outline" size={18} color={theme.fg} />
            </PressableScale>
            <PressableScale
              onPress={() => {
                if (onOpenAccount) onOpenAccount();
                else onOpenTab?.('social');
              }}
              style={[stylesT.avatar, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
              accessibilityRole="button"
              accessibilityLabel={m.accountA11y}
            >
              <Ionicons name="person-outline" size={20} color={theme.accentText} />
            </PressableScale>
          </View>
        </View>

        {refreshNote ? (
          <View style={stylesT.row}>
            {refreshFailed ? null : <Ionicons name="checkmark-circle" size={14} color={theme.accent} />}
            <Text style={[stylesT.refreshNote, { color: refreshFailed ? theme.danger : theme.accent }]}>
              {refreshNote}
            </Text>
          </View>
        ) : null}

        {/* Search bar */}
        <PressableScale
          onPress={onOpenSearch}
          style={[stylesT.searchBar, { backgroundColor: theme.card, borderColor: theme.border }]}
          accessibilityRole="button"
          accessibilityLabel={m.homeSearchPh}
        >
          <Ionicons name="search-outline" size={17} color={theme.muted} />
          <Text numberOfLines={1} style={[stylesT.searchPh, { color: theme.muted, textAlign: dynAlign }]}>
            {m.homeSearchPh}
          </Text>
        </PressableScale>

        {/* Filter chips */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={stylesT.chipsRow}>
          {([
            { key: 'all', label: m.filterAll },
            { key: 'music', label: m.filterMusic },
            { key: 'albums', label: m.filterAlbums },
            { key: 'playlists', label: m.filterPlaylists },
          ] as const).map((pill) => {
            const on = filter === pill.key;
            return (
              <PressableScale
                key={pill.key}
                onPress={() => setFilter(pill.key)}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                style={[
                  stylesT.chip,
                  { backgroundColor: on ? theme.accentSoft : theme.card, borderColor: on ? theme.accent : theme.border },
                ]}
              >
                <Text style={[stylesT.chipText, { color: on ? theme.accentText : theme.muted }]}>{pill.label}</Text>
              </PressableScale>
            );
          })}
        </ScrollView>

        {/* Quick tiles (2 columns) */}
        <View
          style={stylesT.quickGrid}
          onLayout={({ nativeEvent }) => {
            const w = Math.round(nativeEvent.layout.width);
            if (w > 0 && w !== quickGridW) setQuickGridW(w);
          }}
        >
          {quickTiles.map((tile) => (
            <PressableScale
              key={tile.key}
              onPress={tile.onPress}
              accessibilityRole="button"
              accessibilityLabel={tile.label}
              style={[
                stylesT.quickTile,
                quickTileW ? { width: quickTileW } : null,
                { backgroundColor: theme.card, borderColor: theme.border },
              ]}
            >
              <View style={[stylesT.quickIcon, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name={tile.icon} size={17} color={theme.accentText} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={[stylesT.quickLabel, { color: theme.fg, textAlign: dynAlign }]}>{tile.label}</Text>
                <Text numberOfLines={1} style={[stylesT.quickSub, { color: theme.muted, textAlign: dynAlign }]}>{tile.sub}</Text>
              </View>
            </PressableScale>
          ))}
        </View>

        {/* Live radio hero */}
        {heroStation ? (
          <PressableScale
            onPress={() => { void playHeroStation(); }}
            style={[stylesT.heroCard, { backgroundColor: theme.card, borderColor: theme.border }]}
            accessibilityRole="button"
            accessibilityLabel={lang === 'fa' ? heroStation.nameFa : heroStation.nameEn}
          >
            <View style={stylesT.heroArt}>
              {heroStation.currentTrack?.coverUrl ? (
                <CoverArt uri={absoluteUrl(heroStation.currentTrack.coverUrl)} size={88} radius={13} />
              ) : (
                <View style={[stylesT.heroArtFallback, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name="radio" size={34} color={theme.accentText} />
                </View>
              )}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 4, alignItems: 'flex-start' }}>
              <View style={[stylesT.livePill, { backgroundColor: theme.accentSoft }]}>
                <View style={[stylesT.liveDot, { backgroundColor: theme.accent }]} />
                <Text style={[stylesT.livePillText, { color: theme.accentText }]}>{m.liveNow}</Text>
                <EqualizerBars playing bars={5} size={10} color={theme.accentText} />
              </View>
              <Text numberOfLines={1} style={[stylesT.heroTitle, { color: theme.fg, textAlign: dynAlign }]}>
                {lang === 'fa' ? heroStation.nameFa : heroStation.nameEn}
              </Text>
              <Text numberOfLines={1} style={[stylesT.heroSub, { color: theme.muted, textAlign: dynAlign }]}>
                {heroStation.currentTrack
                  ? text(heroStation.currentTrack.title)
                  : (lang === 'fa' ? heroStation.subtitleFa : heroStation.subtitleEn)}
              </Text>
            </View>
            <View style={[stylesT.heroPlay, { backgroundColor: theme.accent }]}>
              {heroLoading ? (
                <ActivityIndicator size="small" color={theme.onAccent} />
              ) : (
                <Ionicons name="play" size={16} color={theme.onAccent} />
              )}
            </View>
          </PressableScale>
        ) : null}

        {/* For you */}
        {showMusic && (
          <View style={stylesT.section}>
            <View style={stylesT.secRow}>
              <Text style={[stylesT.secTitle, { color: theme.fg, textAlign: dynAlign }]}>{m.forYou}</Text>
              {onOpenTab ? (
                <PressableScale onPress={() => onOpenTab('explore')} style={stylesT.seeAll} accessibilityRole="button" accessibilityLabel={m.seeAll}>
                  <Text style={[stylesT.seeAllText, { color: theme.accentText }]}>{m.seeAll}</Text>
                  <Ionicons name="chevron-back" size={13} color={theme.accentText} />
                </PressableScale>
              ) : null}
            </View>
            {forYouTracks.length > 0 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={stylesT.rail}>
                {forYouTracks.map((t) => (
                  <RailCard
                    key={`foryou-${t.id}`}
                    uri={absoluteUrl(t.coverUrl)}
                    title={text(t.title)}
                    subtitle={text(t.artistName)}
                    active={t.id === currentTrackId}
                    onPress={() => onPlayTrack(t, forYouTracks)}
                  />
                ))}
              </ScrollView>
            ) : tracks.length === 0 ? (
              <View style={stylesT.skeletons}>
                <Skeleton height={118} width={118} radius={13} />
                <Skeleton height={118} width={118} radius={13} />
                <Skeleton height={118} width={118} radius={13} />
              </View>
            ) : (
              <EmptyState
                icon="musical-notes-outline"
                title={m.loadingCatalog}
                hint={m.loadingCatalogHint}
                action={m.refreshAction}
                onAction={() => { void handleRefresh(); }}
              />
            )}
          </View>
        )}

        {/* Latest tracks */}
        {showMusic && latestTracks.length > 0 && (
          <View style={stylesT.section}>
            <View style={stylesT.secRow}>
              <Text style={[stylesT.secTitle, { color: theme.fg, textAlign: dynAlign }]}>{m.latestTracks}</Text>
              {onOpenTab ? (
                <PressableScale onPress={() => onOpenTab('explore')} style={stylesT.seeAll} accessibilityRole="button" accessibilityLabel={m.seeAll}>
                  <Text style={[stylesT.seeAllText, { color: theme.accentText }]}>{m.seeAll}</Text>
                  <Ionicons name="chevron-back" size={13} color={theme.accentText} />
                </PressableScale>
              ) : null}
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={stylesT.rail}>
              {latestTracks.map((t) => (
                <RailCard
                  key={`latest-${t.id}`}
                  uri={absoluteUrl(t.coverUrl)}
                  title={text(t.title)}
                  subtitle={text(t.artistName)}
                  active={t.id === currentTrackId}
                  onPress={() => onPlayTrack(t, latestTracks)}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {showMusic && continueRails.length > 0 && (
          <View style={stylesT.section}>
            <View style={stylesT.secRow}>
              <Text style={[stylesT.secTitle, { color: theme.fg, textAlign: dynAlign }]}>{m.pickUpWhereLeft}</Text>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={stylesT.rail}>
              {continueRails.map((t) => (
                <RailCard
                  key={`cont-${t.id}`}
                  uri={absoluteUrl(t.coverUrl)}
                  title={text(t.title)}
                  subtitle={text(t.artistName)}
                  active={t.id === currentTrackId}
                  onPress={() => onPlayTrack(t, continueRails)}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* New albums */}
        {showAlbums && newAlbums.length > 0 && (
          <View style={stylesT.section}>
            <View style={stylesT.secRow}>
              <Text style={[stylesT.secTitle, { color: theme.fg, textAlign: dynAlign }]}>{m.newAlbums}</Text>
              {onOpenTab ? (
                <PressableScale onPress={() => onOpenTab('library')} style={stylesT.seeAll} accessibilityRole="button" accessibilityLabel={m.seeAll}>
                  <Text style={[stylesT.seeAllText, { color: theme.accentText }]}>{m.seeAll}</Text>
                  <Ionicons name="chevron-back" size={13} color={theme.accentText} />
                </PressableScale>
              ) : null}
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={stylesT.rail}>
              {newAlbums.map((alb) => (
                <RailCard
                  key={`${alb.artistName}-${alb.albumTitle}`}
                  uri={alb.coverUrl ? absoluteUrl(alb.coverUrl) : undefined}
                  title={text(alb.albumTitle)}
                  subtitle={text(alb.artistName)}
                  onPress={() => {
                    if (onOpenAlbum) {
                      onOpenAlbum(alb.artistName, alb.albumTitle);
                      return;
                    }
                    const match = tracks.filter((x) => x.albumTitle === alb.albumTitle && x.artistName === alb.artistName);
                    if (match.length > 0) onPlayQueue(match);
                  }}
                />
              ))}
            </ScrollView>
          </View>
        )}

        {/* Popular artists */}
        {showMusic && artists.length > 0 && (
          <View style={stylesT.section}>
            <View style={stylesT.secRow}>
              <Text style={[stylesT.secTitle, { color: theme.fg, textAlign: dynAlign }]}>{m.popularArtists}</Text>
              {onOpenTab ? (
                <PressableScale onPress={() => onOpenTab('explore')} style={stylesT.seeAll} accessibilityRole="button" accessibilityLabel={m.seeAll}>
                  <Text style={[stylesT.seeAllText, { color: theme.accentText }]}>{m.seeAll}</Text>
                  <Ionicons name="chevron-back" size={13} color={theme.accentText} />
                </PressableScale>
              ) : null}
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={stylesT.artistRail}>
              {artists.map((a) => (
                <PressableScale
                  key={a.id}
                  onPress={() => onOpenArtist?.(a.name, a.id)}
                  style={stylesT.artistChip}
                  accessibilityRole="button"
                  accessibilityLabel={text(a.name)}
                >
                  <View style={[stylesT.artistAva, { borderColor: theme.border }]}>
                    <CoverArt
                      uri={a.avatarUrl ? absoluteUrl(a.avatarUrl) : undefined}
                      size={58}
                      radius={29}
                    />
                  </View>
                  <Text numberOfLines={1} style={[stylesT.artistName, { color: theme.fg }]}>{text(a.name)}</Text>
                </PressableScale>
              ))}
            </ScrollView>
          </View>
        )}

        {/* Smart playlists (pod-wide style rows) */}
        {showPlaylists && smartPlaylists.length > 0 && (
          <View style={stylesT.section}>
            <View style={stylesT.secRow}>
              <Text style={[stylesT.secTitle, { color: theme.fg, textAlign: dynAlign }]}>{m.smartPlaylists}</Text>
              {onOpenTab ? (
                <PressableScale onPress={() => onOpenTab('library')} style={stylesT.seeAll} accessibilityRole="button" accessibilityLabel={m.seeAll}>
                  <Text style={[stylesT.seeAllText, { color: theme.accentText }]}>{m.seeAll}</Text>
                  <Ionicons name="chevron-back" size={13} color={theme.accentText} />
                </PressableScale>
              ) : null}
            </View>
            <View style={{ gap: 8 }}>
              {smartPlaylists.slice(0, 4).map((pl) => (
                <PressableScale
                  key={pl.id}
                  onPress={() => onOpenPlaylist?.(pl.id, pl.title)}
                  style={[stylesT.wideRow, { backgroundColor: theme.card, borderColor: theme.border }]}
                  accessibilityRole="button"
                  accessibilityLabel={text(pl.title)}
                >
                  <CoverArt
                    uri={pl.coverUrl ? absoluteUrl(pl.coverUrl) : undefined}
                    size={58}
                    radius={11}
                  />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={[stylesT.wideTitle, { color: theme.fg, textAlign: dynAlign }]}>{text(pl.title)}</Text>
                    <Text numberOfLines={1} style={[stylesT.wideSub, { color: theme.muted, textAlign: dynAlign }]}>
                      {pl._count?.items ? `${num(pl._count.items)} ${m.tracksUnit}` : m.smartMixFallback}
                    </Text>
                  </View>
                  <View style={[stylesT.playBadge, { backgroundColor: theme.accentSoft }]}>
                    <Ionicons name="play" size={14} color={theme.accentText} />
                  </View>
                </PressableScale>
              ))}
            </View>
          </View>
        )}

        {/* Continue listening row list */}
        {showMusic && recentHistory.length > 0 && (
          <View style={stylesT.section}>
            <View style={stylesT.secRow}>
              <Text style={[stylesT.secTitle, { color: theme.fg, textAlign: dynAlign }]}>{m.homeContinueRow}</Text>
              {onOpenTab ? (
                <PressableScale onPress={() => onOpenTab('library')} style={stylesT.seeAll} accessibilityRole="button" accessibilityLabel={m.seeAll}>
                  <Text style={[stylesT.seeAllText, { color: theme.accentText }]}>{m.seeAll}</Text>
                  <Ionicons name="chevron-back" size={13} color={theme.accentText} />
                </PressableScale>
              ) : null}
            </View>
            <View style={{ gap: 2 }}>
              {recentHistory.slice(0, 4).map((t) => (
                <PressableScale
                  key={`recent-${t.id}`}
                  onPress={() => onPlayTrack(t, recentHistory)}
                  style={stylesT.rowItem}
                  accessibilityRole="button"
                  accessibilityLabel={`${text(t.title)} — ${text(t.artistName)}`}
                >
                  <CoverArt uri={absoluteUrl(t.coverUrl)} size={44} radius={9} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={[stylesT.rowTitle, { color: t.id === currentTrackId ? theme.accentText : theme.fg, textAlign: dynAlign }]}>
                      {text(t.title)}
                    </Text>
                    <Text numberOfLines={1} style={[stylesT.rowSub, { color: theme.muted, textAlign: dynAlign }]}>
                      {text(t.artistName)}
                    </Text>
                  </View>
                  <Ionicons name="play" size={15} color={theme.accentText} />
                </PressableScale>
              ))}
            </View>
          </View>
        )}

        {/* AI mood mix studio — gradient hero card matching the redesign */}
        {showPlaylists && (
          <LinearGradient
            colors={[theme.accentSoft, theme.card]}
            start={{ x: 1, y: 0 }}
            end={{ x: 0, y: 1 }}
            style={[stylesT.aiCard, { borderColor: theme.accent }]}
          >
            <View style={stylesT.aiHead}>
              <View style={[stylesT.aiIconBadge, { backgroundColor: theme.accent }]}>
                <Ionicons name="sparkles" size={20} color={theme.onAccent} />
              </View>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={[stylesT.aiTitle, { color: theme.fg, textAlign: dynAlign }]}>{m.aiMixTitle}</Text>
                <Text style={[stylesT.aiSub, { color: theme.muted, textAlign: dynAlign }]}>{m.aiMixSub}</Text>
              </View>
              {aiBusy ? <ActivityIndicator size="small" color={theme.accent} /> : null}
            </View>

            <View style={stylesT.moodWrap}>
              {moods.map((mood) => {
                const on = activeMood === mood.label;
                return (
                  <PressableScale
                    key={mood.key}
                    onPress={() => void playAiMood(mood.label, mood.prompt, mood.genres, mood.key)}
                    accessibilityRole="button"
                    accessibilityLabel={mood.label}
                    accessibilityState={{ selected: on }}
                    style={[
                      stylesT.moodChip,
                      {
                        backgroundColor: on ? theme.accent : theme.surfaceElevated,
                        borderColor: on ? theme.accent : theme.border,
                      },
                    ]}
                  >
                    <View style={[stylesT.moodIcon, { backgroundColor: on ? 'transparent' : theme.accentSoft }]}>
                      <Ionicons
                        name={mood.icon}
                        size={16}
                        color={on ? theme.onAccent : theme.accentText}
                      />
                    </View>
                    <Text style={[stylesT.moodChipText, { color: on ? theme.onAccent : theme.fg, textAlign: dynAlign }]} numberOfLines={1}>
                      {mood.label}
                    </Text>
                  </PressableScale>
                );
              })}
            </View>

            {aiBusy ? (
              <Text style={[stylesT.aiStatus, { color: theme.accentText, textAlign: dynAlign }]}>
                {lang === 'fa' ? 'در حال ساختن میکس…' : 'Building your mix…'}
              </Text>
            ) : aiStatus ? (
              <View style={[stylesT.aiStatusRow, { flexDirection: 'row' }]}>
                <Ionicons name="checkmark-circle" size={15} color={theme.accentText} />
                <Text style={[stylesT.aiStatus, { color: theme.accentText, textAlign: dynAlign, flex: 1 }]}>
                  {aiStatus}
                </Text>
              </View>
            ) : null}
          </LinearGradient>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  railCard: { width: RAIL_W, gap: 6 },
  railCover: { width: RAIL_W, height: RAIL_W, borderRadius: 13, borderWidth: 1, borderColor: 'transparent' },
  railTitle: { fontSize: 11.5, fontFamily: FONT.bold },
  railSub: { fontSize: 10, fontFamily: FONT.regular, marginTop: -3 },
});

const createStyles = () => StyleSheet.create({
  scroll: { flex: 1 },
  content: {
    paddingHorizontal: GUTTER,
    paddingTop: safeTopInset(4),
    paddingBottom: SPACE.xxl,
    gap: 14,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  helloRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingTop: 4 },
  helloTitle: { fontSize: 21, fontFamily: FONT.black, lineHeight: 27 },
  helloSub: { fontSize: 11.5, fontFamily: FONT.regular, marginTop: 1 },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: { fontSize: 15, fontFamily: FONT.black },
  refreshNote: { fontSize: 11.5, fontFamily: FONT.semi },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    minHeight: 44,
    paddingHorizontal: 13,
    borderRadius: 12,
    borderWidth: 1,
  },
  searchPh: { fontSize: 12.5, fontFamily: FONT.regular, flex: 1 },
  // flexGrow makes the content fill the viewport so Android's
  // HorizontalScrollView lays the RTL chips from the right edge.
  chipsRow: { gap: 6, paddingBottom: 2, alignItems: 'center', flexGrow: 1 },
  chip: {
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: { fontSize: 11, fontFamily: FONT.bold },
  quickGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  quickTile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 13,
    borderWidth: 1,
    minHeight: 56,
  },
  quickIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickLabel: { fontSize: 11.5, fontFamily: FONT.bold },
  quickSub: { fontSize: 10, fontFamily: FONT.regular, marginTop: 1 },
  heroCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
    padding: 13,
    borderRadius: 17,
    borderWidth: 1,
    overflow: 'hidden',
  },
  heroArt: { width: 88, height: 88, borderRadius: 13, overflow: 'hidden' },
  heroArtFallback: { width: 88, height: 88, alignItems: 'center', justifyContent: 'center' },
  livePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  liveDot: { width: 5, height: 5, borderRadius: 999 },
  livePillText: { fontSize: 9.5, fontFamily: FONT.black },
  heroTitle: { fontSize: 14.5, fontFamily: FONT.black },
  heroSub: { fontSize: 10.5, fontFamily: FONT.regular },
  heroPlay: {
    position: 'absolute',
    end: 13,
    bottom: 13,
    width: 40,
    height: 40,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  section: { gap: 10 },
  secRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 2 },
  secTitle: { fontSize: 14.5, fontFamily: FONT.bold, flexShrink: 1 },
  seeAll: { flexDirection: 'row', alignItems: 'center', gap: 3, minHeight: 32, paddingHorizontal: 4 },
  seeAllText: { fontSize: 11, fontFamily: FONT.semi },
  rail: { gap: 10, paddingBottom: 2, paddingHorizontal: 1 },
  artistRail: { gap: 12, paddingBottom: 2, paddingHorizontal: 1 },
  artistChip: { width: ARTIST_W, alignItems: 'center', gap: 5 },
  artistAva: {
    width: 66,
    height: 66,
    borderRadius: 33,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  artistName: { fontSize: 10.5, fontFamily: FONT.semi, textAlign: 'center' },
  wideRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 9,
    borderRadius: 13,
    borderWidth: 1,
    minHeight: 76,
  },
  wideTitle: { fontSize: 12.5, fontFamily: FONT.bold },
  wideSub: { fontSize: 10.5, fontFamily: FONT.regular, marginTop: 2 },
  playBadge: {
    width: 32,
    height: 32,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderRadius: 10,
    minHeight: 58,
  },
  rowTitle: { fontSize: 12.5, fontFamily: FONT.semi },
  rowSub: { fontSize: 10.5, fontFamily: FONT.regular },
  aiCard: { padding: 16, borderRadius: 20, borderWidth: 1, gap: 14, overflow: 'hidden' },
  aiHead: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  aiIconBadge: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  aiTitle: { fontSize: 15, fontFamily: FONT.black },
  aiSub: { fontSize: 11.5, fontFamily: FONT.regular, marginTop: 2, lineHeight: 18 },
  aiStatus: { fontSize: 11.5, fontFamily: FONT.semi },
  aiStatusRow: { alignItems: 'center', gap: 6 },
  moodWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  moodChip: {
    flexGrow: 1,
    flexBasis: '46%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    minHeight: 46,
    borderRadius: 14,
    borderWidth: 1,
  },
  moodIcon: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  moodChipText: { fontSize: 12, fontFamily: FONT.bold, flex: 1 },
  skeletons: { flexDirection: 'row', gap: 10 },
});
