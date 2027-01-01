import React, { useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import * as FileSystem from 'expo-file-system';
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
import { inputTextStyle, useAppLang } from '../i18n';
import { OfflinePanel } from '../OfflinePanel';
import { getAppSettings } from '../settings-store';
import { mapWithConcurrency, splitStorage, storageRatio, sumOfflineBytes } from '../offline-storage';
import { useAppTheme, type Theme } from '../theme';
import { EmptyState, Skeleton } from '../ui';
import {
  ActionBtn,
  Pill,
  PLItem,
  RoundBtn,
  RowItem,
  ScreenHead,
  SecRow,
} from '../ui/proto';
import { FONT, GUTTER, SPACE, safeTopInset } from '../ui/tokens';
import type { LocalPin, Playlist } from '../types';
import type { QueuedAction, ReplayConflict } from '../../offline-actions';

export type LibrarySubTab = 'playlists' | 'albums' | 'likes' | 'offline';

type LibraryAlbum = { albumTitle: string; artistName: string; coverUrl: string | null; trackCount: number };

type LibraryRow =
  | { kind: 'albumRow'; key: string; albums: LibraryAlbum[] }
  | { kind: 'playlist'; key: string; playlist: Playlist }
  | { kind: 'liked'; key: string; track: Track }
  | { kind: 'pin'; key: string; track: Track }
  | { kind: 'download'; key: string; file: DirectDownloadEntry };

const RowSeparator = () => <View style={{ height: 2 }} />;

/** «هم‌نشین وب» library: four segmented panels (saved, albums, playlists, offline). */
const createStyles = (theme: Theme) =>
  StyleSheet.create({
    scroll: { flex: 1, backgroundColor: theme.bg },
    content: {
      paddingHorizontal: GUTTER,
      paddingTop: safeTopInset(SPACE.sm),
      paddingBottom: SPACE.xxl,
      gap: 12,
    },
    header: { gap: 12 },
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
    offlineBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: theme.accentSoft,
      paddingVertical: 8,
      paddingHorizontal: 12,
      borderRadius: 12,
    },
    offlineText: { fontFamily: FONT.semi, fontSize: 11, color: theme.accentText },
    panel: { gap: 12 },
    likedTile: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 11,
      padding: 11,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: theme.border,
      overflow: 'hidden',
    },
    likedIcon: {
      width: 46,
      height: 46,
      borderRadius: 11,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.accent,
    },
    likedTitle: { fontFamily: FONT.black, fontSize: 13, lineHeight: 19, color: theme.fg },
    likedSub: { fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 16, color: theme.muted },
    playBadge: {
      width: 32,
      height: 32,
      borderRadius: 999,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.fg,
    },
    albumGrid: { flexDirection: 'row', gap: 10 },
    albumCard: { gap: 6, minWidth: 0 },
    albumCoverWrap: {
      borderRadius: 13,
      borderWidth: 1,
      borderColor: theme.border,
      overflow: 'hidden',
    },
    albumTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
    albumTitle: { flex: 1, fontFamily: FONT.bold, fontSize: 12, lineHeight: 18, color: theme.fg },
    albumMeta: { fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 16, color: theme.muted },
    plList: { gap: 8 },
    plCover: {
      width: 46,
      height: 46,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.surfaceElevated,
      borderWidth: 1,
      borderColor: theme.border,
    },
    createBox: { gap: 8, marginTop: 2 },
    field: {
      flex: 1,
      minHeight: 44,
      backgroundColor: theme.card,
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: 12,
      paddingHorizontal: 12,
      color: theme.fg,
      fontFamily: FONT.regular,
      fontSize: 12,
    },
    fieldRow: { flexDirection: 'row', gap: 8, alignItems: 'center' },
    toolsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    storageCard: {
      gap: 10,
      padding: 14,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.card,
    },
    storageBig: { fontFamily: FONT.black, fontSize: 18, lineHeight: 24, color: theme.fg },
    storageSub: { fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 16, color: theme.muted },
    barTrack: { height: 6, borderRadius: 999, backgroundColor: theme.surfaceElevated, overflow: 'hidden' },
    barFill: { height: 6, borderRadius: 999, backgroundColor: theme.accent },
    storageFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    storageCount: { fontFamily: FONT.regular, fontSize: 10.5, color: theme.muted },
    actionBtn: { width: 40, height: 44, alignItems: 'center', justifyContent: 'center' },
    skeletonRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    sectionWrap: { gap: 4 },
  });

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
  onOpenSearch?: () => void;
  onOpenSettings?: () => void;
}

export function LibraryScreen({
  playlists,
  curated,
  onOpenAlbum,
  likedIds,
  likedSnapshot,
  tracks,
  pins,
  trackById,
  pending,
  conflicts,
  deferredCount,
  onPlayPlaylist,
  onPlayTrack,
  onQueueTrack,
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
  onOpenSearch,
  onOpenSettings,
}: LibraryScreenProps) {
  const { lang, isRTL, alignStart, m, num, text } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [sub, setSub] = useState<LibrarySubTab>('likes');
  /** Album shelf: the API groups tracks by album title, so this is the whole archive. */
  const [albums, setAlbums] = useState<LibraryAlbum[]>([]);
  /** Server-side count: the page holds 60, the archive holds hundreds. */
  const [albumTotal, setAlbumTotal] = useState(0);
  const [albumsLoading, setAlbumsLoading] = useState(false);
  const [albumsLoadingMore, setAlbumsLoadingMore] = useState(false);
  const [albumBusyKey, setAlbumBusyKey] = useState<string | null>(null);
  const { width: winWidth } = useWindowDimensions();
  const albumTile = Math.floor((winWidth - GUTTER * 2 - 10) / 2);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [blendTarget, setBlendTarget] = useState('');
  const [showBlendInput, setShowBlendInput] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importingUrl, setImportingUrl] = useState(false);
  const [directFiles, setDirectFiles] = useState<DirectDownloadEntry[]>([]);
  const [pinBytes, setPinBytes] = useState(0);
  const [freeBytes, setFreeBytes] = useState<number | null>(null);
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

  // Pinned tracks are real files in the documents directory. Measure them too
  // instead of reporting only direct downloads as if pins were free.
  useEffect(() => {
    let active = true;
    void mapWithConcurrency(pins, 6, async (pin) => {
      try {
        const info = await FileSystem.getInfoAsync(pin.uri);
        return info.exists && 'size' in info && typeof info.size === 'number' ? info.size : 0;
      } catch { return 0; }
    }).then((sizes) => {
      if (active) setPinBytes(sizes.reduce((sum, value) => sum + value, 0));
    });
    void FileSystem.getFreeDiskStorageAsync().then((free) => {
      if (active) setFreeBytes(free);
    }).catch(() => {});
    return () => { active = false; };
  }, [pins, sub]);

  useEffect(() => {
    if (sub === 'offline') {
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
    for (const t of pinnedTracks) rows.push({ kind: 'pin', key: `pin-${t.id}`, track: t });
    for (const f of directFiles) rows.push({ kind: 'download', key: f.uri, file: f });
  }

  const offlineBytes = sumOfflineBytes(directFiles.map((f) => f.sizeBytes), pinBytes);
  const usedSize = splitStorage(offlineBytes);
  const freeSize = freeBytes === null ? null : splitStorage(freeBytes);
  const storagePct = storageRatio(offlineBytes, freeBytes);
  const sizeUnit = (unit: string) => (lang === 'fa' ? ({ B: 'بایت', KB: 'کیلوبایت', MB: 'مگابایت', GB: 'گیگابایت' }[unit] ?? unit) : unit);

  const renderItem = ({ item, index }: { item: LibraryRow; index: number }) => {
    switch (item.kind) {
      case 'albumRow':
        return (
          <View style={[styles.albumGrid, index > 0 && { marginTop: 4 }]}>
            {item.albums.map((a) => (
              <Pressable
                key={`${a.artistName}|${a.albumTitle}`}
                onPress={() => onOpenAlbum?.(a.artistName, a.albumTitle)}
                style={({ pressed }) => [styles.albumCard, { width: albumTile, opacity: pressed ? 0.8 : 1 }]}
                accessibilityRole="button"
                accessibilityLabel={`${text(a.albumTitle)} — ${text(a.artistName)}`}
              >
                <View style={styles.albumCoverWrap}>
                  <CoverArt uri={a.coverUrl ? absoluteUrl(a.coverUrl) : undefined} size={albumTile} radius={12} />
                </View>
                <View style={styles.albumTitleRow}>
                  <Text numberOfLines={1} style={[styles.albumTitle, { textAlign: alignStart }]}>
                    {text(a.albumTitle)}
                  </Text>
                  <Pressable
                    onPress={(e) => { e.stopPropagation(); void playAlbum(a); }}
                    hitSlop={10}
                    accessibilityRole="button"
                    accessibilityLabel={`${lang === 'fa' ? 'پخش آلبوم' : 'Play album'}: ${text(a.albumTitle)}`}
                  >
                    <Ionicons
                      name={albumBusyKey === `${a.artistName}|${a.albumTitle}` ? 'hourglass-outline' : 'play-circle'}
                      size={22}
                      color={theme.accent}
                    />
                  </Pressable>
                </View>
                <Text numberOfLines={1} style={[styles.albumMeta, { textAlign: alignStart }]}>
                  {text(a.artistName)} · {num(a.trackCount)} {lang === 'fa' ? 'قطعه' : 'tracks'}
                </Text>
                {onQueueTrack ? (
                  <Pressable
                    onPress={(e) => { e.stopPropagation(); void queueAlbum(a); }}
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={`${lang === 'fa' ? 'افزودن آلبوم به صف' : 'Queue album'}: ${text(a.albumTitle)}`}
                    style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 3, minHeight: 30 }}
                  >
                    <Ionicons name="add-circle-outline" size={15} color={theme.muted} />
                    <Text style={{ color: theme.muted, fontFamily: FONT.regular, fontSize: 10 }}>
                      {lang === 'fa' ? 'به صف' : 'Queue'}
                    </Text>
                  </Pressable>
                ) : null}
              </Pressable>
            ))}
          </View>
        );
      case 'playlist': {
        const p = item.playlist;
        const collageUris = (p.trackIds ?? [])
          .map((id: string) => trackById.get(id)?.coverUrl)
          .filter((u: string | undefined): u is string => Boolean(u))
          .slice(0, 4);
        const coverUri =
          collageUris.length >= 1 ? absoluteUrl(collageUris[0]!) : undefined;
        const count = p.trackIds?.length ?? 0;
        return (
          <PLItem
            uri={coverUri}
            title={text(p.name)}
            sub={`${m.playlistTag}${count > 0 ? ` · ${num(count)} ${lang === 'fa' ? 'قطعه' : 'tracks'}` : ''}`}
            onPress={() => onPlayPlaylist(p)}
            accessibilityLabel={`${text(p.name)} — ${lang === 'fa' ? 'پخش' : 'Play'}`}
            trailing={
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                {onDownloadPlaylist ? (
                  <Pressable
                    onPress={(e) => {
                      e.stopPropagation();
                      onDownloadPlaylist(p);
                    }}
                    hitSlop={8}
                    style={styles.actionBtn}
                    accessibilityRole="button"
                    accessibilityLabel={`${text(p.name)} — ${lang === 'fa' ? 'دانلود' : 'Download'}`}
                  >
                    <Ionicons name="cloud-download-outline" size={18} color={theme.muted} />
                  </Pressable>
                ) : null}
                <Ionicons name={isRTL ? 'chevron-back' : 'chevron-forward'} size={15} color={theme.muted} />
              </View>
            }
          />
        );
      }
      case 'liked': {
        const t = item.track;
        return (
          <RowItem
            uri={absoluteUrl(t.coverUrl)}
            title={text(t.title)}
            sub={text(t.artistName)}
            onPress={() => onPlayTrack(t, likedTracks)}
            accessibilityLabel={`${text(t.title)} — ${text(t.artistName)}`}
            trailing={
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
                  color={pinIds.has(t.id) ? theme.accentText : theme.muted}
                />
              </Pressable>
            }
          />
        );
      }
      case 'pin': {
        const t = item.track;
        return (
          <RowItem
            uri={absoluteUrl(t.coverUrl)}
            title={text(t.title)}
            sub={text(t.artistName)}
            onPress={() => onPlayTrack(t, pinnedTracks)}
            accessibilityLabel={`${text(t.title)} — ${text(t.artistName)}`}
            trailing={
              <Pressable
                onPress={() => onTogglePin(t)}
                style={styles.actionBtn}
                accessibilityRole="button"
                accessibilityLabel={lang === 'fa' ? 'حذف از آفلاین' : 'Remove offline pin'}
              >
                <Ionicons name="trash-outline" size={18} color={theme.danger} />
              </Pressable>
            }
          />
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
          <RowItem
            uri={undefined}
            title={f.filename}
            sub={`${num((f.sizeBytes / (1024 * 1024)).toFixed(1))} ${lang === 'fa' ? 'مگابایت' : 'MB'}`}
            onPress={() => onPlayTrack(offlineTrack, [offlineTrack])}
            accessibilityLabel={f.filename}
            trailing={
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Pressable
                  onPress={() => void shareDirectDownload(f.uri, f.filename)}
                  style={styles.actionBtn}
                  accessibilityRole="button"
                  accessibilityLabel={`${f.filename} — ${lang === 'fa' ? 'اشتراک' : 'Share'}`}
                >
                  <Ionicons name="share-outline" size={18} color={theme.accentText} />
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
            }
          />
        );
      }
      default:
        return null;
    }
  };

  const likedTile = (
    <Pressable
      onPress={() => {
        if (likedTracks.length > 0) onPlayTrack(likedTracks[0]!, likedTracks);
      }}
      disabled={likedTracks.length === 0}
      accessibilityRole="button"
      accessibilityLabel={lang === 'fa' ? 'پخش آهنگ‌های پسندیده' : 'Play liked songs'}
      style={({ pressed }) => ({ opacity: pressed ? 0.85 : 1 })}
    >
      <LinearGradient
        colors={[`${theme.accent}40`, theme.card]}
        start={{ x: 0, y: 0 }}
        end={{ x: 0.75, y: 1 }}
        style={styles.likedTile}
      >
        <View style={styles.likedIcon}>
          <Ionicons name="heart" size={20} color={theme.onAccent} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={[styles.likedTitle, { textAlign: alignStart }]} numberOfLines={1}>
            {lang === 'fa' ? 'آهنگ‌های پسندیده' : 'Liked songs'}
          </Text>
          <Text style={[styles.likedSub, { textAlign: alignStart }]} numberOfLines={1}>
            {num(likedTracks.length)} {lang === 'fa' ? 'آهنگ · همیشه همراهت' : 'songs · always with you'}
          </Text>
        </View>
        <View style={styles.playBadge}>
          <Ionicons name="play" size={13} color={theme.bg} />
        </View>
      </LinearGradient>
    </Pressable>
  );

  const listHeader = (
    <View style={styles.header}>
      <ScreenHead
        title={m.libraryHeading}
        sub={m.librarySub}
        actions={
          <>
            {onOpenSearch ? (
              <RoundBtn
                name="search-outline"
                onPress={onOpenSearch}
                accessibilityLabel={lang === 'fa' ? 'جستجو' : 'Search'}
              />
            ) : null}
            {onOpenSettings ? (
              <RoundBtn
                name="settings-outline"
                onPress={onOpenSettings}
                accessibilityLabel={lang === 'fa' ? 'تنظیمات' : 'Settings'}
              />
            ) : null}
          </>
        }
      />

      <View style={styles.seg} accessibilityRole="tablist">
        {libTabs.map((t) => {
          const on = sub === t.key;
          return (
            <Pressable
              key={t.key}
              onPress={() => setSub(t.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              style={[styles.segBtn, on && { backgroundColor: theme.surfaceElevated }]}
            >
              <Text style={[styles.segText, { color: on ? theme.fg : theme.muted }]}>{t.label}</Text>
            </Pressable>
          );
        })}
      </View>

      {offlineOnly ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Pill label={lang === 'fa' ? 'فقط آفلاین' : 'Offline only'} icon="cloud-offline-outline" />
          <View style={styles.offlineBanner}>
            <Ionicons name="cloud-offline-outline" size={15} color={theme.accentText} />
            <Text style={[styles.offlineText, { textAlign: alignStart }]}>
              {lang === 'fa' ? 'حالت فقط آفلاین فعال است' : 'Offline-Only Mode is active'}
            </Text>
          </View>
        </View>
      ) : null}

      {sub === 'likes' ? (
        <View style={styles.panel}>
          {likedTile}
          <SecRow
            title={lang === 'fa' ? 'تازه ذخیره شده' : 'Saved'}
            trailing={likedTracks.length > 0 ? num(likedTracks.length) : undefined}
          />
        </View>
      ) : null}

      {sub === 'playlists' ? (
        <View style={styles.panel}>
          <SecRow
            title={lang === 'fa' ? 'پلی‌لیست‌های من' : 'My playlists'}
            trailing={playlists.length > 0 ? num(playlists.length) : undefined}
          />
          {playlists.length === 0 ? (
            <Text style={{ color: theme.muted, fontFamily: FONT.regular, fontSize: 11.5, textAlign: alignStart }}>
              {m.emptyPlaylists}
            </Text>
          ) : null}
        </View>
      ) : null}

      {sub === 'offline' ? (
        <View style={styles.panel}>
          {pending.length > 0 || conflicts.length > 0 || deferredCount > 0 ? (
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
          ) : null}
          <View style={styles.storageCard}>
            <View>
              <Text style={[styles.storageBig, { textAlign: alignStart }]}>
                {num(String(usedSize.value))} {sizeUnit(usedSize.unit)}
              </Text>
              <Text style={[styles.storageSub, { textAlign: alignStart }]}>
                {lang === 'fa' ? 'آفلاین واقعی روی این دستگاه' : 'actual offline data on this device'}
                {freeSize ? ` · ${lang === 'fa' ? 'فضای آزاد' : 'free'}: ${num(String(freeSize.value))} ${sizeUnit(freeSize.unit)}` : ''}
                {freeSize ? ` · ${num(storagePct.toFixed(storagePct < 1 ? 1 : 0))}٪ ${lang === 'fa' ? 'از فضای قابل استفاده' : 'of writable space'}` : ''}
              </Text>
            </View>
            <View style={styles.barTrack}>
              <View style={[styles.barFill, { width: `${storagePct}%` }]} />
            </View>
            <View style={styles.storageFoot}>
              <Text style={[styles.storageCount, { textAlign: alignStart }]}>
                {num(pinnedTracks.length)} {lang === 'fa' ? 'آهنگ پین‌شده' : 'pinned'}
                {directFiles.length > 0 ? ` · ${num(directFiles.length)} ${lang === 'fa' ? 'فایل' : 'files'}` : ''}
              </Text>
              {directFiles.length > 0 ? (
                <ActionBtn
                  label={lang === 'fa' ? 'پاک کردن فایل‌ها' : 'Clear files'}
                  variant="text"
                  small
                  onPress={() => {
                    Alert.alert(
                      lang === 'fa' ? 'پاک کردن فایل‌های دانلودشده' : 'Clear downloaded files',
                      lang === 'fa' ? 'همه فایل‌های دانلود مستقیم حذف شوند؟ پین‌های آفلاین جدا می‌مانند.' : 'Delete every direct download? Offline pins stay untouched.',
                      [
                        { text: lang === 'fa' ? 'انصراف' : 'Cancel', style: 'cancel' },
                        {
                          text: lang === 'fa' ? 'پاک کن' : 'Delete',
                          style: 'destructive',
                          onPress: () => {
                            void Promise.all(directFiles.map((f) => deleteDirectDownload(f.uri))).then(() =>
                              listDirectDownloads().then(setDirectFiles),
                            );
                          },
                        },
                      ],
                    );
                  }}
                  accessibilityLabel={lang === 'fa' ? 'پاک کردن فایل‌های دانلودشده' : 'Clear downloaded files'}
                />
              ) : null}
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );

  const listFooter = (
    <View style={{ marginTop: SPACE.sm, gap: 10 }}>
      {sub === 'albums' && albums.length > 0 && albums.length < albumTotal ? (
        <ActionBtn
          variant="ghost"
          disabled={albumsLoadingMore}
          onPress={() => void loadMoreAlbums()}
          label={
            albumsLoadingMore
              ? (lang === 'fa' ? 'در حال بارگذاری…' : 'Loading…')
              : `${lang === 'fa' ? 'آلبوم‌های بیشتر' : 'Load more albums'} (${num(albumTotal - albums.length)})`
          }
          style={{ alignSelf: 'center' }}
        />
      ) : null}

      {sub === 'playlists' ? (
        <View style={styles.createBox}>
          <Pressable
            onPress={() => setShowCreate((v) => !v)}
            disabled={!onCreatePlaylist}
            accessibilityRole="button"
            accessibilityLabel={lang === 'fa' ? 'ساختن پلی‌لیست جدید' : 'Create new playlist'}
            accessibilityState={{ expanded: showCreate }}
            style={({ pressed }) => [
              {
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                paddingVertical: 8,
                paddingHorizontal: 10,
                minHeight: 62,
                borderRadius: 13,
                borderWidth: 1,
                borderColor: theme.border,
                backgroundColor: theme.card,
                opacity: pressed ? 0.8 : onCreatePlaylist ? 1 : 0.5,
              },
            ]}
          >
            <View style={styles.plCover}>
              <Ionicons name={showCreate ? 'remove' : 'add'} size={20} color={theme.muted} />
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={{ color: theme.fg, fontFamily: FONT.semi, fontSize: 12.5, textAlign: alignStart }}>
                {lang === 'fa' ? 'ساختن پلی‌لیست جدید' : 'Create a new playlist'}
              </Text>
              <Text style={{ color: theme.muted, fontFamily: FONT.regular, fontSize: 10.5, textAlign: alignStart, marginTop: 1 }}>
                {lang === 'fa' ? 'از آهنگ‌های دلخواهت فهرست بساز' : 'Build a list from your favourite songs'}
              </Text>
            </View>
          </Pressable>

          {showCreate && onCreatePlaylist ? (
            <View style={styles.fieldRow}>
              <TextInput
                style={[styles.field, inputTextStyle(isRTL)]}
                placeholder={m.newPlaylistPh}
                placeholderTextColor={theme.muted}
                value={newPlaylistName}
                onChangeText={setNewPlaylistName}
                accessibilityLabel={m.newPlaylistPh}
              />
              <ActionBtn
                label={m.createBtn}
                small
                onPress={() => {
                  const title = newPlaylistName.trim();
                  if (!title) return;
                  void onCreatePlaylist(title).then((ok) => {
                    if (ok) {
                      setNewPlaylistName('');
                      setShowCreate(false);
                    }
                  });
                }}
              />
            </View>
          ) : null}

          {(onImportPlaylistUrl || onCreateBlend) ? (
            <View style={styles.toolsRow}>
              {onImportPlaylistUrl ? (
                <ActionBtn
                  variant="ghost"
                  small
                  icon="link-outline"
                  label={lang === 'fa' ? 'ایمپورت از لینک' : 'Import from URL'}
                  onPress={() => { setShowImport((v) => !v); setShowBlendInput(false); }}
                />
              ) : null}
              {onCreateBlend ? (
                <ActionBtn
                  variant="ghost"
                  small
                  icon="sparkles-outline"
                  label={m.blendTitle}
                  onPress={() => { setShowBlendInput((v) => !v); setShowImport(false); }}
                />
              ) : null}
            </View>
          ) : null}

          {showImport && onImportPlaylistUrl ? (
            <View style={styles.fieldRow}>
              <TextInput
                style={[styles.field, inputTextStyle(false)]}
                placeholder={lang === 'fa' ? 'لینک پلی‌لیست Spotify یا YouTube' : 'Spotify or YouTube playlist URL'}
                placeholderTextColor={theme.muted}
                autoCapitalize="none"
                value={importUrl}
                onChangeText={setImportUrl}
                accessibilityLabel={lang === 'fa' ? 'لینک پلی‌لیست' : 'Playlist URL'}
              />
              <ActionBtn
                label={importingUrl ? '…' : (lang === 'fa' ? 'ایمپورت' : 'Import')}
                small
                disabled={importingUrl}
                onPress={() => {
                  const u = importUrl.trim();
                  if (!u || importingUrl) return;
                  setImportingUrl(true);
                  void onImportPlaylistUrl(u)
                    .then((ok) => { if (ok) { setImportUrl(''); setShowImport(false); } })
                    .finally(() => setImportingUrl(false));
                }}
              />
            </View>
          ) : null}

          {showBlendInput && onCreateBlend ? (
            <View style={styles.fieldRow}>
              <TextInput
                style={[styles.field, inputTextStyle(false)]}
                placeholder={lang === 'fa' ? 'نام کاربری یا شناسه دوست…' : 'Friend username or ID…'}
                placeholderTextColor={theme.muted}
                autoCapitalize="none"
                value={blendTarget}
                onChangeText={setBlendTarget}
                accessibilityLabel={m.blendTitle}
              />
              <ActionBtn
                label={m.createBtn}
                small
                onPress={() => {
                  const target = blendTarget.trim();
                  if (!target) return;
                  onCreateBlend(target);
                  setBlendTarget('');
                  setShowBlendInput(false);
                }}
              />
            </View>
          ) : null}

        </View>
      ) : null}

      {sub === 'playlists' && (curated?.length ?? 0) > 0 ? (
        <View style={{ gap: 8 }}>
          <SecRow title={lang === 'fa' ? 'پیشنهاد کانژه' : 'Made for you'} trailing={num(curated!.length)} />
          {curated!.slice(0, 12).map((p) => (
            <PLItem
              key={p.id}
              uri={p.coverUrl ? absoluteUrl(p.coverUrl) : undefined}
              title={text(p.title)}
              sub={`${num(p.trackCount)} ${lang === 'fa' ? 'قطعه' : 'tracks'}`}
              onPress={() => onPlayPlaylist({ id: p.id, name: p.title } as Playlist)}
              accessibilityLabel={`${text(p.title)} — ${lang === 'fa' ? 'پخش' : 'Play'}`}
              icon={isRTL ? 'chevron-back' : 'chevron-forward'}
            />
          ))}
        </View>
      ) : null}
    </View>
  );

  const listEmpty = sub === 'albums' ? (
    albumsLoading ? (
      <View style={{ gap: 10 }}>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={styles.skeletonRow}>
            <Skeleton height={albumTile} width={albumTile} radius={13} />
            <View style={{ flex: 1, gap: 6 }}>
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
  ) : null;

  return (
    <FlatList
      style={styles.scroll}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      data={rows}
      keyExtractor={(item) => item.key}
      renderItem={renderItem}
      initialNumToRender={12}
      maxToRenderPerBatch={12}
      windowSize={9}
      removeClippedSubviews
      ListHeaderComponent={listHeader}
      ListEmptyComponent={listEmpty}
      ListFooterComponent={listFooter}
      ItemSeparatorComponent={RowSeparator}
    />
  );
}
