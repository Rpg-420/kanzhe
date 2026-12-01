import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  NativeModules,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { Track } from '@jamiomusic/core';
import { absoluteUrl, apiUrl } from '../config';
import { CoverArt } from '../CoverArt';
import { useAppLang } from '../i18n';
import { useAppTheme, type Theme } from '../theme';
import { authHeader } from '../api';

const GENRE_COLORS = ['#1db9a3', '#e8a33d', '#6366f1', '#ec4899', '#14b8a6', '#f97316'];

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
      }
    } catch { /* ignore */ } finally {
      setLoading(false);
    }
  }

  async function runOnlineSearch(kindOverride?: 'songs' | 'albums') {
    const term = query.trim();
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
        setStatusMsg(lang === 'fa' ? 'افزودن آهنگ مجاز نیست یا ناموفق بود' : 'Track import failed or unauthorized');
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
      setArchiveSearching(false);
      return;
    }
    let active = true;
    const timer = setTimeout(() => {
      setArchiveSearching(true);
      void fetch(apiUrl(`/api/v1/archive?search=${encodeURIComponent(term)}&limit=60`))
        .then((res) => (res.ok ? res.json() : null))
        .then((d: { tracks?: Track[] } | null) => {
          if (active) setArchiveResults(Array.isArray(d?.tracks) ? d.tracks : []);
        })
        .catch(() => { if (active) setArchiveResults(null); })
        .finally(() => { if (active) setArchiveSearching(false); });
    }, 320);
    return () => { active = false; clearTimeout(timer); };
  }, [query, mode, selectedGenre]);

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

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <Text style={[styles.heading, { textAlign: alignStart }]}>{m.exploreHeading}</Text>

      {/* Mode Switch: Local Catalog vs Online Discover */}
      <View style={[styles.modeRow, { flexDirection: rowDir }]}>
        <Pressable
          onPress={() => setMode('local')}
          style={[styles.modePill, { flexDirection: rowDir }, mode === 'local' && styles.modePillActive]}
        >
          <Ionicons name="musical-notes-outline" size={15} color={mode === 'local' ? theme.onAccent : theme.muted} />
          <Text style={[styles.modeText, mode === 'local' && styles.modeTextActive]}>{m.localCatalog}</Text>
        </Pressable>
        <Pressable
          onPress={() => setMode('online')}
          style={[styles.modePill, { flexDirection: rowDir }, mode === 'online' && styles.modePillActive]}
        >
          <Ionicons name="globe-outline" size={15} color={mode === 'online' ? theme.onAccent : theme.muted} />
          <Text style={[styles.modeText, mode === 'online' && styles.modeTextActive]}>{m.onlineDiscover}</Text>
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
        />
        {query.length > 0 && (
          <Pressable onPress={() => onChangeQuery('')} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
            <Ionicons name="close-circle" size={18} color={theme.muted} />
          </Pressable>
        )}
        <Pressable
          accessibilityLabel={lang === 'fa' ? 'جستجوی صوتی' : 'Voice search'}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          onPress={() => {
            const jm = (NativeModules as { JamioMedia?: { startVoiceSearch?: (l: string) => Promise<string> } }).JamioMedia;
            if (!jm?.startVoiceSearch) return;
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
        {mode === 'online' && (
          <Pressable onPress={() => void runOnlineSearch()} style={styles.searchGoBtn}>
            <Text style={styles.searchGoText}>{m.searchGo}</Text>
          </Pressable>
        )}
      </View>

      {history.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {history.map((term) => (
            <Pressable
              key={term}
              onPress={() => {
                onChangeQuery(term);
                if (mode === 'online') void runOnlineSearch();
              }}
              style={[styles.historyChip, { flexDirection: rowDir }]}
            >
              <Ionicons name="time-outline" size={13} color={theme.muted} />
              <Text style={styles.historyText}>{term}</Text>
            </Pressable>
          ))}
        </ScrollView>
      )}

      {statusMsg ? <Text style={[styles.statusMsg, { textAlign: alignStart }]}>{statusMsg}</Text> : null}

      {/* AI Mix Prompt */}
      <View style={[styles.aiBox, { flexDirection: rowDir }]}>
        <View style={[styles.aiInputWrap, { flexDirection: rowDir }]}>
          <Ionicons name="sparkles-outline" size={16} color={theme.accent} />
          <TextInput
            style={[styles.aiInput, { textAlign: alignStart }]}
            placeholder={m.aiBoxPh}
            placeholderTextColor={theme.placeholder}
            value={aiPrompt}
            onChangeText={setAiPrompt}
          />
        </View>
        <Pressable onPress={() => void runAiMix()} style={styles.aiBtn}>
          <Text style={styles.aiBtnText}>{m.aiBuild}</Text>
        </Pressable>
      </View>

      {/* Persian Quick Taste Chips */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {(lang === 'fa'
          ? ['پاپ ایرانی', 'رپ فارسی', 'نوستالژی', 'دورهمی و شاد', 'جاده', 'آرامش شبانه']
          : ['Persian Pop', 'Persian Rap', 'Nostalgia', 'Party', 'Roadtrip', 'Chill Night']
        ).map((moodLabel) => (
          <Pressable
            key={moodLabel}
            onPress={() => {
              setAiPrompt(moodLabel);
              setLoading(true);
              void fetch(apiUrl('/api/v1/ai/prompt-playlist'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ prompt: moodLabel, limit: 15 }),
              })
                .then((r) => (r.ok ? r.json() : null))
                .then((d: { tracks?: Track[] } | null) => {
                  if (d?.tracks?.length) onPlayQueue(d.tracks);
                })
                .catch(() => {})
                .finally(() => setLoading(false));
            }}
            style={[styles.historyChip, { flexDirection: rowDir }]}
          >
            <Ionicons name="sparkles" size={12} color={theme.accent} />
            <Text style={styles.historyText}>{moodLabel}</Text>
          </Pressable>
        ))}
      </ScrollView>

      {/* Genre Browse Grid */}
      {!query.trim() && genres.length > 0 && (
        <View style={{ gap: 10 }}>
          <Text style={[styles.subHeading, { textAlign: alignStart }]}>{m.browseByGenre}</Text>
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
                      borderColor: active ? accent : 'transparent',
                      backgroundColor: `${accent}${active ? '33' : '1A'}`,
                    },
                  ]}
                >
                  {/* A wash of the genre's own colour fills the card, so the tile is
                      an object rather than a label floating in dead space. */}
                  <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6 }}>
                    <View style={[styles.genreDot, { backgroundColor: accent }]} />
                    <Text numberOfLines={1} style={[styles.genreName, { flex: 1, textAlign: alignStart, color: theme.fg }]}>
                      {genreLabel(g.genre, lang)}
                    </Text>
                    <Ionicons name={isRTL ? 'chevron-back' : 'chevron-forward'} size={13} color={accent} />
                  </View>
                  <Text style={[styles.genreCount, { textAlign: alignStart }]}>{num(g.count)} {m.tracksUnit}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      )}

      {(loading || archiveSearching) && <ActivityIndicator size="small" color={theme.accent} />}

      {/* Track Results (Local vs Online Discover) */}
      {mode === 'online' ? (
        <View style={{ gap: 8 }}>
          <View style={[styles.modeRow, { flexDirection: rowDir }]}>
            <Pressable
              onPress={() => { setOnlineKind('songs'); void runOnlineSearch('songs'); }}
              style={[styles.modePill, { flexDirection: rowDir }, onlineKind === 'songs' && styles.modePillActive]}
            >
              <Text style={[styles.modeText, onlineKind === 'songs' && styles.modeTextActive]}>{m.singles}</Text>
            </Pressable>
            <Pressable
              onPress={() => { setOnlineKind('albums'); void runOnlineSearch('albums'); }}
              style={[styles.modePill, { flexDirection: rowDir }, onlineKind === 'albums' && styles.modePillActive]}
            >
              <Text style={[styles.modeText, onlineKind === 'albums' && styles.modeTextActive]}>{m.albums}</Text>
            </Pressable>
          </View>

          {onlineKind === 'albums' ? (
            <>
              <Text style={[styles.subHeading, { textAlign: alignStart }]}>{m.onlineAlbums} ({num(onlineAlbums.length)})</Text>
              {onlineAlbums.map((alb) => {
                const busy = importingId === alb.id;
                return (
                  <View key={`${alb.source}-${alb.id}`} style={[styles.trackRow, { flexDirection: rowDir }]}>
                    <CoverArt uri={alb.coverUrl} size={50} radius={10} />
                    <View style={styles.meta}>
                      <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }]}>{text(alb.title)}</Text>
                      <Text numberOfLines={1} style={[styles.artist, { textAlign: alignStart }]}>
                        {text(alb.artist)}
                        {alb.trackCount ? ` · ${num(alb.trackCount)} ${m.tracksUnit}` : ''}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => void importDiscoverAlbum(alb)}
                      disabled={busy}
                      style={styles.actionPill}
                      accessibilityLabel="Import Album"
                    >
                      {busy ? (
                        <ActivityIndicator size="small" color={theme.accent} />
                      ) : (
                        <Ionicons name="albums-outline" size={18} color={theme.accent} />
                      )}
                    </Pressable>
                  </View>
                );
              })}
            </>
          ) : (
            <>
              <Text style={[styles.subHeading, { textAlign: alignStart }]}>{m.onlineResults} ({num(onlineResults.length)})</Text>
              {onlineResults.map((item) => {
                const busy = importingId === item.id;
                return (
                  <View key={item.id} style={[styles.trackRow, { flexDirection: rowDir }]}>
                    <CoverArt uri={item.coverUrl} size={46} radius={8} />
                    <View style={styles.meta}>
                      <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }]}>{text(item.title)}</Text>
                      <Text numberOfLines={1} style={[styles.artist, { textAlign: alignStart }]}>
                        {text(item.artist)}{item.source ? ` · ${item.source}` : ''}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => void importDiscoverItem(item)}
                      disabled={busy}
                      style={styles.actionPill}
                      accessibilityLabel="Import Track"
                    >
                      {busy ? (
                        <ActivityIndicator size="small" color={theme.accent} />
                      ) : (
                        <Ionicons name="cloud-download-outline" size={17} color={theme.accent} />
                      )}
                    </Pressable>
                  </View>
                );
              })}
            </>
          )}
        </View>
      ) : (
        <View style={{ gap: 4 }}>
          <Text style={[styles.subHeading, { textAlign: alignStart }]}>
            {selectedGenre ? `${m.genreLabel}: ${text(selectedGenre)}` : query.trim() ? m.searchResults : m.allTracks}
          </Text>
          {displayed.slice(0, 40).map((item) => {
            const cover = absoluteUrl(item.coverUrl);
            const isCurrent = item.id === currentTrackId;
            return (
              <Pressable key={item.id} onPress={() => onPlayTrack(item, displayed)} style={[styles.trackRow, { flexDirection: rowDir }]}>
                <CoverArt uri={cover} size={46} radius={8} />
                <View style={styles.meta}>
                  <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }, isCurrent && { color: theme.accent }]}>
                    {text(item.title)}
                  </Text>
                  <Pressable onPress={() => onOpenArtist?.(item.artistName, item.artistId)}>
                    <Text numberOfLines={1} style={[styles.artist, { textAlign: alignStart }]}>{text(item.artistName)}</Text>
                  </Pressable>
                </View>
                <Pressable
                  onPress={() => onQueueNext(item)}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  style={styles.actionPill}
                >
                  <Ionicons name="add" size={16} color={theme.accent} />
                </Pressable>
              </Pressable>
            );
          })}

          {displayed.length === 0 && query.trim().length >= 2 && (
            <View style={{ marginTop: 10, gap: 6 }}>
              <Text style={[styles.subHeading, { textAlign: alignStart }]}>
                {autoSearching
                  ? (lang === 'fa' ? 'در آرشیو پیدا نشد — در حال جستجوی خودکار در خزنده‌ها...' : 'Not in catalog — searching online crawlers...')
                  : (lang === 'fa'
                      ? `یافته‌های آنلاین خزنده برای «${query.trim()}» (${num(autoOnlineResults.length)})`
                      : `Online crawler matches for "${query.trim()}" (${num(autoOnlineResults.length)})`)}
              </Text>
              {autoSearching && <ActivityIndicator size="small" color={theme.accent} />}
              {autoOnlineResults.map((item) => {
                const busy = importingId === item.id;
                const previewTrack: Track = {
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
                };
                return (
                  <Pressable
                    key={`auto-${item.id}`}
                    onPress={() => onPlayTrack(previewTrack, [previewTrack])}
                    style={[styles.trackRow, { flexDirection: rowDir }]}
                  >
                    <CoverArt uri={item.coverUrl} size={46} radius={8} />
                    <View style={styles.meta}>
                      <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }]}>{text(item.title)}</Text>
                      <Text numberOfLines={1} style={[styles.artist, { textAlign: alignStart }]}>
                        {text(item.artist)} · {lang === 'fa' ? 'پخش آنلاین' : 'Online stream'}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => void importDiscoverItem(item)}
                      disabled={busy}
                      style={styles.actionPill}
                      accessibilityLabel="Import Track"
                    >
                      {busy ? (
                        <ActivityIndicator size="small" color={theme.accent} />
                      ) : (
                        <Ionicons name="cloud-download-outline" size={17} color={theme.accent} />
                      )}
                    </Pressable>
                  </Pressable>
                );
              })}
            </View>
          )}
        </View>
      )}
    </ScrollView>
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  scroll: { flex: 1 },
  // The mini player floats over the list, so the list has to reserve its height
  // or the last row lives underneath it.
  content: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 152, gap: 14 },
  heading: { color: theme.fg, fontSize: 24, fontWeight: '800' },
  subHeading: { color: theme.fg, fontSize: 16, fontWeight: '700' },
  modeRow: { gap: 8 },
  modePill: {
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  modePillActive: { backgroundColor: theme.accent, borderColor: theme.accent },
  modeText: { color: theme.muted, fontSize: 13, fontWeight: '700' },
  modeTextActive: { color: theme.onAccent },
  searchGoBtn: {
    backgroundColor: theme.accent,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  searchGoText: { color: theme.onAccent, fontSize: 12, fontWeight: '800' },
  historyChip: {
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  historyText: { color: theme.muted, fontSize: 12 },
  statusMsg: { color: theme.accent, fontSize: 12 },
  searchWrap: {
    alignItems: 'center',
    gap: 8,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 12,
    paddingHorizontal: 12,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 11,
    color: theme.fg,
    fontSize: 14,
  },
  aiBox: {
    gap: 8,
    alignItems: 'center',
  },
  aiInputWrap: {
    flex: 1,
    minHeight: 46,
    alignItems: 'center',
    gap: 6,
    backgroundColor: theme.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 12,
    paddingHorizontal: 10,
  },
  aiInput: {
    flex: 1,
    paddingVertical: 0,
    color: theme.fg,
    fontSize: 13,
  },
  aiBtn: {
    backgroundColor: theme.accent,
    borderRadius: 12,
    paddingHorizontal: 18,
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  aiBtnText: { color: theme.onAccent, fontWeight: '700', fontSize: 13 },
  genreGrid: {
    flexWrap: 'wrap',
    gap: 8,
  },
  genreCard: {
    width: '48.5%',
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
    gap: 4,
  },
  genreDot: { width: 10, height: 10, borderRadius: 5 },
  genreName: { color: theme.fg, fontSize: 14, fontWeight: '700' },
  genreCount: { color: theme.muted, fontSize: 11 },
  trackRow: {
    alignItems: 'center',
    paddingVertical: 8,
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  meta: { flex: 1 },
  title: { color: theme.fg, fontSize: 14, fontWeight: '700' },
  artist: { color: theme.muted, fontSize: 12, marginTop: 2 },
  actionPill: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
