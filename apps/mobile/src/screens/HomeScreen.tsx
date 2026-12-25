import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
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
import { useAppTheme, type Theme } from '../theme';
import { Card, Chip, EmptyState, IconButton, PressableScale, Rail, SectionHeader, Skeleton } from '../ui';
import { ELEVATION, FONT, GUTTER, RADIUS, SPACE, TYPE, safeBottomInset, safeTopInset, typeStyle } from '../ui/tokens';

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
  /** Resolves false when the server refresh failed. */
  onRefresh?: () => Promise<boolean | void>;
  /** Present when signed in: the personal rails are read from the listener's history. */
  token?: string | null;
}

/**
 * THE one cover-art card. Every rail on this screen (continue, for you, recently
 * added, trending, smart playlists, new albums) renders through it, so the radius,
 * the cover ratio and the type scale can never drift apart again.
 *
 * Overlay rule — a card only gets extra decoration when it carries STATE:
 *   · `active`  → the track is playing: accent ring + accent title.
 *   · LIVE radio → its own inline dot + label (see the radio shelf).
 *   · The hero  → one inline "Featured" pill.
 * Nothing else gets a badge or an overlay.
 */
const RAIL_COVER = 148;
const ARTIST_COVER = 96;

function CoverCard({
  uri,
  title,
  subtitle,
  width = RAIL_COVER,
  circular = false,
  active = false,
  onPress,
  onSubtitlePress,
  subtitleAccessibilityLabel,
}: {
  uri?: string | null;
  title: string;
  subtitle?: string;
  width?: number;
  circular?: boolean;
  active?: boolean;
  onPress: () => void;
  onSubtitlePress?: () => void;
  subtitleAccessibilityLabel?: string;
}) {
  const { theme } = useAppTheme();
  const { alignStart } = useAppLang();
  const coverRadius = circular ? width / 2 : RADIUS.lg;
  const art = <CoverArt uri={uri} size={active ? width - 4 : width} radius={coverRadius} />;
  return (
    <PressableScale onPress={onPress} style={{ width, gap: SPACE.sm }} accessibilityLabel={title} accessibilityRole="button">
      {active ? (
        <View style={{ borderRadius: coverRadius, borderWidth: 2, borderColor: theme.accent, padding: 2 }}>{art}</View>
      ) : (
        art
      )}
      <Text numberOfLines={1} style={[typeStyle(TYPE.bodyStrong), { color: active ? theme.accent : theme.fg, textAlign: alignStart }]}>
        {title}
      </Text>
      {subtitle ? (
        onSubtitlePress ? (
          <PressableScale onPress={onSubtitlePress} accessibilityLabel={subtitleAccessibilityLabel ?? subtitle} accessibilityRole="button">
            <Text numberOfLines={1} style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
              {subtitle}
            </Text>
          </PressableScale>
        ) : (
          <Text numberOfLines={1} style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: alignStart }]}>
            {subtitle}
          </Text>
        )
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
}: HomeScreenProps) {
  const { lang, rowDir, alignStart: dynAlign, m, num, text } = useAppLang();
  // Yoga ignored percentage widths for these tiles, and guessing the card's inner
  // width from the window was off by a card padding (four per row degraded to
  // three). Measure the row itself and divide that.
  const [moodRowW, setMoodRowW] = useState(0);
  // `width: '48.5%'` is silently ignored inside the wrapping quick grid (four
  // cards ended up on one line, each with a postage-stamp cover), so the width is
  // measured from the container and halved explicitly.
  const [quickGridW, setQuickGridW] = useState(0);
  const quickCardW = quickGridW > 0 ? Math.floor((quickGridW - SPACE.sm) / 2) : undefined;
  const moodWidth = moodRowW > 0 ? Math.floor((moodRowW - 3 * SPACE.sm) / 4) : undefined;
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
  const [refreshFailed, setRefreshFailed] = useState(false);
  // The shelf reload replaces the `tracks` prop asynchronously; a ref lets the
  // refresh handler diff the list it started from against the list that arrived.
  const tracksRef = useRef<Track[]>(tracks);
  tracksRef.current = tracks;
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
      fetch(apiUrl(`/api/v1/artists?limit=12&sort=popular&${bust}`), { cache: 'no-store' })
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
    setRefreshFailed(false);
    const before = new Set(tracksRef.current.map((t) => t.id));
    const startedAt = new Date();
    try {
      const [refreshed] = await Promise.all([onRefresh?.(), loadHomeShelves()]);
      if (refreshed === false) {
        setRefreshFailed(true);
        setRefreshNote(m.refreshCatalogFailed);
        setTimeout(() => { setRefreshNote(''); setRefreshFailed(false); }, 3000);
        return;
      }
      // Wait one frame so the parent's new list has landed in `tracksRef`.
      await new Promise((r) => setTimeout(r, 400));
      const added = tracksRef.current.filter((t) => !before.has(t.id)).length;
      const time = startedAt.toLocaleTimeString(lang === 'fa' ? 'fa-IR' : undefined, {
        hour: '2-digit',
        minute: '2-digit',
      });
      // The old line appended `tracks.length` — the size of the page, not the
      // refresh — so it always claimed "(100 قطعه)" and read like a lie.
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
      // The real route is /ai/prompt-playlist (it returns { title, tracks });
      // /ai/mix was never registered, so this always 404'd.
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
      // Local fallback when the AI route is empty. A blind shuffle made every
      // mood sound identical ("the mix doesn't work"); prefer tracks whose genre
      // matches the mood, and only widen to the whole catalogue if too few do.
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
      if (picks.length === 4) break;
    }
    return picks;
  }, [tracks]);
  const shelfTracks = trending.length > 0 ? trending : tracks.slice(0, 10);
  const featuredTrack = shelfTracks.find((t) => Boolean(t.coverUrl)) ?? shelfTracks[0];

  const showMusic = filter === 'all' || filter === 'music';
  const showPlaylists = filter === 'all' || filter === 'playlists';
  const showAlbums = filter === 'all' || filter === 'albums';

  return (
    <View style={styles.scroll}>
      {/* Ambient wash: the accent bleeds down from the top so the cover art sits in
          a lit space rather than on a flat rectangle. Decorative, never tappable. */}
      <LinearGradient
        pointerEvents="none"
        colors={[theme.accentSoft, 'transparent']}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 320 }}
      />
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
          <View style={{ flexShrink: 1, alignItems: 'flex-start' }}>
            <Text style={[typeStyle(TYPE.title), { color: theme.fg, textAlign: dynAlign }]} numberOfLines={1}>{greeting}</Text>
            <Text style={[typeStyle(TYPE.caption), { color: theme.accent, fontFamily: FONT.semi, marginTop: SPACE.xxs, textAlign: dynAlign }]} numberOfLines={1}>{m.brand}</Text>
          </View>
          <PressableScale
            onPress={onToggleOffline}
            style={[styles.offlinePill, offline && styles.offlinePillOn]}
            accessibilityLabel={offline ? m.offline : m.online}
            accessibilityRole="button"
            accessibilityState={{ selected: offline }}
          >
            <View style={[styles.offlinePillInner, { flexDirection: rowDir }]}>
              <Ionicons
                name={offline ? 'cloud-offline-outline' : 'cloud-done-outline'}
                size={14}
                color={offline ? theme.accent : theme.muted}
              />
              <Text style={[typeStyle(TYPE.micro), { color: offline ? theme.accent : theme.muted }]}>
                {offline ? m.offline : m.online}
                {pendingCount > 0 ? ` (${num(pendingCount)})` : ''}
              </Text>
            </View>
          </PressableScale>
        </View>

        {refreshNote ? (
          <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 4, alignSelf: dynAlign === 'right' ? 'flex-end' : 'flex-start' }}>
            {refreshFailed ? null : <Ionicons name="checkmark-circle" size={14} color={theme.accent} />}
            <Text style={[typeStyle(TYPE.caption), { color: refreshFailed ? theme.danger : theme.accent, fontFamily: FONT.semi, textAlign: dynAlign }]}>
              {refreshNote}
            </Text>
          </View>
        ) : null}

        {/* Filter chips — the shared Chip, so selection reads the same here as everywhere */}
        {/* A short row of chips in a horizontal ScrollView is pinned to the LEFT by
            Android unless the content grows and is justified to the start edge — in
            an RTL app that is the right edge. */}
        {/* Four chips always fit. A horizontal ScrollView sizes its content to the
            children, so no justify/width trick can anchor them to the RTL start edge
            — Android pins the leftover space to the left. A plain row fixes it. */}
        {/* Column wrapper that right-aligns the row itself: `justifyContent` inside
            a row-reverse container is easy to invert, but a shrink-wrapped row pushed
            to `flex-end` of a column always lands on the RTL start edge. */}
        {/* Deterministic RTL chip row: plain LTR flex with the items rendered in
            reverse order and packed to `flex-end`. Both `row-reverse` + justify and
            any ScrollView anchoring kept placing them at the left edge on device. */}
        {/* The app's native layout is RTL, so `row` mirrors to row-reverse and
            `flex-start` is the RIGHT edge. The container stretches (verified by a
            debug fill spanning 43→1037px), so justify finally has free space to
            distribute; the earlier failures were percentage widths that Yoga
            ignored, leaving a shrink-wrapped row with nothing to justify. */}
        <View style={[styles.filterRow, { flexDirection: 'row', justifyContent: 'flex-start' }]}>
          {([
            { key: 'all', label: m.filterAll },
            { key: 'music', label: m.filterMusic },
            { key: 'albums', label: m.filterAlbums },
            { key: 'playlists', label: m.filterPlaylists },
          ] as const).map((pill) => (
            <Chip key={pill.key} label={pill.label} active={filter === pill.key} onPress={() => setFilter(pill.key)} />
          ))}
        </View>

        {/* Featured hero — full-bleed artwork with a scrim. The old version placed a
            fixed 112px square on a padded gradient: in the light theme the gradient's
            sharp corners and the oversized cover read as "the background is smaller
            than the picture". */}
        {filter === 'all' && featuredTrack && (
          <PressableScale
            onPress={() => onPlayTrack(featuredTrack, shelfTracks)}
            accessibilityLabel={`${featuredTrack.title} — ${featuredTrack.artistName}`}
          >
            <View style={styles.heroCard}>
              {featuredTrack.coverUrl ? (
                <Image
                  source={{ uri: absoluteUrl(featuredTrack.coverUrl) }}
                  style={styles.heroArt}
                  resizeMode="cover"
                />
              ) : (
                <LinearGradient
                  colors={[theme.accentSoft, theme.surfaceElevated]}
                  style={StyleSheet.absoluteFill}
                />
              )}
              {/* Always dark: tieing the scrim to theme.bg turned this card into a
                  washed white panel in the light theme, where the artwork's top was
                  cut by the 176px height and the text lost contrast. */}
              <LinearGradient
                colors={['rgba(0,0,0,0.10)', 'rgba(0,0,0,0.62)', 'rgba(0,0,0,0.90)']}
                locations={[0, 0.5, 1]}
                style={StyleSheet.absoluteFill}
              />
              <View style={[styles.heroBody, { flexDirection: rowDir }]}>
                <View style={{ flex: 1, minWidth: 0, gap: SPACE.xs, alignItems: 'flex-start' }}>
                  <View style={[styles.heroBadge, { flexDirection: rowDir, backgroundColor: 'rgba(0,0,0,0.38)' }]}>
                    <Ionicons name="sparkles" size={12} color={theme.onAccent} />
                    <Text style={[typeStyle(TYPE.micro), { color: theme.onOverlay, fontFamily: FONT.bold }]}>
                      {m.featuredPick}
                    </Text>
                  </View>
                  <Text numberOfLines={2} style={[typeStyle(TYPE.heading), { color: theme.onOverlay, textAlign: dynAlign }]}>
                    {text(featuredTrack.title)}
                  </Text>
                  <Text numberOfLines={1} style={[typeStyle(TYPE.caption), { color: theme.onOverlay, opacity: 0.8, textAlign: dynAlign }]}>
                    {text(featuredTrack.artistName)}
                  </Text>
                </View>
                <View style={[styles.heroPlayBtn, { backgroundColor: theme.accent }]}>
                  <Ionicons name="play" size={24} color={theme.onAccent} />
                </View>
              </View>
            </View>
          </PressableScale>
        )}

        {/* Loading Skeletons on cold catalog load */}
        {tracks.length === 0 && trending.length === 0 && (
          <View style={{ gap: SPACE.md }}>
            <Skeleton height={112} radius={RADIUS.lg} />
            <View style={{ flexDirection: rowDir, gap: SPACE.sm }}>
              <View style={{ flex: 1 }}><Skeleton height={64} radius={RADIUS.md} /></View>
              <View style={{ flex: 1 }}><Skeleton height={64} radius={RADIUS.md} /></View>
            </View>
            <EmptyState
              icon="musical-notes-outline"
              title={m.loadingCatalog}
              hint={m.loadingCatalogHint}
              action={m.refreshAction}
              onAction={() => { void handleRefresh(); }}
            />
          </View>
        )}

        {/* Continue Listening */}
        {showMusic && recentHistory[0] && (
          <Card
            padded={false}
            onPress={() => onPlayTrack(recentHistory[0]!, recentHistory)}
            elevation="raised"
            style={[styles.continueCard, recentHistory[0].id === currentTrackId && styles.continueCardActive]}
          >
            <View style={[styles.continueInner, { flexDirection: rowDir }]}>
              <CoverArt uri={absoluteUrl(recentHistory[0].coverUrl)} size={56} radius={RADIUS.md} />
              {/* Logical start: in RTL the text block must hug the right edge, or a
                  Latin title renders at the opposite side of its Persian siblings. */}
              <View style={{ flex: 1, minWidth: 0, alignItems: dynAlign === 'right' ? 'flex-end' : 'flex-start', gap: SPACE.xxs }}>
                <Text style={[typeStyle(TYPE.micro), { color: theme.accent, fontFamily: FONT.bold }]}>
                  {m.continueListening}
                </Text>
                <Text numberOfLines={1} style={[typeStyle(TYPE.bodyStrong), { color: recentHistory[0].id === currentTrackId ? theme.accent : theme.fg, textAlign: dynAlign }]}>
                  {text(recentHistory[0].title)}
                </Text>
                <Text numberOfLines={1} style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: dynAlign }]}>
                  {text(recentHistory[0].artistName)}
                </Text>
              </View>
              <IconButton
                name="play-circle"
                size={48}
                iconSize={32}
                tone="ghost"
                accessibilityLabel={m.continuePlaying}
                onPress={() => onPlayTrack(recentHistory[0]!, recentHistory)}
              />
            </View>
          </Card>
        )}

        {/* Quick picks: one compact card per album */}
        {showMusic && quickPicks.length > 0 && (
          <View
            style={[styles.quickGrid, { flexDirection: rowDir }]}
            onLayout={({ nativeEvent }) => {
              const w = Math.round(nativeEvent.layout.width);
              if (w > 0 && w !== quickGridW) setQuickGridW(w);
            }}
          >
            {quickPicks.map((t) => (
              <Card
                key={t.id}
                padded={false}
                onPress={() => onPlayTrack(t, tracks)}
                style={[styles.quickCard, quickCardW ? { width: quickCardW } : null]}
              >
                <View style={[styles.quickInner, { flexDirection: rowDir }]}>
                  <CoverArt uri={absoluteUrl(t.coverUrl)} size={54} radius={RADIUS.md} />
                  <Text numberOfLines={2} style={[typeStyle(TYPE.bodyStrong), { flex: 1, color: t.id === currentTrackId ? theme.accent : theme.fg, textAlign: dynAlign === 'right' ? 'right' : 'left' }]}>
                    {text(t.title)}
                  </Text>
                </View>
              </Card>
            ))}
          </View>
        )}

        {/* AI Mix Studio — a tool, not a hero, so it stays on a quiet raised surface */}
        {showPlaylists && (
          <Card elevation="none" style={styles.aiCard}>
            <View style={[styles.aiHeader, { flexDirection: rowDir }]}>
              <View style={[styles.aiTitleRow, { flexDirection: rowDir }]}>
                <Ionicons name="sparkles" size={18} color={theme.accent} />
                <Text style={[typeStyle(TYPE.heading), { color: theme.fg }]}>{m.aiMixTitle}</Text>
              </View>
              {aiBusy && <ActivityIndicator size="small" color={theme.accent} />}
            </View>
            {/* Spacer exactly as wide as the sparkle+gap, so the sentence starts on
                the same vertical line as the title text (paddingEnd on the Text was
                ignored by this RN build). */}
            <View style={{ flexDirection: rowDir, alignItems: 'center' }}>
              {lang === 'fa' ? <View style={{ width: 26 }} /> : null}
              <Text
                style={[
                  typeStyle(TYPE.caption),
                  { color: theme.muted, flex: 1, textAlign: lang === 'fa' ? 'right' : 'left' },
                ]}
              >
                {m.aiMixSub}
              </Text>
            </View>

            <View
              style={[styles.moodRow, { flexDirection: rowDir }]}
              onLayout={({ nativeEvent }) => {
                const w = Math.round(nativeEvent.layout.width);
                if (w > 0 && w !== moodRowW) setMoodRowW(w);
              }}
            >
              {([
                { key: 'workout', label: m.moodGym, icon: 'barbell-outline' as const, prompt: 'workout gym energy', genres: ['rap', 'hip hop', 'pop', 'electronic'] },
                { key: 'calm', label: m.moodChill, icon: 'leaf-outline' as const, prompt: 'chill relax calm', genres: ['ambient', 'chill', 'jazz', 'lo-fi', 'acoustic'] },
                { key: 'drive', label: m.moodDrive, icon: 'car-sport-outline' as const, prompt: 'drive road trip', genres: ['rock', 'pop', 'electronic'] },
                { key: 'party', label: m.moodParty, icon: 'sparkles-outline' as const, prompt: 'party dance hits', genres: ['dance', 'electronic', 'pop', 'hip hop'] },
                { key: 'cafe', label: m.moodCafe, icon: 'cafe-outline' as const, prompt: 'cafe acoustic morning', genres: ['acoustic', 'jazz', 'lo-fi', 'folk'] },
                { key: 'rain', label: m.moodRain, icon: 'rainy-outline' as const, prompt: 'rainy night melancholy', genres: ['ambient', 'sad', 'persian traditional', 'folk'] },
                { key: 'sleep', label: m.moodSleep, icon: 'moon-outline' as const, prompt: 'sleep calm night', genres: ['ambient', 'classical', 'piano'] },
                { key: 'focus', label: m.moodFocus, icon: 'headset-outline' as const, prompt: 'focus study instrumental', genres: ['instrumental', 'classical', 'electronic', 'piano'] },
              ] as const).map((mood) => {
                const active = activeMood === mood.label;
                return (
                  <PressableScale
                    key={mood.label}
                    onPress={() => void playAiMood(mood.label, mood.prompt, mood.genres, mood.key)}
                    accessibilityRole="button"
                    accessibilityLabel={mood.label}
                    accessibilityState={{ selected: active }}
                    style={[
                      styles.moodTile,
                      moodWidth ? { width: moodWidth } : null,
                      active && styles.moodTileActive,
                    ]}
                  >
                    <Ionicons
                      name={mood.icon}
                      size={32}
                      color={active ? theme.accent : theme.fg}
                    />
                    <Text
                      numberOfLines={1}
                      style={[styles.moodTileLabel, { color: active ? theme.accent : theme.fg }]}
                    >
                      {mood.label}
                    </Text>
                  </PressableScale>
                );
              })}
            </View>
            {aiStatus ? (
              <Text style={[typeStyle(TYPE.caption), { color: theme.accent, fontFamily: FONT.semi, textAlign: dynAlign, marginTop: SPACE.xs }]}>
                {aiStatus}
              </Text>
            ) : null}
          </Card>
        )}

        {/* 24/7 Live Radio — the one shelf that carries the LIVE state overlay */}
        {showPlaylists && radioStations.length > 0 && (
          <View style={styles.section}>
            <SectionHeader
              title={m.liveRadioTitle}
              icon="radio-outline"
            />
            <Rail>
              {radioStations.map((st) => (
                <PressableScale
                  key={st.slug}
                  onPress={() => {
                    if (st.currentTrack && st.queue.length > 0) {
                      onPlayTrack(st.currentTrack, st.queue);
                    } else if (st.queue.length > 0) {
                      onPlayQueue(st.queue);
                    }
                  }}
                  style={styles.radioCard}
                  accessibilityLabel={lang === 'fa' ? st.nameFa : st.nameEn}
                >
                  <View style={{ width: RAIL_COVER, minWidth: RAIL_COVER, gap: SPACE.sm }}>
                    <View style={[styles.radioTop, { flexDirection: rowDir }]}>
                      <View style={[styles.livePill, { flexDirection: rowDir }]}>
                        <View style={styles.liveDot} />
                        <Text style={[typeStyle(TYPE.micro), { color: theme.danger, fontFamily: FONT.bold }]}>LIVE</Text>
                        <EqualizerBars playing bars={5} size={11} color={theme.accentText} />
                      </View>
                      <Ionicons name="radio" size={16} color={st.color} />
                    </View>
                    <Text numberOfLines={1} style={[typeStyle(TYPE.bodyStrong), { color: theme.fg, textAlign: dynAlign }]}>
                      {lang === 'fa' ? st.nameFa : st.nameEn}
                    </Text>
                    <Text numberOfLines={1} style={[typeStyle(TYPE.caption), { color: theme.muted, textAlign: dynAlign }]}>
                      {st.currentTrack ? text(st.currentTrack.title) : (lang === 'fa' ? st.subtitleFa : st.subtitleEn)}
                    </Text>
                  </View>
                </PressableScale>
              ))}
            </Rail>
          </View>
        )}

        {/* Personal rails — the listener's own history, before anything editorial */}
        {showMusic && continueRails.length > 0 && (
          <View style={styles.section}>
            <SectionHeader
              title={m.pickUpWhereLeft}
              icon="play-circle-outline"
            />
            <Rail>
              {continueRails.map((t) => (
                <CoverCard
                  key={`cont-${t.id}`}
                  uri={absoluteUrl(t.coverUrl)}
                  title={text(t.title)}
                  subtitle={text(t.artistName)}
                  active={t.id === currentTrackId}
                  onPress={() => onPlayTrack(t, continueRails)}
                />
              ))}
            </Rail>
          </View>
        )}

        {showMusic && forYou.length > 0 && (
          <View style={styles.section}>
            <SectionHeader title={m.forYou} icon="sparkles" />
            <Rail>
              {forYou.map((t) => (
                <CoverCard
                  key={`foryou-${t.id}`}
                  uri={absoluteUrl(t.coverUrl)}
                  title={text(t.title)}
                  subtitle={text(t.artistName)}
                  active={t.id === currentTrackId}
                  onPress={() => onPlayTrack(t, forYou)}
                />
              ))}
            </Rail>
          </View>
        )}

        {/* Freshly Added */}
        {showMusic && tracks.length > 0 && (
          <View style={styles.section}>
            <SectionHeader
              title={m.recentlyAdded}
              icon="sparkles-outline"
            />
            <Rail>
              {tracks.slice(0, 14).map((t) => (
                <CoverCard
                  key={`fresh-${t.id}`}
                  uri={absoluteUrl(t.coverUrl)}
                  title={text(t.title)}
                  subtitle={text(t.artistName)}
                  active={t.id === currentTrackId}
                  onPress={() => onPlayTrack(t, tracks)}
                  onSubtitlePress={() => onOpenArtist?.(t.artistName, t.artistId)}
                  subtitleAccessibilityLabel={text(t.artistName)}
                />
              ))}
            </Rail>
          </View>
        )}

        {/* Trending */}
        {showMusic && shelfTracks.length > 0 && (
          <View style={styles.section}>
            <SectionHeader title={m.trendingWeek} icon="flame-outline" />
            <Rail>
              {shelfTracks.map((t) => (
                <CoverCard
                  key={t.id}
                  uri={absoluteUrl(t.coverUrl)}
                  title={text(t.title)}
                  subtitle={text(t.artistName)}
                  onPress={() => onPlayTrack(t, shelfTracks)}
                  onSubtitlePress={() => onOpenArtist?.(t.artistName, t.artistId)}
                  subtitleAccessibilityLabel={text(t.artistName)}
                />
              ))}
            </Rail>
          </View>
        )}

        {/* Smart Playlists */}
        {showPlaylists && smartPlaylists.length > 0 && (
          <View style={styles.section}>
            <SectionHeader title={m.smartPlaylists} icon="sparkles-outline" />
            <Rail>
              {smartPlaylists.map((pl) => (
                <CoverCard
                  key={pl.id}
                  uri={pl.coverUrl ? absoluteUrl(pl.coverUrl) : undefined}
                  title={text(pl.title)}
                  subtitle={pl._count?.items ? `${num(pl._count.items)} ${m.tracksUnit}` : m.smartMixFallback}
                  onPress={() => onOpenPlaylist?.(pl.id, pl.title)}
                />
              ))}
            </Rail>
          </View>
        )}

        {/* New Albums */}
        {showAlbums && newAlbums.length > 0 && (
          <View style={styles.section}>
            <SectionHeader title={m.newAlbums} icon="disc-outline" />
            <Rail>
              {newAlbums.map((alb) => (
                <CoverCard
                  key={`${alb.artistName}-${alb.albumTitle}`}
                  uri={alb.coverUrl ? absoluteUrl(alb.coverUrl) : undefined}
                  title={text(alb.albumTitle)}
                  subtitle={`${text(alb.artistName)} · ${num(alb.trackCount)} ${m.tracksUnit}`}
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
            </Rail>
          </View>
        )}

        {/* Popular Artists — the one circular shelf */}
        {showMusic && artists.length > 0 && (
          <View style={styles.section}>
            <SectionHeader title={m.popularArtists} icon="people-outline" />
            <Rail gap={SPACE.lg}>
              {artists.map((a) => (
                <CoverCard
                  key={a.id}
                  uri={a.avatarUrl ? absoluteUrl(a.avatarUrl) : undefined}
                  title={text(a.name)}
                  width={ARTIST_COVER}
                  circular
                  onPress={() => onOpenArtist?.(a.name, a.id)}
                />
              ))}
            </Rail>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const createStyles = (theme: Theme, _rowDir: 'row' | 'row-reverse') => StyleSheet.create({
  scroll: { flex: 1 },
  // The mini player floats over this list and the tab bar sits under it, so the
  // content reserves both layers' height plus a breathing gap — the last card is
  // never clipped under the player.
  content: {
    paddingHorizontal: GUTTER,
    // The app bar used to start under the status bar: on a notched/dynamic-island
    // device the offline pill touched the clock. Respect the real inset.
    paddingTop: safeTopInset(SPACE.sm),
    paddingBottom: safeBottomInset(148),
    gap: SPACE.xl,
  },
  topBar: {
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACE.sm,
  },
  offlinePill: {
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  offlinePillOn: {
    borderColor: theme.accent,
    backgroundColor: theme.accentSoft,
  },
  offlinePillInner: {
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: SPACE.md,
    minHeight: 48,
    paddingVertical: SPACE.xs,
  },
  heroCard: {
    minHeight: 176,
    justifyContent: 'flex-end',
    borderRadius: RADIUS.lg,
    overflow: 'hidden',
    backgroundColor: theme.surfaceElevated,
    ...ELEVATION.raised,
  },
  heroArt: {
    ...StyleSheet.absoluteFillObject,
    borderRadius: RADIUS.lg,
  },
  heroBody: {
    alignItems: 'center',
    gap: SPACE.md,
    padding: SPACE.lg,
  },
  heroBadge: {
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: SPACE.sm,
    paddingVertical: 3,
    borderRadius: RADIUS.pill,
  },
  heroPlayBtn: {
    width: 56,
    height: 56,
    borderRadius: RADIUS.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterRow: { gap: SPACE.sm, paddingVertical: SPACE.xxs },
  continueCard: {
    borderRadius: RADIUS.lg,
  },
  continueCardActive: {
    borderColor: theme.accent,
    backgroundColor: theme.accentSoft,
  },
  continueInner: {
    alignItems: 'center',
    gap: SPACE.md,
    padding: SPACE.sm,
  },
  quickGrid: {
    flexWrap: 'wrap',
    gap: SPACE.sm,
  },
  quickCard: {
    width: '48.5%',
    borderRadius: RADIUS.lg,
  },
  quickInner: {
    alignItems: 'center',
    gap: SPACE.sm,
    padding: SPACE.sm,
  },
  aiCard: {
    backgroundColor: theme.surfaceElevated,
    borderRadius: RADIUS.lg,
    gap: SPACE.sm,
  },
  aiHeader: {
    justifyContent: 'flex-start',
    alignItems: 'center',
  },
  aiTitleRow: {
    alignItems: 'center',
    gap: SPACE.sm,
    // Fixed left-to-right: with `rowDir` the sparkle sat at the right edge and
    // pushed the title 26dp inward, so it never lined up with the subtitle below
    // it (measured right edges 926 vs 995). The icon now trails on the left and
    // both lines share the same right edge.
    flexDirection: 'row',
  },
  moodRow: {
    flexWrap: 'wrap',
    gap: SPACE.sm,
    marginTop: SPACE.sm,
    justifyContent: 'space-between',
  },
  moodTile: {
    // Width comes from the measured row (see `moodWidth`); this is only the
    // fallback for the first frame before onLayout reports.
    width: '22%',
    flexGrow: 0,
    minHeight: 76,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACE.xs,
    paddingVertical: SPACE.sm,
    paddingHorizontal: SPACE.xs,
    borderRadius: RADIUS.md,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  moodTileActive: {
    backgroundColor: theme.accentSoft,
    borderColor: theme.accent,
  },
  moodTileLabel: {
    ...typeStyle(TYPE.caption),
    fontFamily: FONT.semi,
  },
  section: { gap: SPACE.md },
  radioCard: {
    borderRadius: RADIUS.lg,
    backgroundColor: theme.surfaceElevated,
    borderWidth: 1,
    borderColor: theme.accentSoft,
    padding: SPACE.sm,
    gap: SPACE.xs,
  },
  radioTop: {
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  livePill: {
    alignItems: 'center',
    gap: 5,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: theme.danger,
  },
});
