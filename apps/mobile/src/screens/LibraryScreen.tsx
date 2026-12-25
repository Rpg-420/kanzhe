import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '../ui/Icon';
import { LinearGradient } from 'expo-linear-gradient';
import type { EngineTrack, Track } from '@kanzhe/core';
import { absoluteUrl, apiUrl } from '../config';
import { CoverArt } from '../CoverArt';
import {
  deleteDirectDownload,
  listDirectDownloads,
  shareDirectDownload,
  type DirectDownloadEntry,
} from '../direct-downloads';
import { useAppLang } from '../i18n';
import { OfflinePanel } from '../OfflinePanel';
import { getAppSettings } from '../settings-store';
import { TOUCH_TARGET, useAppTheme, type Theme } from '../theme';
import {
  Badge,
  EmptyState,
  PressableScale,
  Skeleton,
  typeStyle,
} from '../ui';
import { FONT, GUTTER, RADIUS, SPACE, TYPE, safeTopInset } from '../ui/tokens';
import type { LocalPin, Playlist } from '../types';
import type { QueuedAction, ReplayConflict } from '../../offline-actions';

export type LibrarySubTab = 'playlists' | 'albums' | 'likes' | 'offline' | 'downloads' | 'queue';

type LibraryAlbum = { albumTitle: string; artistName: string; coverUrl: string | null; trackCount: number };

type LibraryRow =
  | { kind: 'albumRow'; key: string; albums: LibraryAlbum[] }
  | { kind: 'playlist'; key: string; playlist: Playlist }
  | { kind: 'liked'; key: string; track: Track }
  | { kind: 'pin'; key: string; track: Track }
  | { kind: 'download'; key: string; file: DirectDownloadEntry }
  | { kind: 'queue'; key: string; item: EngineTrack; index: number };

const RowSeparator = () => <View style={{ height: SPACE.sm }} />;

export interface LibraryScreenProps {
  playlists: Playlist[];
  /** Server-built public rails (charts, genres, moods). */
  curated?: Array<{ id: string; title: string; coverUrl: string | null; trackCount: number }>;
  likedIds: string[];
  likedSnapshot?: Track[];
  tracks: Track[];
  pins: LocalPin[];
  queue: EngineTrack[];
  queueIndex: number;
  trackById: Map<string, Track>;
  pending: QueuedAction[];
  conflicts: ReplayConflict[];
  deferredCount: number;
  onPlayPlaylist: (playlist: Playlist) => void;
  onPlayTrack: (track: Track, list?: Track[]) => void;
  onQueueTrack?: (track: Track) => void;
  onPlayQueueIndex: (index: number) => void;
  onTogglePin: (track: Track) => void;
  onReplayDeferred: () => void;
  onRetryConflict: (id: string) => void;
  onServerWins: (id: string) => void;
  onLocalWins: (id: string) => void;
  onDismissConflict: (id: string) => void;
  onDismissAll: () => void;
  /** Opens the album sheet; the archive groups by album title. */
  onOpenAlbum?: (artistName: string, albumTitle: string) => void;
  onCreateBlend?: (targetUser: string) => void;
  onCreatePlaylist?: (name: string) => Promise<boolean>;
  onImportPlaylistUrl?: (url: string) => Promise<boolean>;
  onDownloadPlaylist?: (playlist: Playlist) => void;
}

/** Editorial Utility shared vocabulary for this screen (48px art, hairline rows). */
const ART = 48;
const createStyles = (theme: Theme) =>
  StyleSheet.create({
    scroll: { flex: 1, backgroundColor: theme.bg },
    content: {
      paddingHorizontal: GUTTER,
      paddingTop: safeTopInset(SPACE.md),
      paddingBottom: SPACE.xxl,
    },
    header: { gap: SPACE.md, marginBottom: SPACE.md },
    wash: { position: 'absolute', top: 0, left: 0, right: 0, height: 220 },
    titleRow: { alignItems: 'center', gap: SPACE.sm },
    heading: { color: theme.fg, fontSize: 20, fontFamily: FONT.black, lineHeight: 26 },
    headingSub: { color: theme.muted, fontSize: 11, fontFamily: FONT.regular, marginTop: 1 },
    libTabs: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      padding: 4,
      borderRadius: 13,
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: theme.border,
    },
    libTab: {
      minHeight: 36,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: 12,
      borderRadius: 10,
    },
    libTabText: {
      fontSize: 11.5,
      fontFamily: FONT.semi,
    },
    listCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      minHeight: 60,
      paddingVertical: 8,
      paddingHorizontal: 10,
      borderRadius: 13,
      backgroundColor: theme.card,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
    },
    filterBar: { gap: SPACE.xs },
    filterHint: { ...typeStyle(TYPE.caption), color: theme.muted },
    offlineBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACE.sm,
      backgroundColor: theme.accentSoft,
      padding: SPACE.sm,
      borderRadius: RADIUS.sm,
    },
    offlineText: { ...typeStyle(TYPE.micro), color: theme.accent },
    group: { gap: SPACE.sm },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: SPACE.md,
      minHeight: TOUCH_TARGET,
      paddingVertical: SPACE.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border,
    },
    rowBox: {
      borderRadius: RADIUS.md,
      backgroundColor: theme.card,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      padding: SPACE.sm,
    },
    rowActive: {
      backgroundColor: theme.surfaceElevated,
      borderColor: theme.accent,
    },
    artFallback: {
      width: ART,
      height: ART,
      borderRadius: RADIUS.sm,
      backgroundColor: theme.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    rowBody: { flex: 1, minWidth: 0, gap: SPACE.xxs },
    rowTitle: { ...typeStyle(TYPE.bodyStrong), color: theme.fg },
    rowSub: { ...typeStyle(TYPE.caption), color: theme.muted },
    rowMeta: { ...typeStyle(TYPE.mono), color: theme.muted },
    actionBtn: {
      width: 44,
      height: 44,
      borderRadius: RADIUS.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    albumGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACE.sm },
    albumTile: { gap: SPACE.xs },
    albumTitle: { ...typeStyle(TYPE.bodyStrong), color: theme.fg },
    albumMeta: { ...typeStyle(TYPE.caption), color: theme.muted },
    field: {
      flex: 1,
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: RADIUS.sm,
      paddingHorizontal: SPACE.md,
      paddingVertical: SPACE.sm,
      color: theme.fg,
      ...typeStyle(TYPE.body),
    },
    accentBtn: {
      minHeight: TOUCH_TARGET,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.accent,
      borderRadius: RADIUS.sm,
      paddingHorizontal: SPACE.lg,
      paddingVertical: SPACE.sm,
    },
    accentBtnText: { ...typeStyle(TYPE.bodyStrong), color: theme.onAccent },
    outlineAccentBtn: {
      minHeight: TOUCH_TARGET,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: theme.accent,
      borderRadius: RADIUS.sm,
      paddingHorizontal: SPACE.md,
      paddingVertical: SPACE.sm,
    },
    outlineAccentText: { ...typeStyle(TYPE.bodyStrong), color: theme.accent },
    outlineDangerBtn: {
      minHeight: 40,
      justifyContent: 'center',
      alignItems: 'center',
      borderRadius: RADIUS.pill,
      borderWidth: 1,
      borderColor: theme.danger,
      paddingHorizontal: SPACE.md,
      paddingVertical: SPACE.xs,
    },
    outlineDangerText: { ...typeStyle(TYPE.micro), color: theme.danger },
    metaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: SPACE.sm,
    },
    collage: {
      width: ART,
      height: ART,
      borderRadius: RADIUS.sm,
      overflow: 'hidden',
      flexDirection: 'row',
      flexWrap: 'wrap',
    },
    queueNow: { width: ART, alignItems: 'center' },
  });

export function LibraryScreen({
  playlists,
  curated,
  onOpenAlbum,
  likedIds,
  likedSnapshot,
  tracks,
  pins,
  queue,
  queueIndex,
  trackById,
  pending,
  conflicts,
  deferredCount,
  onPlayPlaylist,
  onPlayTrack,
  onQueueTrack,
  onPlayQueueIndex,
  onTogglePin,
  onReplayDeferred,
  onRetryConflict,
  onServerWins,
  onLocalWins,
  onDismissConflict,
  onDismissAll,
  onCreateBlend,
  onCreatePlaylist,
  onImportPlaylistUrl,
  onDownloadPlaylist,
}: LibraryScreenProps) {
  const { lang, rowDir, alignStart, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [sub, setSub] = useState<LibrarySubTab>('playlists');
  /** Album shelf: the API groups tracks by album title, so this is the whole archive. */
  const [albums, setAlbums] = useState<LibraryAlbum[]>([]);
  /** Server-side count: the page holds 60, the archive holds hundreds. */
  const [albumTotal, setAlbumTotal] = useState(0);
  const [albumsLoading, setAlbumsLoading] = useState(false);
  const [albumsLoadingMore, setAlbumsLoadingMore] = useState(false);
  const [albumBusyKey, setAlbumBusyKey] = useState<string | null>(null);
  const { width: winWidth } = useWindowDimensions();
  const albumTile = Math.floor((winWidth - GUTTER * 2 - SPACE.md) / 2);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [blendTarget, setBlendTarget] = useState('');
  const [showBlendInput, setShowBlendInput] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importingUrl, setImportingUrl] = useState(false);
  const [directFiles, setDirectFiles] = useState<DirectDownloadEntry[]>([]);
  // O(1) membership instead of `likedIds.includes` per row on every render.
  const likedSet = useMemo(() => new Set(likedIds), [likedIds]);
  const likedTracks = useMemo(() => {
    // Prefer the account likes snapshot so a cold offline library does not depend
    // on the catalogue page having loaded; merge catalogue rows for older ids.
    const seen = new Set<string>();
    const out: Track[] = [];
    for (const t of [...(likedSnapshot ?? []), ...tracks]) {
      if (!likedSet.has(t.id) || seen.has(t.id)) continue;
      seen.add(t.id);
      out.push(t);
    }
    return out;
  }, [likedSnapshot, tracks, likedSet]);
  const pinIds = useMemo(() => new Set(pins.map((p) => p.id)), [pins]);
  // A download exists on the device whether or not its row is on the catalogue
  // page this screen happened to load; filtering the page hid pinned tracks that
  // were scrolled past the window. Build the row from the pin itself.
  const pinnedTracks = pins.map((pin) => {
    const known = trackById.get(pin.id);
    if (known) return { ...known, streamUrl: pin.uri };
    return {
      id: pin.id,
      slug: pin.id,
      title: pin.title,
      artistName: '',
      coverUrl: '',
      streamUrl: pin.uri,
      duration: 0,
      qualityBitrate: 0,
      source: 'LOCAL' as const,
      hasMeasuredStream: true,
    } as unknown as Track;
  });

  // Loaded once on mount so the subtab can show a real count instead of "(0)"
  // until someone opens it.
  useEffect(() => {
    let active = true;
    setAlbumsLoading(true);
    void fetch(apiUrl('/api/v1/albums?limit=100'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: {
        albums?: Array<{ albumTitle: string; artistName: string; coverUrl: string | null; trackCount: number }>;
        total?: number;
      } | null) => {
        if (!active) return;
        if (Array.isArray(d?.albums)) setAlbums(d.albums);
        if (typeof d?.total === 'number') setAlbumTotal(d.total);
      })
      .catch(() => {})
      .finally(() => { if (active) setAlbumsLoading(false); });
    return () => { active = false; };
  }, []);

  // Count the saved files up front. Waiting for the subtab to be opened left the
  // badge at "0" right after a download, which read as "the download failed".
  useEffect(() => {
    void listDirectDownloads().then(setDirectFiles);
  }, []);

  useEffect(() => {
    if (sub === 'downloads') {
      void listDirectDownloads().then(setDirectFiles);
    }
    if (sub === 'albums' && albums.length === 0) {
      setAlbumsLoading(true);
      void fetch(apiUrl('/api/v1/albums?limit=100'))
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { albums?: Array<{ albumTitle: string; artistName: string; coverUrl: string | null; trackCount: number }> } | null) => {
          if (Array.isArray(d?.albums)) setAlbums(d.albums);
        })
        .catch(() => {})
        .finally(() => setAlbumsLoading(false));
    }
  }, [sub, albums.length]);

  async function fetchAlbumTracks(a: LibraryAlbum): Promise<Track[]> {
    try {
      const qs = new URLSearchParams({ title: a.albumTitle, artist: a.artistName });
      const res = await fetch(apiUrl(`/api/v1/albums/detail?${qs.toString()}`));
      if (!res.ok) return [];
      const d = (await res.json()) as { tracks?: Track[] };
      return Array.isArray(d.tracks) ? d.tracks : [];
    } catch { return []; }
  }

  async function playAlbum(a: LibraryAlbum) {
    const key = `${a.artistName}|${a.albumTitle}`;
    if (albumBusyKey) return;
    setAlbumBusyKey(key);
    const list = await fetchAlbumTracks(a);
    setAlbumBusyKey(null);
    if (list.length > 0) onPlayTrack(list[0]!, list);
  }

  async function queueAlbum(a: LibraryAlbum) {
    const key = `${a.artistName}|${a.albumTitle}`;
    if (albumBusyKey || !onQueueTrack) return;
    setAlbumBusyKey(key);
    const list = await fetchAlbumTracks(a);
    setAlbumBusyKey(null);
    for (const track of list) onQueueTrack(track);
  }

  async function loadMoreAlbums() {
    if (albumsLoadingMore || albums.length >= albumTotal) return;
    setAlbumsLoadingMore(true);
    try {
      const res = await fetch(apiUrl(`/api/v1/albums?limit=100&offset=${albums.length}`));
      const d = (await res.json().catch(() => ({}))) as {
        albums?: LibraryAlbum[];
        total?: number;
      };
      if (Array.isArray(d.albums) && d.albums.length > 0) {
        setAlbums((prev) => {
          const seen = new Set(prev.map((a) => `${a.albumTitle}\u0000${a.artistName}`));
          return [...prev, ...d.albums!.filter((a) => !seen.has(`${a.albumTitle}\u0000${a.artistName}`))];
        });
      }
      if (typeof d.total === 'number') setAlbumTotal(d.total);
    } catch { /* keep the loaded page */ } finally {
      setAlbumsLoadingMore(false);
    }
  }

  const libTabs: Array<{ key: LibrarySubTab; label: string }> = [
    { key: 'likes', label: lang === 'fa' ? 'ذخیره‌شده‌ها' : 'Saved' },
    { key: 'albums', label: lang === 'fa' ? 'آلبوم‌ها' : 'Albums' },
    { key: 'playlists', label: lang === 'fa' ? 'پلی‌لیست‌ها' : 'Playlists' },
    { key: 'offline', label: lang === 'fa' ? 'آفلاین' : 'Offline' },
    { key: 'downloads', label: lang === 'fa' ? 'دانلودها' : 'Downloads' },
    { key: 'queue', label: lang === 'fa' ? 'صف پخش' : 'Queue' },
  ];

  const offlineOnly = getAppSettings().offlineOnly;

  const rows: LibraryRow[] = [];
  if (sub === 'albums') {
    if (!albumsLoading) {
      for (let i = 0; i < albums.length; i += 2) {
        rows.push({ kind: 'albumRow', key: `albums-${i}`, albums: albums.slice(i, i + 2) });
      }
    }
  } else if (sub === 'playlists') {
    for (const p of playlists) rows.push({ kind: 'playlist', key: p.id, playlist: p });
  } else if (sub === 'likes') {
    for (const t of likedTracks) rows.push({ kind: 'liked', key: t.id, track: t });
  } else if (sub === 'offline') {
    for (const t of pinnedTracks) rows.push({ kind: 'pin', key: t.id, track: t });
  } else if (sub === 'downloads') {
    for (const f of directFiles) rows.push({ kind: 'download', key: f.uri, file: f });
  } else if (sub === 'queue') {
    for (let idx = 0; idx < queue.length; idx += 1) {
      rows.push({ kind: 'queue', key: `${queue[idx]!.id}-${idx}`, item: queue[idx]!, index: idx });
    }
  }

  const hasHeaderControls =
    (sub === 'playlists' && (
      Boolean(onCreatePlaylist) || Boolean(onImportPlaylistUrl) || Boolean(onCreateBlend) || (curated?.length ?? 0) > 0
    )) ||
    (sub === 'offline' && (pending.length > 0 || conflicts.length > 0 || deferredCount > 0)) ||
    (sub === 'downloads' && directFiles.length > 0);

  const renderItem = ({ item }: { item: LibraryRow }) => {
    switch (item.kind) {
      case 'albumRow':
        return (
          <View style={[styles.albumGrid, { flexDirection: rowDir }]}>
            {item.albums.map((a) => (
              <PressableScale
                key={`${a.artistName}|${a.albumTitle}`}
                onPress={() => onOpenAlbum?.(a.artistName, a.albumTitle)}
                style={[styles.albumTile, { width: albumTile }]}
                accessibilityLabel={`${text(a.albumTitle)} — ${text(a.artistName)}`}
              >
                <CoverArt uri={a.coverUrl ? absoluteUrl(a.coverUrl) : undefined} size={albumTile} radius={RADIUS.sm} />
                <Text numberOfLines={1} style={[styles.albumTitle, { textAlign: alignStart }]}>
                  {text(a.albumTitle)}
                </Text>
                <Text numberOfLines={1} style={[styles.albumMeta, { textAlign: alignStart }]}>
                  {text(a.artistName)} · {num(a.trackCount)}
                </Text>
                <View style={{ flexDirection: rowDir, gap: SPACE.sm, alignItems: 'center' }}>
                  <Pressable
                    onPress={(e) => { e.stopPropagation(); void playAlbum(a); }}
                    accessibilityRole="button"
                    accessibilityLabel={`${lang === 'fa' ? 'پخش آلبوم' : 'Play album'}: ${text(a.albumTitle)}`}
                    hitSlop={8}
                  >
                    <Ionicons name="play-circle" size={26} color={theme.accent} />
                  </Pressable>
                  {onQueueTrack && (
                    <Pressable
                      onPress={(e) => { e.stopPropagation(); void queueAlbum(a); }}
                      accessibilityRole="button"
                      accessibilityLabel={`${lang === 'fa' ? 'افزودن آلبوم به صف' : 'Queue album'}: ${text(a.albumTitle)}`}
                      hitSlop={8}
                    >
                      <Ionicons name="add-circle-outline" size={24} color={theme.muted} />
                    </Pressable>
                  )}
                </View>
              </PressableScale>
            ))}
          </View>
        );
      case 'playlist': {
        const p = item.playlist;
        const collageUris = (p.trackIds ?? [])
          .map((id: string) => trackById.get(id)?.coverUrl)
          .filter((u: string | undefined): u is string => Boolean(u))
          .slice(0, 4);
        return (
          <PressableScale
            onPress={() => onPlayPlaylist(p)}
            accessibilityLabel={`${text(p.name)} — Play`}
          >
            <View style={[styles.listCard, { flexDirection: rowDir }]}>
              {collageUris.length >= 4 ? (
                <View style={styles.collage}>
                  {collageUris.map((u: string, idx: number) => (
                    <CoverArt key={idx} uri={absoluteUrl(u)} size={ART / 2} radius={0} />
                  ))}
                </View>
              ) : collageUris[0] ? (
                <CoverArt uri={absoluteUrl(collageUris[0])} size={ART} radius={RADIUS.sm} />
              ) : (
                <View style={styles.artFallback}>
                  <Ionicons name="musical-notes" size={20} color={theme.accent} />
                </View>
              )}
              <View style={styles.rowBody}>
                <Text numberOfLines={1} style={[styles.rowTitle, { textAlign: alignStart }]}>{text(p.name)}</Text>
                <Text style={[styles.rowSub, { textAlign: alignStart }]}>{m.playlistTag}</Text>
              </View>
              {onDownloadPlaylist && (
                <Pressable
                  onPress={(e) => {
                    e.stopPropagation();
                    onDownloadPlaylist(p);
                  }}
                  hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  style={styles.actionBtn}
                  accessibilityRole="button"
                  accessibilityLabel={`${text(p.name)} — ${lang === 'fa' ? 'دانلود' : 'Download'}`}
                >
                  <Ionicons name="cloud-download-outline" size={20} color={theme.muted} />
                </Pressable>
              )}
              <View style={styles.actionBtn}>
                <Ionicons name="play-circle" size={26} color={theme.accent} />
              </View>
            </View>
          </PressableScale>
        );
      }
      case 'liked': {
        const t = item.track;
        const cover = absoluteUrl(t.coverUrl);
        return (
          <PressableScale
            onPress={() => onPlayTrack(t, likedTracks)}
            accessibilityLabel={`${text(t.title)} — ${text(t.artistName)}`}
          >
            <View style={[styles.listCard, { flexDirection: rowDir }]}>
              <CoverArt uri={cover} size={ART} radius={RADIUS.sm} />
              <View style={styles.rowBody}>
                <Text numberOfLines={1} style={[styles.rowTitle, { textAlign: alignStart }]}>{text(t.title)}</Text>
                <Text numberOfLines={1} style={[styles.rowSub, { textAlign: alignStart }]}>{text(t.artistName)}</Text>
              </View>
              <Pressable
                onPress={() => onTogglePin(t)}
                style={styles.actionBtn}
                accessibilityRole="button"
                accessibilityLabel={pinIds.has(t.id) ? (lang === 'fa' ? 'حذف از آفلاین' : 'Remove offline pin') : (lang === 'fa' ? 'ذخیره آفلاین' : 'Pin offline')}
                accessibilityState={{ selected: pinIds.has(t.id) }}
              >
                <Ionicons
                  name={pinIds.has(t.id) ? 'cloud-done' : 'cloud-download-outline'}
                  size={18}
                  color={pinIds.has(t.id) ? theme.accent : theme.muted}
                />
              </Pressable>
            </View>
          </PressableScale>
        );
      }
      case 'pin': {
        const t = item.track;
        const cover = absoluteUrl(t.coverUrl);
        return (
          <PressableScale
            onPress={() => onPlayTrack(t, pinnedTracks)}
            accessibilityLabel={`${text(t.title)} — ${text(t.artistName)}`}
          >
            <View style={[styles.listCard, { flexDirection: rowDir }]}>
              <CoverArt uri={cover} size={ART} radius={RADIUS.sm} />
              <View style={styles.rowBody}>
                <Text numberOfLines={1} style={[styles.rowTitle, { textAlign: alignStart }]}>{text(t.title)}</Text>
                <Text numberOfLines={1} style={[styles.rowSub, { textAlign: alignStart }]}>{text(t.artistName)}</Text>
              </View>
              <Pressable
                onPress={() => onTogglePin(t)}
                style={styles.actionBtn}
                accessibilityRole="button"
                accessibilityLabel={lang === 'fa' ? 'حذف از آفلاین' : 'Remove offline pin'}
              >
                <Ionicons name="trash-outline" size={18} color={theme.danger} />
              </Pressable>
            </View>
          </PressableScale>
        );
      }
      case 'download': {
        const f = item.file;
        const offlineTrack: Track = {
          id: `dl-${f.filename}`,
          slug: f.filename,
          title: f.filename.replace(/\.mp3$/i, ''),
          artistName: lang === 'fa' ? 'پخش آفلاین (ذخیره‌شده)' : 'Offline Download',
          coverUrl: '',
          streamUrl: f.uri,
          duration: 0,
          qualityBitrate: 320,
          source: 'LOCAL',
          hasMeasuredStream: true,
        };
        return (
          <PressableScale
            onPress={() => onPlayTrack(offlineTrack, [offlineTrack])}
            accessibilityLabel={f.filename}
          >
            <View style={[styles.listCard, { flexDirection: rowDir }]}>
              <View style={styles.artFallback}>
                <Ionicons name="document-text-outline" size={20} color={theme.accent} />
              </View>
              <View style={styles.rowBody}>
                <Text numberOfLines={1} style={[styles.rowTitle, { textAlign: alignStart }]}>{f.filename}</Text>
                <Text style={[styles.rowSub, { textAlign: alignStart }]}>
                  {num((f.sizeBytes / (1024 * 1024)).toFixed(1))} {lang === 'fa' ? 'مگابایت' : 'MB'}
                </Text>
              </View>
              <Pressable
                onPress={() => void shareDirectDownload(f.uri, f.filename)}
                style={styles.actionBtn}
                accessibilityRole="button"
                accessibilityLabel={`${f.filename} — ${lang === 'fa' ? 'اشتراک' : 'Share'}`}
              >
                <Ionicons name="share-outline" size={18} color={theme.accent} />
              </Pressable>
              <Pressable
                onPress={() => {
                  void deleteDirectDownload(f.uri).then(() => listDirectDownloads().then(setDirectFiles));
                }}
                style={styles.actionBtn}
                accessibilityRole="button"
                accessibilityLabel={`${f.filename} — ${lang === 'fa' ? 'حذف' : 'Delete'}`}
              >
                <Ionicons name="trash-outline" size={18} color={theme.danger} />
              </Pressable>
            </View>
          </PressableScale>
        );
      }
      case 'queue': {
        const { item: queueItem, index } = item;
        const full = trackById.get(queueItem.id);
        const cover = full?.coverUrl ? absoluteUrl(full.coverUrl) : undefined;
        const active = index === queueIndex;
        return (
          <PressableScale
            onPress={() => onPlayQueueIndex(index)}
            accessibilityLabel={`${text(full?.title ?? queueItem.id)} — Play`}
            accessibilityState={{ selected: active }}
          >
            <View style={[styles.listCard, { flexDirection: rowDir }, active && styles.rowActive]}>
              <CoverArt uri={cover} size={ART} radius={RADIUS.sm} />
              <View style={styles.rowBody}>
                <Text
                  numberOfLines={1}
                  style={[styles.rowTitle, { textAlign: alignStart, color: active ? theme.accent : theme.fg }]}
                >
                  {text(full?.title ?? queueItem.id)}
                </Text>
                <Text numberOfLines={1} style={[styles.rowSub, { textAlign: alignStart }]}>
                  {text(full?.artistName ?? '')}
                </Text>
              </View>
              {active ? (
                <View style={styles.queueNow}>
                  <Ionicons name="volume-high" size={20} color={theme.accent} />
                </View>
              ) : (
                <Text style={[styles.rowMeta, { textAlign: alignStart }]}>{num(index + 1)}</Text>
              )}
            </View>
          </PressableScale>
        );
      }
      default:
        return null;
    }
  };

  const listHeader = (
    <View>
      <LinearGradient
        pointerEvents="none"
        colors={[theme.accentSoft, 'transparent']}
        style={styles.wash}
      />
      <View style={[styles.header, hasHeaderControls && { marginBottom: SPACE.sm }]}>
        <View style={[styles.titleRow, { flexDirection: rowDir, alignItems: 'flex-start' }]}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.heading, { textAlign: alignStart }]}>{m.libraryHeading}</Text>
            <Text style={[styles.headingSub, { textAlign: alignStart }]}>{m.librarySub}</Text>
          </View>
          {offlineOnly ? <Badge label={lang === 'fa' ? 'فقط آفلاین' : 'Offline only'} /> : null}
        </View>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={[styles.libTabs, { flexGrow: 1 }]}>
          {libTabs.map((t) => {
            const on = sub === t.key;
            return (
              <Pressable
                key={t.key}
                onPress={() => setSub(t.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                style={[styles.libTab, on && { backgroundColor: theme.surfaceElevated }]}
              >
                <Text style={[styles.libTabText, { color: on ? theme.fg : theme.muted }]}>{t.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {offlineOnly && (
          <View style={[styles.offlineBanner, { flexDirection: rowDir }]}>
            <Ionicons name="cloud-offline-outline" size={16} color={theme.accent} />
            <Text style={[styles.offlineText, { textAlign: alignStart }]}>
              {lang === 'fa' ? 'حالت فقط آفلاین فعال است' : 'Offline-Only Mode is active'}
            </Text>
          </View>
        )}

        {hasHeaderControls && (
          <View style={styles.group}>
            {sub === 'playlists' && (
              <>
                {onCreatePlaylist && (
                  <View style={{ flexDirection: rowDir, gap: SPACE.sm, alignItems: 'center' }}>
                    <TextInput
                      style={[styles.field, { textAlign: alignStart }]}
                      placeholder={m.newPlaylistPh}
                      placeholderTextColor={theme.placeholder}
                      value={newPlaylistName}
                      onChangeText={setNewPlaylistName}
                      accessibilityLabel={m.newPlaylistPh}
                    />
                    <Pressable
                      onPress={() => {
                        const title = newPlaylistName.trim();
                        if (!title) return;
                        void onCreatePlaylist(title).then((ok) => { if (ok) setNewPlaylistName(''); });
                      }}
                      style={styles.accentBtn}
                      accessibilityRole="button"
                      accessibilityLabel={m.createBtn}
                    >
                      <Text style={styles.accentBtnText}>{m.createBtn}</Text>
                    </Pressable>
                  </View>
                )}
                {onImportPlaylistUrl && (
                  <View style={{ flexDirection: rowDir, gap: SPACE.sm, alignItems: 'center' }}>
                    <TextInput
                      style={[styles.field, { textAlign: alignStart }]}
                      placeholder={lang === 'fa' ? 'لینک پلی‌لیست Spotify یا YouTube' : 'Spotify or YouTube playlist URL'}
                      placeholderTextColor={theme.placeholder}
                      autoCapitalize="none"
                      value={importUrl}
                      onChangeText={setImportUrl}
                      accessibilityLabel={lang === 'fa' ? 'لینک پلی‌لیست' : 'Playlist URL'}
                    />
                    <Pressable
                      disabled={importingUrl}
                      onPress={() => {
                        const u = importUrl.trim();
                        if (!u || importingUrl) return;
                        setImportingUrl(true);
                        void onImportPlaylistUrl(u)
                          .then((ok) => { if (ok) setImportUrl(''); })
                          .finally(() => setImportingUrl(false));
                      }}
                      style={styles.outlineAccentBtn}
                      accessibilityRole="button"
                      accessibilityLabel={lang === 'fa' ? 'ایمپورت' : 'Import'}
                      accessibilityState={{ disabled: importingUrl }}
                    >
                      <Text style={styles.outlineAccentText}>
                        {importingUrl ? '...' : (lang === 'fa' ? 'ایمپورت' : 'Import')}
                      </Text>
                    </Pressable>
                  </View>
                )}
                {onCreateBlend && (
                  <View style={{ marginTop: SPACE.xs }}>
                    <PressableScale
                      onPress={() => setShowBlendInput((v) => !v)}
                      accessibilityLabel={m.blendTitle}
                      accessibilityState={{ expanded: showBlendInput }}
                    >
                      <View style={[styles.row, styles.rowBox, { flexDirection: rowDir }]}>
                        <View style={styles.artFallback}>
                          <Ionicons name="sparkles" size={20} color={theme.accent} />
                        </View>
                        <View style={styles.rowBody}>
                          <Text numberOfLines={1} style={[styles.rowTitle, { textAlign: alignStart }]}>{m.blendTitle}</Text>
                          <Text style={[styles.rowSub, { textAlign: alignStart }]}>{m.blendSub}</Text>
                        </View>
                        <Ionicons name={showBlendInput ? 'chevron-up' : 'add-circle-outline'} size={24} color={theme.accent} />
                      </View>
                    </PressableScale>
                    {showBlendInput && (
                      <View style={{ flexDirection: rowDir, gap: SPACE.sm, marginTop: SPACE.sm }}>
                        <TextInput
                          style={[styles.field, { textAlign: alignStart }]}
                          placeholder={lang === 'fa' ? 'نام کاربری یا شناسه دوست...' : 'Friend username or ID...'}
                          placeholderTextColor={theme.placeholder}
                          autoCapitalize="none"
                          value={blendTarget}
                          onChangeText={setBlendTarget}
                          accessibilityLabel={m.blendTitle}
                        />
                        <Pressable
                          onPress={() => {
                            const target = blendTarget.trim();
                            if (!target) return;
                            onCreateBlend(target);
                            setBlendTarget('');
                            setShowBlendInput(false);
                          }}
                          style={styles.accentBtn}
                          accessibilityRole="button"
                          accessibilityLabel={m.createBtn}
                        >
                          <Text style={styles.accentBtnText}>{m.createBtn}</Text>
                        </Pressable>
                      </View>
                    )}
                  </View>
                )}
                {(curated?.length ?? 0) > 0 && (
                  <View style={{ marginTop: SPACE.sm }}>
                    <Text style={[styles.filterHint, { textAlign: alignStart, marginBottom: SPACE.xxs }]}>
                      {lang === 'fa' ? 'پیشنهاد کانژه' : 'Made for you'}
                    </Text>
                    {curated!.slice(0, 12).map((p) => (
                      <PressableScale
                        key={p.id}
                        onPress={() => onPlayPlaylist({ id: p.id, name: p.title } as Playlist)}
                        accessibilityLabel={`${text(p.title)} — Play`}
                      >
                        <View style={[styles.row, { flexDirection: rowDir }]}>
                          {p.coverUrl ? (
                            <CoverArt uri={absoluteUrl(p.coverUrl)} size={ART} radius={RADIUS.sm} />
                          ) : (
                            <View style={styles.artFallback}>
                              <Ionicons name="sparkles" size={20} color={theme.accent} />
                            </View>
                          )}
                          <View style={styles.rowBody}>
                            <Text numberOfLines={1} style={[styles.rowTitle, { textAlign: alignStart }]}>{text(p.title)}</Text>
                            <Text style={[styles.rowSub, { textAlign: alignStart }]}>
                              {num(p.trackCount)} {lang === 'fa' ? 'قطعه' : 'tracks'}
                            </Text>
                          </View>
                          <View style={styles.actionBtn}>
                            <Ionicons name="play-circle-outline" size={26} color={theme.accent} />
                          </View>
                        </View>
                      </PressableScale>
                    ))}
                  </View>
                )}
              </>
            )}

            {sub === 'offline' && (pending.length > 0 || conflicts.length > 0 || deferredCount > 0) && (
              <OfflinePanel
                pending={pending}
                conflicts={conflicts}
                deferredCount={deferredCount}
                onReplayDeferred={onReplayDeferred}
                onRetryConflict={onRetryConflict}
                onServerWins={onServerWins}
                onLocalWins={onLocalWins}
                onDismissConflict={onDismissConflict}
                onDismissAll={onDismissAll}
              />
            )}

            {sub === 'downloads' && directFiles.length > 0 && (
              <View style={[styles.metaRow, { flexDirection: rowDir, marginBottom: SPACE.xxs }]}>
                <Text style={[styles.rowSub, { textAlign: alignStart }]}>
                  {lang === 'fa' ? 'مجموع حجم آفلاین:' : 'Total offline size:'}{' '}
                  {num((directFiles.reduce((acc, f) => acc + f.sizeBytes, 0) / (1024 * 1024)).toFixed(1))}{' '}
                  {lang === 'fa' ? 'مگابایت' : 'MB'} ({num(directFiles.length)})
                </Text>
                <Pressable
                  onPress={() => {
                    void Promise.all(directFiles.map((f) => deleteDirectDownload(f.uri))).then(() =>
                      listDirectDownloads().then(setDirectFiles),
                    );
                  }}
                  style={styles.outlineDangerBtn}
                  accessibilityRole="button"
                  accessibilityLabel={lang === 'fa' ? 'پاک کردن همه' : 'Clear all'}
                >
                  <Text style={styles.outlineDangerText}>
                    {lang === 'fa' ? 'پاک کردن همه' : 'Clear all'}
                  </Text>
                </Pressable>
              </View>
            )}
          </View>
        )}
      </View>
    </View>
  );

  const listEmpty = sub === 'albums' ? (
    albumsLoading ? (
      <View style={{ gap: SPACE.sm }}>
        {[0, 1, 2].map((i) => (
          <View key={i} style={{ flexDirection: rowDir, gap: SPACE.sm, alignItems: 'center' }}>
            <Skeleton height={ART} width={ART} radius={RADIUS.sm} />
            <View style={{ flex: 1, gap: SPACE.xxs }}>
              <Skeleton height={12} width="70%" />
              <Skeleton height={10} width="40%" />
            </View>
          </View>
        ))}
      </View>
    ) : (
      <EmptyState
        icon="albums-outline"
        title={lang === 'fa' ? 'آلبومی ثبت نشده است' : 'No albums yet'}
        hint={lang === 'fa' ? 'آلبوم‌ها از کاتالوگ سرور ساخته می‌شوند.' : 'Albums are built from the server catalogue.'}
      />
    )
  ) : sub === 'likes' ? (
    <EmptyState icon="heart-outline" title={m.emptyLikes} hint={m.subLikes} />
  ) : sub === 'offline' ? (
    <EmptyState icon="cloud-offline-outline" title={m.emptyOffline} hint={m.subOffline} />
  ) : sub === 'downloads' ? (
    <EmptyState icon="download-outline" title={m.emptyDownloads} hint={m.subDownloads} />
  ) : sub === 'queue' ? (
    <EmptyState icon="list-outline" title={m.emptyQueue} hint={m.subQueue} />
  ) : null;

  const listFooter = (
    <>
      {sub === 'playlists' && playlists.length === 0 ? (
        <EmptyState icon="musical-notes-outline" title={m.emptyPlaylists} hint={m.newPlaylistPh} />
      ) : null}
      {sub === 'albums' && albums.length > 0 && albums.length < albumTotal ? (
        <Pressable
          disabled={albumsLoadingMore}
          onPress={() => void loadMoreAlbums()}
          style={[styles.outlineAccentBtn, { alignSelf: 'center', marginTop: SPACE.md }]}
          accessibilityRole="button"
          accessibilityState={{ disabled: albumsLoadingMore }}
        >
          <Text style={styles.outlineAccentText}>
            {albumsLoadingMore
              ? (lang === 'fa' ? 'در حال بارگذاری…' : 'Loading…')
              : `${lang === 'fa' ? 'بارگذاری آلبوم‌های بیشتر' : 'Load more albums'} (${num(albumTotal - albums.length)})`}
          </Text>
        </Pressable>
      ) : null}
    </>
  );

  return (
    <FlatList
      style={styles.scroll}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      data={rows}
      keyExtractor={(item) => item.key}
      renderItem={renderItem}
      ListHeaderComponent={listHeader}
      ListEmptyComponent={listEmpty}
      ListFooterComponent={listFooter}
      ItemSeparatorComponent={RowSeparator}
    />
  );
}

