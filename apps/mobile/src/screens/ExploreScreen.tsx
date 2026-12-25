import React, { useEffect, useMemo, useState } from 'react';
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
import { accentPalettes } from '@kanzhe/design-tokens';
import { absoluteUrl, apiUrl } from '../config';
import { CoverArt } from '../CoverArt';
import { useAppLang } from '../i18n';
import { useAppTheme, type Theme } from '../theme';
import { EmptyState, IconButton, SectionHeader } from '../ui';
import { FONT, GUTTER, RADIUS, SPACE, TYPE, safeBottomInset, safeTopInset, typeStyle } from '../ui/tokens';
import { authHeader } from '../api';

// Genre tiles tint from the canonical accent palettes rather than a private
// hex list, so they follow the design tokens like every other surface.
const GENRE_COLORS = Object.values(accentPalettes).map((p) => p.accent);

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


/** Genre names arrive in English from the API; the UI is Persian. */
const GENRE_FA: Record<string, string> = {
  pop: 'پاپ',
  'hip-hop/rap': 'رپ و هیپ‌هاپ',
  rap: 'رپ',
  'hip hop': 'هیپ‌هاپ',
  electronic: 'الکترونیک',
  house: 'هاوس',
  trap: 'ترپ',
  dubstep: 'دابستپ',
  rock: 'راک',
  'r&b/soul': 'آر‌اند‌بی',
  classical: 'کلاسیک',
  jazz: 'جَز',
  folk: 'فولک',
  traditional: 'سنتی',
  'world': 'جهانی',
  soundtrack: 'موسیقی متن',
  alternative: 'آلترناتیو',
  indie: 'ایندی',
  metal: 'متال',
  reggae: 'رگه',
  blues: 'بلوز',
  country: 'کانتری',
  latin: 'لاتین',
  punk: 'پانک',
  ambient: 'امبینت',
  dance: 'دنس',
};
const genreLabel = (genre: string, lang: string): string =>
  lang === 'fa' ? (GENRE_FA[genre.trim().toLowerCase()] ?? genre) : genre;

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
  const { lang, isRTL, rowDir, alignStart, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [genres, setGenres] = useState<Array<{ genre: string; count: number }>>([]);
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
  /**
   * Server-side hits for the current query. The screen used to filter only the
   * tracks the app had already loaded, so a 13k catalogue searched like a 300-row
   * list: anything past that window came back empty.
   */
  const [archiveResults, setArchiveResults] = useState<Track[] | null>(null);
  const [archiveTotal, setArchiveTotal] = useState(0);
  const [archiveLoadingMore, setArchiveLoadingMore] = useState(false);
  const [archiveSearching, setArchiveSearching] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [importingId, setImportingId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetch(apiUrl('/api/v1/discover/home'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { topGenres?: Array<{ genre: string; count: number }> } | null) => {
        if (active && d?.topGenres) setGenres(d.topGenres);
      })
      .catch(() => {});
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
      // The real route is /ai/prompt-playlist; /ai/mix was never registered.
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

  return (
    <View style={styles.scroll}>
      <LinearGradient
        pointerEvents="none"
        colors={[theme.accentSoft, 'transparent']}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 260 }}
      />
      <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={{ paddingTop: 4 }}>
          <Text style={{ color: theme.fg, fontSize: 20, fontFamily: FONT.black, lineHeight: 26, textAlign: alignStart }}>
            {m.exploreHeading}
          </Text>
          <Text style={{ color: theme.muted, fontSize: 11, fontFamily: FONT.regular, marginTop: 1, textAlign: alignStart }}>
            {m.exploreSub}
          </Text>
        </View>

        {/* Mode Switch: Local Catalog vs Online Discover */}
        <View style={[styles.modeRow, { flexDirection: rowDir }]}>
          <Pressable
            onPress={() => setMode('local')}
            style={[styles.modePill, mode === 'local' && styles.modePillActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: mode === 'local' }}
            accessibilityLabel={m.localCatalog}
          >
            <View style={[styles.modePillInner, { flexDirection: rowDir }]}>
              <Ionicons name="musical-notes-outline" size={15} color={mode === 'local' ? theme.onAccent : theme.muted} />
              <Text style={[typeStyle(TYPE.caption), { fontFamily: FONT.semi }, mode === 'local' ? styles.modeTextActive : styles.modeText]}>{m.localCatalog}</Text>
            </View>
          </Pressable>
          <Pressable
            onPress={() => setMode('online')}
            style={[styles.modePill, mode === 'online' && styles.modePillActive]}
            accessibilityRole="button"
            accessibilityState={{ selected: mode === 'online' }}
            accessibilityLabel={m.onlineDiscover}
          >
            <View style={[styles.modePillInner, { flexDirection: rowDir }]}>
              <Ionicons name="globe-outline" size={15} color={mode === 'online' ? theme.onAccent : theme.muted} />
              <Text style={[typeStyle(TYPE.caption), { fontFamily: FONT.semi }, mode === 'online' ? styles.modeTextActive : styles.modeText]}>{m.onlineDiscover}</Text>
            </View>
          </Pressable>
        </View>

        <View style={[styles.searchWrap, { flexDirection: rowDir }]}>
          <Ionicons name="search-outline" size={18} color={theme.muted} />
          <TextInput
            style={[styles.searchInput, { textAlign: alignStart }]}
            placeholder={mode === 'online' ? m.searchOnlinePh : m.searchLocalPh}
            placeholderTextColor={theme.placeholder}
            value={query}
            onChangeText={(qVal) => {
              setSelectedGenre(null);
              onChangeQuery(qVal);
            }}
            onSubmitEditing={() => { if (mode === 'online') void runOnlineSearch(); }}
            returnKeyType="search"
            accessibilityLabel={mode === 'online' ? m.searchOnlinePh : m.searchLocalPh}
          />
          {query.length > 0 && (
            <Pressable
              onPress={() => onChangeQuery('')}
              hitSlop={{ top: SPACE.sm, bottom: SPACE.sm, left: SPACE.sm, right: SPACE.sm }}
              accessibilityLabel={clearSearchLabel}
              accessibilityRole="button"
            >
              <Ionicons name="close-circle" size={18} color={theme.muted} />
            </Pressable>
          )}
          {Platform.OS === 'android' && (
            <Pressable
              accessibilityLabel={lang === 'fa' ? 'جستجوی صوتی' : 'Voice search'}
              accessibilityRole="button"
              hitSlop={{ top: SPACE.sm, bottom: SPACE.sm, left: SPACE.sm, right: SPACE.sm }}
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
            >
              <Ionicons name="mic-outline" size={20} color={theme.accent} />
            </Pressable>
          )}
          {mode === 'online' && (
            <Pressable
              onPress={() => void runOnlineSearch()}
              style={styles.searchGoBtn}
              accessibilityLabel={m.searchGo}
              accessibilityRole="button"
            >
              <Text style={[typeStyle(TYPE.caption), styles.searchGoText]}>{m.searchGo}</Text>
            </Pressable>
          )}
        </View>

        {history.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: SPACE.sm }}>
            {history.map((term) => (
              <Pressable
                key={term}
                onPress={() => {
                  onChangeQuery(term);
                  if (mode === 'online') void runOnlineSearch(undefined, term);
                }}
                style={[styles.historyChip, { flexDirection: rowDir }]}
                accessibilityLabel={term}
                accessibilityRole="button"
              >
                <Ionicons name="time-outline" size={13} color={theme.muted} />
                <Text style={[typeStyle(TYPE.caption), styles.historyText]}>{term}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}

        {statusMsg ? <Text style={[typeStyle(TYPE.caption), styles.statusMsg, { textAlign: alignStart }]}>{statusMsg}</Text> : null}

        {/* Genre Browse Grid */}
        {!query.trim() && genres.length > 0 && (
          <View style={styles.section}>
            <SectionHeader title={m.browseByGenre} icon="grid-outline" />
            <View style={[styles.genreGrid, { flexDirection: rowDir }]}>
              {genres.slice(0, 6).map((g, i) => {
                const active = selectedGenre === g.genre;
                const accent = GENRE_COLORS[i % GENRE_COLORS.length]!;
                return (
                  <Pressable
                    key={g.genre}
                    onPress={() => void selectGenre(g.genre)}
                    style={[
                      styles.genreCard,
                      {
                        borderColor: active ? accent : theme.border,
                        backgroundColor: `${accent}${active ? '33' : '1A'}`,
                      },
                    ]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    accessibilityLabel={genreLabel(g.genre, lang)}
                  >
                    <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6 }}>
                      <View style={[styles.genreDot, { backgroundColor: accent }]} />
                      {/* Pinned to the reading start with flex-start: the row is
                          direction-aware, so in RTL that is the right edge. textAlign
                          alone was ignored inside this card on Android (measured on
                          the test phone: the label and the count hugged the left
                          border in an RTL build). */}
                      <View style={{ flex: 1, alignItems: 'flex-start' }}>
                        <Text numberOfLines={1} style={[typeStyle(TYPE.bodyStrong), { textAlign: alignStart, color: theme.fg }]}>
                          {genreLabel(g.genre, lang)}
                        </Text>
                      </View>
                      <Ionicons name={isRTL ? 'chevron-back' : 'chevron-forward'} size={13} color={accent} />
                    </View>
                    <View style={{ alignItems: 'flex-start' }}>
                      <Text style={[typeStyle(TYPE.micro), { textAlign: alignStart, color: theme.muted }]}>{num(g.count)} {m.tracksUnit}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        )}

        {/* AI Mix Prompt (compact, below genres so search + catalog stay front-and-center) */}
        <View style={[styles.aiBox, { flexDirection: rowDir }]}>
          <View style={[styles.aiInputWrap, { flexDirection: rowDir }]}>
            <Ionicons name="sparkles-outline" size={16} color={theme.accent} />
            <TextInput
              style={[styles.aiInput, { textAlign: alignStart }]}
              placeholder={m.aiBoxPh}
              placeholderTextColor={theme.placeholder}
              value={aiPrompt}
              onChangeText={setAiPrompt}
              onSubmitEditing={() => void runAiMix()}
              returnKeyType="go"
              accessibilityLabel={m.aiBoxPh}
            />
          </View>
          <Pressable
            onPress={() => void runAiMix()}
            style={styles.aiBtn}
            accessibilityLabel={m.aiBuild}
            accessibilityRole="button"
          >
            <Text style={[typeStyle(TYPE.caption), styles.aiBtnText]}>{m.aiBuild}</Text>
          </Pressable>
        </View>

        {(loading || archiveSearching) && <ActivityIndicator size="small" color={theme.accent} />}

        {/* Track Results (Local vs Online Discover) */}
        {mode === 'online' ? (
          <View style={styles.section}>
            <View style={[styles.kindRow, { flexDirection: rowDir }]}>
              <Pressable
                onPress={() => { setOnlineKind('songs'); void runOnlineSearch('songs'); }}
                style={[styles.modePill, onlineKind === 'songs' && styles.modePillActive]}
                accessibilityRole="button"
                accessibilityState={{ selected: onlineKind === 'songs' }}
                accessibilityLabel={m.singles}
              >
                <View style={[styles.modePillInner, styles.modePillMinHeight]}>
                  <Text style={[typeStyle(TYPE.caption), { fontFamily: FONT.semi }, onlineKind === 'songs' ? styles.modeTextActive : styles.modeText]}>{m.singles}</Text>
                </View>
              </Pressable>
              <Pressable
                onPress={() => { setOnlineKind('albums'); void runOnlineSearch('albums'); }}
                style={[styles.modePill, onlineKind === 'albums' && styles.modePillActive]}
                accessibilityRole="button"
                accessibilityState={{ selected: onlineKind === 'albums' }}
                accessibilityLabel={m.albums}
              >
                <View style={[styles.modePillInner, styles.modePillMinHeight]}>
                  <Text style={[typeStyle(TYPE.caption), { fontFamily: FONT.semi }, onlineKind === 'albums' ? styles.modeTextActive : styles.modeText]}>{m.albums}</Text>
                </View>
              </Pressable>
            </View>

            {onlineKind === 'albums' ? (
              <>
                <SectionHeader title={`${m.onlineAlbums} (${num(onlineAlbums.length)})`} icon="albums-outline" />
                {onlineAlbums.length === 0 && !loading && (
                  <EmptyState
                    icon="albums-outline"
                    title={lang === 'fa' ? 'آلبوم آنلاینی نمایش داده نشده' : 'No online albums yet'}
                    hint={lang === 'fa' ? 'نام خواننده یا آلبوم را جستجو و دکمه «بگرد» را بزنید.' : 'Search an artist or album and tap Search.'}
                  />
                )}
                {onlineAlbums.map((alb) => {
                  const busy = importingId === alb.id;
                  return (
                    <View key={`${alb.source}-${alb.id}`} style={[styles.trackRow, { flexDirection: rowDir }]}>
                      <CoverArt uri={alb.coverUrl} size={50} radius={RADIUS.md} />
                      <View style={styles.meta}>
                        <Text numberOfLines={1} style={[typeStyle(TYPE.bodyStrong), { textAlign: alignStart }]}>{text(alb.title)}</Text>
                        <Text numberOfLines={1} style={[typeStyle(TYPE.caption), styles.artist, { textAlign: alignStart }]}>
                          {text(alb.artist)}
                          {alb.trackCount ? ` · ${num(alb.trackCount)} ${m.tracksUnit}` : ''}
                        </Text>
                      </View>
                      <IconButton
                        name="albums-outline"
                        size={48}
                        iconSize={20}
                        onPress={() => void importDiscoverAlbum(alb)}
                        disabled={busy}
                        accessibilityLabel={lang === 'fa' ? 'ایمپورت آلبوم' : 'Import album'}
                      />
                    </View>
                  );
                })}
              </>
            ) : (
              <>
                <SectionHeader title={`${m.onlineResults} (${num(onlineResults.length)})`} icon="globe-outline" />
                {onlineResults.length === 0 && !loading && (
                  <EmptyState
                    icon="globe-outline"
                    title={lang === 'fa' ? 'نتیجه آنلاینی پیدا نشد' : 'No online results yet'}
                    hint={lang === 'fa' ? 'نام آهنگ یا خواننده را وارد و دکمه «بگرد» را بزنید.' : 'Enter a track or artist and tap Search.'}
                  />
                )}
                {onlineResults.map((item) => {
                  const busy = importingId === item.id;
                  return (
                    <View key={item.id} style={[styles.trackRow, { flexDirection: rowDir }]}>
                      <Pressable
                        onPress={() => onPlayTrack(previewTrack(item), [previewTrack(item)])}
                        style={styles.rowMain}
                        accessibilityRole="button"
                        accessibilityLabel={`${text(item.title)} — ${text(item.artist)}`}
                      >
                        <View style={[styles.rowMainInner, { flexDirection: rowDir }]}>
                          <CoverArt uri={item.coverUrl} size={48} radius={RADIUS.md} />
                          <View style={styles.meta}>
                            <Text numberOfLines={1} style={[typeStyle(TYPE.bodyStrong), { textAlign: alignStart }]}>{text(item.title)}</Text>
                            <Text numberOfLines={1} style={[typeStyle(TYPE.caption), styles.artist, { textAlign: alignStart }]}>
                              {text(item.artist)}{item.source ? ` · ${item.source}` : ''}
                            </Text>
                          </View>
                        </View>
                      </Pressable>
                      <IconButton
                        name="cloud-download-outline"
                        size={48}
                        iconSize={19}
                        onPress={() => void importDiscoverItem(item)}
                        disabled={busy}
                        accessibilityLabel={lang === 'fa' ? 'افزودن به کتابخانه' : 'Import track'}
                      />
                    </View>
                  );
                })}
              </>
            )}
          </View>
        ) : (
          <View style={styles.section}>
            <SectionHeader
              title={selectedGenre ? `${m.genreLabel}: ${genreLabel(selectedGenre, lang)}` : query.trim() ? m.searchResults : m.allTracks}
              icon={selectedGenre ? 'musical-notes-outline' : query.trim() ? 'search-outline' : 'library-outline'}
            />
            {displayed.slice(0, selectedGenre ? 40 : archiveResults ? displayed.length : 40).map((item) => {
              const cover = absoluteUrl(item.coverUrl);
              const isCurrent = item.id === currentTrackId;
              return (
                <View key={item.id} style={[styles.trackRow, isCurrent && styles.trackRowActive, { flexDirection: rowDir }]}>
                  <Pressable
                    onPress={() => onPlayTrack(item, displayed)}
                    style={styles.rowMain}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isCurrent }}
                    accessibilityLabel={`${text(item.title)} — ${text(item.artistName)}`}
                  >
                    <View style={[styles.rowMainInner, { flexDirection: rowDir }]}>
                      <CoverArt uri={cover} size={48} radius={RADIUS.md} />
                      <View style={styles.meta}>
                        <Text
                          numberOfLines={1}
                          style={[
                            typeStyle(TYPE.bodyStrong),
                            // No colour meant the default black on the dark sheet:
                            // every result title was unreadable.
                            { textAlign: alignStart, color: isCurrent ? theme.accent : theme.fg },
                          ]}
                        >
                          {text(item.title)}
                        </Text>
                        <Pressable
                          onPress={() => onOpenArtist?.(item.artistName, item.artistId)}
                          accessibilityLabel={text(item.artistName)}
                          accessibilityRole="button"
                        >
                          <Text numberOfLines={1} style={[typeStyle(TYPE.caption), styles.artist, { textAlign: alignStart }]}>{text(item.artistName)}</Text>
                        </Pressable>
                      </View>
                    </View>
                  </Pressable>
                  <IconButton
                    name="add"
                    size={48}
                    iconSize={18}
                    onPress={() => onQueueNext(item)}
                    accessibilityLabel={lang === 'fa' ? 'افزودن به صف' : 'Play next'}
                  />
                </View>
              );
            })}

            {!selectedGenre && archiveResults && archiveResults.length < archiveTotal && (
              <Pressable
                disabled={archiveLoadingMore}
                onPress={() => void loadMoreArchiveResults()}
                style={{ alignSelf: 'center', marginTop: SPACE.md, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999, borderWidth: 1, borderColor: theme.accent }}
                accessibilityRole="button"
                accessibilityState={{ disabled: archiveLoadingMore }}
              >
                <Text style={{ color: theme.accent, fontWeight: '700', fontSize: 13 }}>
                  {archiveLoadingMore
                    ? (lang === 'fa' ? 'در حال بارگذاری…' : 'Loading…')
                    : `${lang === 'fa' ? 'نتایج بیشتر' : 'Load more results'} (${num(archiveTotal - archiveResults.length)})`}
                </Text>
              </Pressable>
            )}

            {displayed.length === 0 && query.trim().length >= 2 && (
              <View style={{ marginTop: SPACE.md, gap: SPACE.sm }}>
                <Text style={[typeStyle(TYPE.bodyStrong), { textAlign: alignStart }]}>
                  {autoSearching
                    ? (lang === 'fa' ? 'در آرشیو پیدا نشد — در حال جستجوی خودکار در خزنده‌ها...' : 'Not in catalog — searching online crawlers...')
                    : (lang === 'fa'
                        ? `یافته‌های آنلاین خزنده برای «${query.trim()}» (${num(autoOnlineResults.length)})`
                        : `Online crawler matches for "${query.trim()}" (${num(autoOnlineResults.length)})`)}
                </Text>
                {autoSearching && <ActivityIndicator size="small" color={theme.accent} />}
                {autoOnlineResults.map((item) => {
                  const busy = importingId === item.id;
                  return (
                    <View key={`auto-${item.id}`} style={[styles.trackRow, { flexDirection: rowDir }]}>
                      <Pressable
                        onPress={() => onPlayTrack(previewTrack(item), [previewTrack(item)])}
                        style={styles.rowMain}
                        accessibilityRole="button"
                        accessibilityLabel={`${text(item.title)} — ${text(item.artist)}`}
                      >
                        <View style={[styles.rowMainInner, { flexDirection: rowDir }]}>
                          <CoverArt uri={item.coverUrl} size={48} radius={RADIUS.md} />
                          <View style={styles.meta}>
                            <Text numberOfLines={1} style={[typeStyle(TYPE.bodyStrong), { textAlign: alignStart }]}>{text(item.title)}</Text>
                            <Text numberOfLines={1} style={[typeStyle(TYPE.caption), styles.artist, { textAlign: alignStart }]}>
                              {text(item.artist)} · {lang === 'fa' ? 'پخش آنلاین' : 'Online stream'}
                            </Text>
                          </View>
                        </View>
                      </Pressable>
                      <IconButton
                        name="cloud-download-outline"
                        size={48}
                        iconSize={19}
                        onPress={() => void importDiscoverItem(item)}
                        disabled={busy}
                        accessibilityLabel={lang === 'fa' ? 'افزودن به کتابخانه' : 'Import track'}
                      />
                    </View>
                  );
                })}
              </View>
            )}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  scroll: { flex: 1 },
  // The mini player floats over this list and the tab bar sits under it, so the
  // content reserves both layers' height plus a breathing gap — the last row is
  // never clipped under the player.
  content: {
    paddingHorizontal: GUTTER,
    paddingTop: safeTopInset(SPACE.sm),
    paddingBottom: safeBottomInset(148),
    gap: 14,
  },
  modeRow: { gap: SPACE.sm, flexDirection: 'row' as const },
  kindRow: { gap: SPACE.sm },
  modePill: {
    flex: 1,
    alignItems: 'stretch',
    borderRadius: RADIUS.pill,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  modePillActive: { backgroundColor: theme.accent, borderColor: theme.accent },
  modePillInner: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
    minHeight: 48,
  },
  modePillMinHeight: { minHeight: 40 },
  modeText: { color: theme.muted },
  modeTextActive: { color: theme.onAccent, fontFamily: FONT.bold },
  searchGoBtn: {
    backgroundColor: theme.accent,
    paddingHorizontal: SPACE.md,
    borderRadius: RADIUS.sm,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchGoText: { color: theme.onAccent, fontFamily: FONT.bold },
  historyChip: {
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: SPACE.md,
    minHeight: 48,
    paddingVertical: SPACE.xs,
    borderRadius: RADIUS.pill,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  historyText: { color: theme.muted },
  statusMsg: { color: theme.accent, fontFamily: FONT.semi },
  searchWrap: {
    alignItems: 'center',
    gap: SPACE.sm,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 12,
    paddingHorizontal: 13,
    minHeight: 44,
  },
  searchInput: {
    flex: 1,
    minHeight: 44,
    color: theme.fg,
    fontFamily: FONT.regular,
    fontSize: 12.5,
  },
  aiBox: {
    gap: SPACE.sm,
    alignItems: 'center',
  },
  aiInputWrap: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    gap: 6,
    backgroundColor: theme.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: RADIUS.lg,
    paddingHorizontal: SPACE.md,
  },
  aiInput: {
    flex: 1,
    paddingVertical: 0,
    color: theme.fg,
    fontFamily: FONT.regular,
    fontSize: 13,
  },
  aiBtn: {
    backgroundColor: theme.accent,
    borderRadius: RADIUS.lg,
    paddingHorizontal: SPACE.xl,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  aiBtnText: { color: theme.onAccent, fontFamily: FONT.bold },
  section: { gap: SPACE.md },
  genreGrid: {
    flexWrap: 'wrap',
    gap: SPACE.sm,
  },
  genreCard: {
    width: '48.5%',
    minHeight: 64,
    borderRadius: 13,
    borderWidth: 1,
    paddingVertical: 11,
    paddingHorizontal: 12,
    gap: 3,
    justifyContent: 'flex-end',
  },
  genreDot: { width: 10, height: 10, borderRadius: 5 },
  trackRow: {
    alignItems: 'center',
    gap: SPACE.sm,
    paddingVertical: SPACE.xs,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
    borderRadius: RADIUS.sm,
  },
  trackRowActive: {
    backgroundColor: theme.accentSoft,
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
    borderRadius: RADIUS.sm,
  },
  rowMainInner: {
    flex: 1,
    alignItems: 'center',
    gap: SPACE.md,
    paddingVertical: SPACE.xs,
    minHeight: 48,
  },
  meta: { flex: 1, minWidth: 0, alignItems: 'flex-start' },
  artist: { color: theme.muted },
});
