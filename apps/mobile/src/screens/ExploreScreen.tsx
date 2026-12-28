import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  NativeModules,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '../ui/Icon';
import { LinearGradient } from 'expo-linear-gradient';
import type { Track } from '@kanzhe/core';
import { absoluteUrl, apiUrl } from '../config';
import { useAppTheme, type Theme } from '../theme';
import { genreLabel, genreVibe, genreVisual } from '../genres';
import { inputTextStyle, useAppLang } from '../i18n';
import { fetchCached, peekCache } from '../swr-cache';
import { EmptyState } from '../ui';
import {
  ActionBtn,
  ChipRow,
  FilterChip,
  RowItem,
  ScreenHead,
  SecRow,
  RoundBtn,
} from '../ui/proto';
import { FONT, GUTTER, SPACE, safeTopInset } from '../ui/tokens';
import { authHeader } from '../api';

interface DiscoverItem {
  id: string;
  title: string;
  artist: string;
  album?: string;
  streamUrl: string;
  coverUrl?: string;
  duration?: number;
  source?: string;
}

interface DiscoverAlbum {
  id: string;
  title: string;
  artist: string;
  coverUrl?: string;
  trackCount?: number;
  year?: string;
  source: 'JIOSAAVN' | 'DEEZER';
}

export interface ExploreScreenProps {
  query: string;
  onChangeQuery: (q: string) => void;
  tracks: Track[];
  currentTrackId?: string;
  token?: string | null;
  onPlayTrack: (track: Track, list?: Track[]) => void;
  onPlayQueue: (list: Track[]) => void;
  onQueueNext: (track: Track) => void;
  onOpenArtist?: (artistName: string, artistId?: string | null) => void;
  onTrackImported?: () => void;
}

/** Used when /discover/home has not answered yet so the grid never appears empty. */
const FALLBACK_GENRES: Array<{ genre: string; count: number }> = [
  { genre: 'pop', count: 0 },
  { genre: 'traditional', count: 0 },
  { genre: 'electronic', count: 0 },
  { genre: 'rock', count: 0 },
  { genre: 'rap', count: 0 },
  { genre: 'classical', count: 0 },
];

const fmtDuration = (seconds?: number): string => {
  if (!seconds || seconds <= 0) return '';
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function ExploreScreen({
  query,
  onChangeQuery,
  tracks,
  currentTrackId,
  token,
  onPlayTrack,
  onPlayQueue,
  onQueueNext,
  onOpenArtist,
  onTrackImported,
}: ExploreScreenProps) {
  const { lang, isRTL, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const searchRef = useRef<TextInput>(null);
  const [genres, setGenres] = useState<Array<{ genre: string; count: number }>>(
    () => peekCache<{ topGenres?: Array<{ genre: string; count: number }> }>('/api/v1/discover/home')?.topGenres ?? [],
  );
  const [selectedGenre, setSelectedGenre] = useState<string | null>(null);
  const [genreTracks, setGenreTracks] = useState<Track[]>([]);
  const [aiPrompt, setAiPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<'local' | 'online'>('local');
  const [onlineKind, setOnlineKind] = useState<'songs' | 'albums'>('songs');
  const [onlineResults, setOnlineResults] = useState<DiscoverItem[]>([]);
  const [onlineAlbums, setOnlineAlbums] = useState<DiscoverAlbum[]>([]);
  const [autoOnlineResults, setAutoOnlineResults] = useState<DiscoverItem[]>([]);
  const [autoSearching, setAutoSearching] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const [archiveResults, setArchiveResults] = useState<Track[] | null>(null);
  const [archiveTotal, setArchiveTotal] = useState(0);
  const [archiveLoadingMore, setArchiveLoadingMore] = useState(false);
  const [archiveSearching, setArchiveSearching] = useState(false);
  // Rendering hundreds of rows inside one ScrollView froze low-end phones;
  // reveal archive matches in pages while still fetching more in the background.
  const [visibleArchive, setVisibleArchive] = useState(60);
  const [statusMsg, setStatusMsg] = useState('');
  const [importingId, setImportingId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    // Shared cache with HomeScreen: the genre shelf paints immediately on a
    // return visit while the fresh copy revalidates in the background.
    void fetchCached<{ topGenres?: Array<{ genre: string; count: number }> }>('/api/v1/discover/home', apiUrl('/api/v1/discover/home'))
      .then((d) => {
        if (active && d?.topGenres?.length) setGenres(d.topGenres);
      });
    return () => { active = false; };
  }, []);

  async function selectGenre(g: string) {
    if (selectedGenre === g) {
      setSelectedGenre(null);
      setGenreTracks([]);
      return;
    }
    setSelectedGenre(g);
    setLoading(true);
    try {
      const res = await fetch(apiUrl(`/api/v1/archive?genre=${encodeURIComponent(g)}&limit=30`));
      if (res.ok) {
        const d = (await res.json()) as { tracks?: Track[] };
        setGenreTracks(d.tracks ?? []);
      }
    } catch { /* ignore */ } finally {
      setLoading(false);
    }
  }

  async function runAiMix() {
    const q = aiPrompt.trim();
    if (!q) return;
    setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/v1/ai/prompt-playlist'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: q, limit: 15 }),
      });
      if (res.ok) {
        const d = (await res.json()) as { tracks?: Track[] };
        if (d.tracks?.length) onPlayQueue(d.tracks);
        else setStatusMsg(lang === 'fa' ? 'قطعه متناسبی برای میکس یافت نشد' : 'No matching tracks found');
      } else {
        setStatusMsg(lang === 'fa' ? 'ساخت میکس هوشمند ناموفق بود' : 'AI mix request failed');
      }
    } catch {
      setStatusMsg(lang === 'fa' ? 'خطا در اتصال به سرور' : 'Could not connect to server');
    } finally {
      setLoading(false);
    }
  }

  async function runOnlineSearch(kindOverride?: 'songs' | 'albums', termOverride?: string) {
    const term = (termOverride ?? query).trim();
    if (!term) return;
    const kind = kindOverride ?? onlineKind;
    setLoading(true);
    setStatusMsg('');
    setHistory((prev) => [term, ...prev.filter((h) => h !== term)].slice(0, 5));
    try {
      if (kind === 'albums') {
        const res = await fetch(apiUrl(`/api/v1/discover/albums?q=${encodeURIComponent(term)}&limit=15`));
        if (res.ok) {
          const d = (await res.json()) as { albums?: DiscoverAlbum[] };
          setOnlineAlbums(Array.isArray(d.albums) ? d.albums : []);
        } else {
          setStatusMsg(lang === 'fa' ? 'جستجوی آنلاین آلبوم‌ها با خطا روبه‌رو شد' : 'Online album search failed');
        }
      } else {
        const res = await fetch(apiUrl(`/api/v1/discover/search?q=${encodeURIComponent(term)}&limit=20`));
        if (res.ok) {
          const d = (await res.json()) as { items?: DiscoverItem[] };
          setOnlineResults(Array.isArray(d.items) ? d.items : []);
        } else {
          setStatusMsg(lang === 'fa' ? 'جستجوی آنلاین با خطا روبه‌رو شد' : 'Online search failed');
        }
      }
    } catch {
      setStatusMsg(lang === 'fa' ? 'عدم اتصال به سرویس جستجوی آنلاین' : 'Could not connect to online search service');
    } finally {
      setLoading(false);
    }
  }

  async function importDiscoverAlbum(alb: DiscoverAlbum) {
    if (!token) {
      setStatusMsg(lang === 'fa' ? 'برای ایمپورت آلبوم ابتدا وارد حساب شو' : 'Sign in first to import albums');
      return;
    }
    setImportingId(alb.id);
    setStatusMsg('');
    try {
      const res = await fetch(apiUrl('/api/v1/discover/import-album'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeader(token),
        },
        body: JSON.stringify({ id: alb.id, source: alb.source }),
      });
      if (res.ok) {
        const d = (await res.json()) as { imported?: number; skipped?: number };
        setStatusMsg(
          lang === 'fa'
            ? `آلبوم «${text(alb.title)}» ایمپورت شد (${num(d.imported ?? 0)} جدید)`
            : `Imported album "${text(alb.title)}" (${num(d.imported ?? 0)} new)`
        );
        onTrackImported?.();
      } else {
        setStatusMsg(lang === 'fa' ? 'ایمپورت آلبوم مجاز نیست یا ناموفق بود' : 'Album import failed or unauthorized');
      }
    } catch {
      setStatusMsg(lang === 'fa' ? 'خطا در ارتباط با سرور' : 'Server connection error');
    } finally {
      setImportingId(null);
    }
  }

  async function importDiscoverItem(item: DiscoverItem) {
    if (!token) {
      setStatusMsg(lang === 'fa' ? 'برای افزودن آهنگ به کتابخانه سرور ابتدا وارد حساب شو' : 'Sign in first to import tracks');
      return;
    }
    setImportingId(item.id);
    setStatusMsg('');
    try {
      const res = await fetch(apiUrl('/api/v1/discover/import'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeader(token),
        },
        body: JSON.stringify(item),
      });
      if (res.ok) {
        setStatusMsg(lang === 'fa' ? `«${text(item.title)}» به کاتالوگ اضافه شد` : `Added "${text(item.title)}" to catalog`);
        onTrackImported?.();
      } else {
        setStatusMsg(lang === 'fa' ? 'ایمپورت آلبوم مجاز نیست یا ناموفق بود' : 'Album import failed or unauthorized');
      }
    } catch {
      setStatusMsg(lang === 'fa' ? 'خطا در ارتباط با سرور' : 'Server connection error');
    } finally {
      setImportingId(null);
    }
  }

  const trimmedQuery = query.trim();
  const displayed = selectedGenre
    ? genreTracks
    : trimmedQuery.length >= 2 && archiveResults
      ? archiveResults
      : tracks;

  // Ask the archive, not the loaded list.
  useEffect(() => {
    const term = query.trim();
    if (mode !== 'local' || selectedGenre || term.length < 2) {
      setArchiveResults(null);
      setArchiveTotal(0);
      setArchiveSearching(false);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      setArchiveSearching(true);
      void fetch(apiUrl(`/api/v1/archive?search=${encodeURIComponent(term)}&limit=60`))
        .then((res) => (res.ok ? res.json() : null))
        .then((d: { tracks?: Track[]; total?: number } | null) => {
          if (active) {
            setArchiveResults(Array.isArray(d?.tracks) ? d.tracks : []);
            setArchiveTotal(typeof d?.total === 'number' ? d.total : 0);
            setVisibleArchive(60);
          }
        })
        .catch(() => { if (active) setArchiveResults(null); })
        .finally(() => { if (active) setArchiveSearching(false); });
    }, 320);
    return () => { active = false; clearTimeout(timer); };
  }, [query, mode, selectedGenre]);

  async function loadMoreArchiveResults() {
    const term = query.trim();
    if (!archiveResults || archiveLoadingMore || term.length < 2 || archiveResults.length >= archiveTotal) return;
    setArchiveLoadingMore(true);
    try {
      const res = await fetch(apiUrl(`/api/v1/archive?search=${encodeURIComponent(term)}&limit=60&offset=${archiveResults.length}`));
      if (!res.ok) return;
      const d = (await res.json()) as { tracks?: Track[]; total?: number };
      const incoming = Array.isArray(d.tracks) ? d.tracks : [];
      setArchiveResults((prev) => {
        const seen = new Set((prev ?? []).map((t) => t.id));
        return [...(prev ?? []), ...incoming.filter((t) => !seen.has(t.id))];
      });
      if (typeof d.total === 'number') setArchiveTotal(d.total);
      setVisibleArchive((n) => n + 60);
    } catch { /* keep loaded rows */ } finally {
      setArchiveLoadingMore(false);
    }
  }

  // Smart Search Fallback: if local catalog has 0 matches for a query, search crawlers in background
  useEffect(() => {
    const term = query.trim();
    if (mode !== 'local' || selectedGenre || term.length < 2 || displayed.length > 0) {
      setAutoOnlineResults([]);
      setAutoSearching(false);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      setAutoSearching(true);
      void fetch(apiUrl(`/api/v1/discover/search?q=${encodeURIComponent(term)}&limit=10`))
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { items?: DiscoverItem[] } | null) => {
          if (active && Array.isArray(d?.items)) setAutoOnlineResults(d.items);
        })
        .catch(() => {})
        .finally(() => { if (active) setAutoSearching(false); });
    }, 500);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [mode, selectedGenre, query, displayed.length]);

  /** A preview Track for an online hit — same shape the play action needs. */
  const previewTrack = (item: DiscoverItem): Track => ({
    id: `preview-${item.id}`,
    slug: `preview-${item.id}`,
    title: item.title,
    artistName: item.artist,
    albumTitle: item.album ?? undefined,
    coverUrl: item.coverUrl ?? '',
    streamUrl: item.streamUrl,
    duration: item.duration ?? 0,
    qualityBitrate: 128,
    source: item.source?.toUpperCase() === 'DEEZER' ? 'DEEZER' : 'LOCAL',
    hasMeasuredStream: false,
  });

  const clearSearchLabel = lang === 'fa' ? 'پاک کردن جستجو' : 'Clear search';
  const genreList = genres.length > 0 ? genres : FALLBACK_GENRES;
  const isBrowsing = !trimmedQuery && !selectedGenre;

  return (
    <View style={styles.scroll}>
      <LinearGradient
        pointerEvents="none"
        colors={[theme.accentSoft, 'transparent']}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 220 }}
      />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <ScreenHead
          title={m.exploreHeading}
          sub={m.exploreSub}
          actions={
            <>
              {Platform.OS === 'android' ? (
                <RoundBtn
                  name="mic-outline"
                  accessibilityLabel={lang === 'fa' ? 'جستجوی صوتی' : 'Voice search'}
                  onPress={() => {
                    const jm = (NativeModules as { KanzheMedia?: { startVoiceSearch?: (l: string) => Promise<string> } }).KanzheMedia;
                    if (!jm?.startVoiceSearch) {
                      setStatusMsg(lang === 'fa' ? 'جستجوی صوتی در این دستگاه پشتیبانی نمی‌شود' : 'Voice search unavailable on this device');
                      return;
                    }
                    void jm.startVoiceSearch(lang).then((spoken) => {
                      const clean = (spoken ?? '').trim();
                      if (!clean) return;
                      setSelectedGenre(null);
                      onChangeQuery(clean);
                    });
                  }}
                />
              ) : null}
              <RoundBtn
                name="search-outline"
                accessibilityLabel={lang === 'fa' ? 'جستجو' : 'Search'}
                onPress={() => searchRef.current?.focus()}
              />
            </>
          }
        />

        {/* Mode segments: local catalog or online discover */}
        <View style={styles.seg}>
          {(['local', 'online'] as const).map((key) => {
            const active = mode === key;
            return (
              <Pressable
                key={key}
                onPress={() => setMode(key)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={key === 'local' ? m.localCatalog : m.onlineDiscover}
                style={[styles.segBtn, active && { backgroundColor: theme.fg }]}
              >
                <Text style={[styles.segText, { color: active ? theme.bg : theme.muted }]}>
                  {key === 'local' ? m.localCatalog : m.onlineDiscover}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <View style={styles.searchWrap}>
          <Ionicons name="search-outline" size={16} color={theme.muted} />
          <TextInput
            ref={searchRef}
            style={[styles.searchInput, inputTextStyle(isRTL)]}
            placeholder={mode === 'online' ? m.searchOnlinePh : m.searchLocalPh}
            placeholderTextColor={theme.muted}
            value={query}
            onChangeText={(qVal) => {
              setSelectedGenre(null);
              onChangeQuery(qVal);
            }}
            onSubmitEditing={() => { if (mode === 'online') void runOnlineSearch(); }}
            returnKeyType="search"
            accessibilityLabel={mode === 'online' ? m.searchOnlinePh : m.searchLocalPh}
          />
          {query.length > 0 ? (
            <Pressable onPress={() => onChangeQuery('')} hitSlop={10} accessibilityLabel={clearSearchLabel} accessibilityRole="button">
              <Ionicons name="close-circle" size={17} color={theme.muted} />
            </Pressable>
          ) : null}
          {mode === 'online' ? (
            <Pressable onPress={() => void runOnlineSearch()} style={styles.searchGoBtn} accessibilityLabel={m.searchGo} accessibilityRole="button">
              <Text style={styles.searchGoText}>{m.searchGo}</Text>
            </Pressable>
          ) : null}
        </View>

        {/* Genre chips row (prototype: «همه / پاپ / سنتی / …») */}
        {mode === 'local' && isBrowsing ? (
          <ChipRow>
            <FilterChip label={lang === 'fa' ? 'همه' : 'All'} active={!selectedGenre} onPress={() => { setSelectedGenre(null); setGenreTracks([]); }} />
            {genreList.slice(0, 8).map((g) => (
              <FilterChip
                key={g.genre}
                label={genreLabel(g.genre, lang)}
                active={selectedGenre === g.genre}
                onPress={() => void selectGenre(g.genre)}
              />
            ))}
          </ChipRow>
        ) : null}

        {history.length > 0 && isBrowsing ? (
          <View style={styles.stackSm}>
            <SecRow title={lang === 'fa' ? 'جستجوهای اخیر' : 'Recent searches'} />
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginHorizontal: -GUTTER }}
              contentContainerStyle={{ gap: 6, paddingHorizontal: GUTTER, alignItems: 'center' }}
            >
              {history.map((term) => (
                <FilterChip
                  key={term}
                  label={term}
                  icon="time-outline"
                  onPress={() => {
                    onChangeQuery(term);
                    if (mode === 'online') void runOnlineSearch(undefined, term);
                  }}
                />
              ))}
            </ScrollView>
          </View>
        ) : null}

        {statusMsg ? <Text style={styles.statusMsg}>{statusMsg}</Text> : null}

        {/* AI mix prompt — compact card matching the prototype's card rhythm */}
        <View style={styles.aiBox}>
          <View style={styles.aiHead}>
            <Ionicons name="sparkles-outline" size={15} color={theme.accentText} />
            <Text style={styles.aiLabel}>{lang === 'fa' ? 'میکس هوشمند' : 'Smart mix'}</Text>
          </View>
          <View style={styles.aiRow}>
            <TextInput
              style={[styles.aiInput, inputTextStyle(isRTL)]}
              placeholder={m.aiBoxPh}
              placeholderTextColor={theme.muted}
              value={aiPrompt}
              onChangeText={setAiPrompt}
              onSubmitEditing={() => void runAiMix()}
              returnKeyType="go"
              accessibilityLabel={m.aiBoxPh}
            />
            <ActionBtn label={m.aiBuild} variant="accent" small onPress={() => void runAiMix()} />
          </View>
        </View>

        {(loading || archiveSearching) ? <ActivityIndicator size="small" color={theme.accent} /> : null}

        {mode === 'online' ? (
          <View style={styles.section}>
            <View style={styles.seg}>
              {(['songs', 'albums'] as const).map((k) => {
                const active = onlineKind === k;
                return (
                  <Pressable
                    key={k}
                    onPress={() => { setOnlineKind(k); void runOnlineSearch(k); }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={k === 'songs' ? m.singles : m.albums}
                    style={[styles.segBtn, active && { backgroundColor: theme.fg }]}
                  >
                    <Text style={[styles.segText, { color: active ? theme.bg : theme.muted }]}>
                      {k === 'songs' ? m.singles : m.albums}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {onlineKind === 'albums' ? (
              <>
                <SecRow title={m.onlineAlbums} trailing={num(onlineAlbums.length)} />
                {onlineAlbums.length === 0 && !loading ? (
                  <EmptyState
                    icon="albums-outline"
                    title={lang === 'fa' ? 'آلبوم آنلاینی نمایش داده نشده' : 'No online albums yet'}
                    hint={lang === 'fa' ? 'نام خواننده یا آلبوم را جستجو و دکمه «بگرد» را بزنید.' : 'Search an artist or album and tap Search.'}
                  />
                ) : null}
                {onlineAlbums.map((alb) => {
                  const busy = importingId === alb.id;
                  return (
                    <RowItem
                      key={`${alb.source}-${alb.id}`}
                      uri={alb.coverUrl}
                      title={text(alb.title)}
                      sub={`${text(alb.artist)}${alb.trackCount ? ` · ${num(alb.trackCount)} ${m.tracksUnit}` : ''}`}
                      onPress={() => void importDiscoverAlbum(alb)}
                      accessibilityLabel={`${text(alb.title)} — ${lang === 'fa' ? 'ایمپورت آلبوم' : 'Import album'}`}
                      trailing={
                        busy ? (
                          <ActivityIndicator size="small" color={theme.accent} />
                        ) : (
                          <Ionicons name="cloud-download-outline" size={18} color={theme.accentText} />
                        )
                      }
                    />
                  );
                })}
              </>
            ) : (
              <>
                <SecRow title={m.onlineResults} trailing={num(onlineResults.length)} />
                {onlineResults.length === 0 && !loading ? (
                  <EmptyState
                    icon="globe-outline"
                    title={lang === 'fa' ? 'نتیجه آنلاینی پیدا نشد' : 'No online results yet'}
                    hint={lang === 'fa' ? 'نام آهنگ یا خواننده را وارد و دکمه «بگرد» را بزنید.' : 'Enter a track or artist and tap Search.'}
                  />
                ) : null}
                {onlineResults.map((item) => {
                  const busy = importingId === item.id;
                  return (
                    <RowItem
                      key={item.id}
                      uri={item.coverUrl}
                      title={text(item.title)}
                      sub={`${text(item.artist)}${item.source ? ` · ${item.source}` : ''}`}
                      onPress={() => onPlayTrack(previewTrack(item), [previewTrack(item)])}
                      trailing={
                        <RoundBtn
                          name="cloud-download-outline"
                          accessibilityLabel={lang === 'fa' ? 'افزودن به کتابخانه' : 'Import track'}
                          onPress={() => void importDiscoverItem(item)}
                          disabled={busy}
                        />
                      }
                    />
                  );
                })}
              </>
            )}
          </View>
        ) : isBrowsing ? (
          <>
            <View style={styles.stackSm}>
              <SecRow title={m.browseByGenre} />
              <View style={styles.genreGrid}>
                {genreList.slice(0, 6).map((g, index) => {
                  const active = selectedGenre === g.genre;
                  const visual = genreVisual(g.genre, index, theme.mode);
                  const sub = g.count > 0 ? `${num(g.count)} ${m.tracksUnit}` : genreVibe(g.genre, lang);
                  return (
                    <Pressable
                      key={g.genre}
                      onPress={() => void selectGenre(g.genre)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      accessibilityLabel={genreLabel(g.genre, lang)}
                      style={({ pressed }) => [
                        styles.genreTileWrap,
                        { opacity: pressed ? 0.86 : 1, transform: [{ scale: pressed ? 0.985 : 1 }] },
                      ]}
                    >
                      <View
                        style={[
                          styles.genreTile,
                          {
                            backgroundColor: active
                              ? visual.accentSoft
                              : theme.mode === 'light'
                                ? theme.card
                                : theme.surfaceElevated,
                            borderColor: active ? visual.accent : theme.border,
                          },
                        ]}
                      >
                        <View
                          pointerEvents="none"
                          style={[
                            styles.genreGlow,
                            { backgroundColor: visual.accentSoft },
                            isRTL ? { left: -26 } : { right: -26 },
                          ]}
                        />
                        <View
                          pointerEvents="none"
                          style={[
                            styles.genreWatermark,
                            isRTL ? { left: -6 } : { right: -6 },
                          ]}
                        >
                          <Ionicons name={visual.icon} size={64} color={visual.accent} />
                        </View>
                        <View style={styles.genreTop}>
                          <View
                            style={[
                              styles.genreIconBadge,
                              {
                                backgroundColor: visual.accentSoft,
                                borderColor: active ? visual.accent : 'transparent',
                              },
                            ]}
                          >
                            <Ionicons name={visual.icon} size={18} color={visual.accentText} />
                          </View>
                          {active ? (
                            <View style={[styles.genreCheck, { backgroundColor: visual.accent }]}>
                              <Ionicons name="checkmark" size={12} color={visual.onAccent} />
                            </View>
                          ) : null}
                        </View>
                        <View style={styles.genreMeta}>
                          <Text
                            numberOfLines={1}
                            style={[
                              styles.genreTileText,
                              { color: theme.fg, textAlign: isRTL ? 'right' : 'left' },
                            ]}
                          >
                            {genreLabel(g.genre, lang)}
                          </Text>
                          {sub ? (
                            <Text
                              numberOfLines={1}
                              style={[
                                styles.genreTileSub,
                                {
                                  color: active ? visual.accentText : theme.muted,
                                  textAlign: isRTL ? 'right' : 'left',
                                },
                              ]}
                            >
                              {sub}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={styles.section}>
              <SecRow title={m.allTracks} trailing={num(tracks.length)} />
              {tracks.slice(0, 40).map((item) => (
                <TrackRow
                  key={item.id}
                  item={item}
                  current={item.id === currentTrackId}
                  theme={theme}
                  onPlay={() => onPlayTrack(item, tracks)}
                  onQueueNext={() => onQueueNext(item)}
                  onOpenArtist={onOpenArtist}
                />
              ))}
            </View>
          </>
        ) : (
          <View style={styles.section}>
            <SecRow
              title={
                selectedGenre
                  ? `${m.genreLabel}: ${genreLabel(selectedGenre, lang)}`
                  : trimmedQuery
                    ? m.searchResults
                    : m.allTracks
              }
            />
            {displayed.slice(0, selectedGenre ? 40 : archiveResults ? Math.min(displayed.length, visibleArchive) : 40).map((item) => (
              <TrackRow
                key={item.id}
                item={item}
                current={item.id === currentTrackId}
                theme={theme}
                onPlay={() => onPlayTrack(item, displayed)}
                onQueueNext={() => onQueueNext(item)}
                onOpenArtist={onOpenArtist}
              />
            ))}

            {!selectedGenre && archiveResults && (visibleArchive < displayed.length || archiveResults.length < archiveTotal) ? (
              <ActionBtn
                variant="ghost"
                label={
                  archiveLoadingMore
                    ? (lang === 'fa' ? 'در حال بارگذاری…' : 'Loading…')
                    : `${lang === 'fa' ? 'نتایج بیشتر' : 'Load more results'} (${num(archiveTotal - Math.min(displayed.length, visibleArchive))})`
                }
                disabled={archiveLoadingMore}
                onPress={() => {
                  if (visibleArchive < displayed.length) setVisibleArchive((n) => n + 60);
                  else void loadMoreArchiveResults();
                }}
                style={{ alignSelf: 'center', marginTop: SPACE.sm }}
              />
            ) : null}

            {displayed.length === 0 && trimmedQuery.length >= 2 ? (
              <View style={{ marginTop: SPACE.sm, gap: SPACE.sm }}>
                <Text style={styles.fallbackTitle}>
                  {autoSearching
                    ? (lang === 'fa' ? 'در آرشیو پیدا نشد — در حال جستجوی خودکار در خزنده‌ها…' : 'Not in catalog — searching online crawlers…')
                    : (lang === 'fa'
                        ? `یافته‌های آنلاین خزنده برای «${trimmedQuery}» (${num(autoOnlineResults.length)})`
                        : `Online crawler matches for "${trimmedQuery}" (${num(autoOnlineResults.length)})`)}
                </Text>
                {autoSearching ? <ActivityIndicator size="small" color={theme.accent} /> : null}
                {autoOnlineResults.map((item) => {
                  const busy = importingId === item.id;
                  return (
                    <RowItem
                      key={`auto-${item.id}`}
                      uri={item.coverUrl}
                      title={text(item.title)}
                      sub={`${text(item.artist)} · ${lang === 'fa' ? 'پخش آنلاین' : 'Online stream'}`}
                      onPress={() => onPlayTrack(previewTrack(item), [previewTrack(item)])}
                      trailing={
                        <RoundBtn
                          name="cloud-download-outline"
                          accessibilityLabel={lang === 'fa' ? 'افزودن به کتابخانه' : 'Import track'}
                          onPress={() => void importDiscoverItem(item)}
                          disabled={busy}
                        />
                      }
                    />
                  );
                })}
              </View>
            ) : null}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

/** A catalogue result row in the prototype's `.row-item` shape. */
function TrackRow({
  item,
  current,
  theme,
  onPlay,
  onQueueNext,
}: {
  item: Track;
  current: boolean;
  theme: Theme;
  onPlay: () => void;
  onQueueNext: () => void;
  onOpenArtist?: (artistName: string, artistId?: string | null) => void;
}) {
  const { lang, num, text } = useAppLang();
  const sub = item.albumTitle ? `${text(item.artistName)} · ${text(item.albumTitle)}` : text(item.artistName);
  return (
    <RowItem
      uri={absoluteUrl(item.coverUrl)}
      title={text(item.title)}
      sub={sub}
      onPress={onPlay}
      accessibilityLabel={`${text(item.title)} — ${text(item.artistName)}`}
      trailing={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
          {item.duration ? (
            <Text style={{ color: current ? theme.accentText : theme.muted, fontSize: 10.5, fontFamily: FONT.medium }}>
              {num(fmtDuration(item.duration))}
            </Text>
          ) : null}
          <RoundBtn
            name="add"
            size={32}
            iconSize={16}
            accessibilityLabel={lang === 'fa' ? 'افزودن به صف' : 'Play next'}
            onPress={onQueueNext}
          />
        </View>
      }
    />
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  scroll: { flex: 1 },
  content: {
    paddingHorizontal: GUTTER,
    paddingTop: safeTopInset(SPACE.sm),
    paddingBottom: SPACE.xxl,
    gap: 14,
  },
  seg: {
    flexDirection: 'row',
    padding: 4,
    gap: 3,
    borderRadius: 999,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  segBtn: {
    flex: 1,
    minHeight: 38,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segText: { fontFamily: FONT.bold, fontSize: 11.5 },
  searchWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    minHeight: 46,
    paddingHorizontal: 13,
    borderRadius: 12,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  searchInput: {
    flex: 1,
    minHeight: 44,
    paddingVertical: 0,
    color: theme.fg,
    fontFamily: FONT.regular,
    fontSize: 12.5,
  },
  searchGoBtn: {
    backgroundColor: theme.accent,
    paddingHorizontal: 12,
    borderRadius: 999,
    minHeight: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchGoText: { color: theme.onAccent, fontFamily: FONT.bold, fontSize: 11 },
  stackSm: { gap: 8 },
  statusMsg: { color: theme.accentText, fontFamily: FONT.semi, fontSize: 11.5 },
  aiBox: {
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
    padding: 12,
    gap: 8,
  },
  aiHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  aiLabel: { color: theme.fg, fontFamily: FONT.bold, fontSize: 12 },
  aiRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  aiInput: {
    flex: 1,
    minHeight: 40,
    paddingHorizontal: 11,
    borderRadius: 12,
    backgroundColor: theme.surfaceElevated,
    color: theme.fg,
    fontFamily: FONT.regular,
    fontSize: 12,
  },
  section: { gap: 4 },
  genreGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingTop: 2 },
  genreTileWrap: { width: '48.4%' },
  genreTile: {
    minHeight: 104,
    borderRadius: 17,
    borderWidth: 1,
    padding: 12,
    justifyContent: 'space-between',
    overflow: 'hidden',
  },
  genreGlow: {
    position: 'absolute',
    top: -28,
    width: 92,
    height: 92,
    borderRadius: 999,
  },
  genreWatermark: {
    position: 'absolute',
    bottom: -12,
    opacity: 0.14,
  },
  genreTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  genreIconBadge: {
    width: 36,
    height: 36,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  genreCheck: {
    width: 22,
    height: 22,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  genreMeta: { gap: 1 },
  genreTileText: {
    color: theme.fg,
    fontFamily: FONT.black,
    fontSize: 14,
    lineHeight: 20,
  },
  genreTileSub: {
    fontFamily: FONT.regular,
    fontSize: 10.5,
    lineHeight: 15,
  },
  fallbackTitle: { color: theme.fg, fontFamily: FONT.semi, fontSize: 13 },
});
