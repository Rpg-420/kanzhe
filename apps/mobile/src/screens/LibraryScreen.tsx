import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import type { EngineTrack, Track } from '@jamiomusic/core';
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
  Chip,
  EmptyState,
  PressableScale,
  Skeleton,
  typeStyle,
} from '../ui';
import { FONT, GUTTER, RADIUS, SPACE, TYPE } from '../ui/tokens';
import type { LocalPin, Playlist } from '../types';
import type { QueuedAction, ReplayConflict } from '../../offline-actions';

export type LibrarySubTab = 'playlists' | 'albums' | 'likes' | 'offline' | 'downloads' | 'queue';

export interface LibraryScreenProps {
  playlists: Playlist[];
  /** Server-built public rails (charts, genres, moods). */
  curated?: Array<{ id: string; title: string; coverUrl: string | null; trackCount: number }>;
  likedIds: string[];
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
  onCreatePlaylist?: (name: string) => Promise<void>;
  onImportPlaylistUrl?: (url: string) => Promise<void>;
  onDownloadPlaylist?: (playlist: Playlist) => void;
}

/** Editorial Utility shared vocabulary for this screen (48px art, hairline rows). */
const ART = 48;
const createStyles = (theme: Theme) =>
  StyleSheet.create({
    scroll: { flex: 1, backgroundColor: theme.bg },
    content: {
      paddingHorizontal: GUTTER,
      paddingTop: SPACE.md,
      paddingBottom: SPACE.xxl,
      gap: SPACE.md,
    },
    wash: { position: 'absolute', top: 0, left: 0, right: 0, height: 220 },
    titleRow: { alignItems: 'center', gap: SPACE.sm },
    heading: { ...typeStyle(TYPE.title), color: theme.fg, fontFamily: FONT.black },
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
      textAlign: 'left',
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
  const [albums, setAlbums] = useState<Array<{ albumTitle: string; artistName: string; coverUrl: string | null; trackCount: number }>>([]);
  /** Server-side count: the page holds 60, the archive holds hundreds. */
  const [albumTotal, setAlbumTotal] = useState(0);
  const [albumsLoading, setAlbumsLoading] = useState(false);
  const { width: winWidth } = useWindowDimensions();
  const albumTile = Math.floor((winWidth - GUTTER * 2 - SPACE.md) / 2);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [blendTarget, setBlendTarget] = useState('');
  const [showBlendInput, setShowBlendInput] = useState(false);
  const [importUrl, setImportUrl] = useState('');
  const [importingUrl, setImportingUrl] = useState(false);
  const [directFiles, setDirectFiles] = useState<DirectDownloadEntry[]>([]);
  const likedTracks = tracks.filter((t) => likedIds.includes(t.id));
  const pinIds = new Set(pins.map((p) => p.id));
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

  /** Personal sections live in the first cluster, catalogue sections in the second. */
  const personalTabs: Array<{ key: LibrarySubTab; label: string }> = [
    { key: 'playlists', label: `${m.subPlaylists} ${num(playlists.length)}` },
    { key: 'likes', label: `${m.subLikes} ${num(likedTracks.length)}` },
    { key: 'offline', label: `${m.subOffline} ${num(pinnedTracks.length)}` },
    { key: 'downloads', label: `${m.subDownloads} ${num(directFiles.length)}` },
    { key: 'queue', label: `${m.subQueue} ${num(queue.length)}` },
  ];
  const catalogueTabs: Array<{ key: LibrarySubTab; label: string }> = [
    { key: 'albums', label: `${lang === 'fa' ? 'آلبوم‌ها' : 'Albums'} ${num(albumTotal || albums.length)}` },
  ];

  const offlineOnly = getAppSettings().offlineOnly;

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <LinearGradient
        pointerEvents="none"
        colors={[theme.accentSoft, 'transparent']}
        style={styles.wash}
      />
      <View style={[styles.titleRow, { flexDirection: rowDir }]}>
        <Text style={[styles.heading, { textAlign: alignStart }]}>{m.libraryHeading}</Text>
        {offlineOnly ? <Badge label={lang === 'fa' ? 'فقط آفلاین' : 'Offline only'} /> : null}
      </View>

      {/* Sort / filter strip: always visible, no matter which section is open. */}
      <View style={styles.filterBar}>
        <Text style={[styles.filterHint, { textAlign: alignStart }]}>
          {lang === 'fa' ? 'بخش شما' : 'Your library'}
        </Text>
        <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: SPACE.xs }}>
          {personalTabs.map((t) => (
            <Chip key={t.key} label={t.label} active={sub === t.key} onPress={() => setSub(t.key)} />
          ))}
        </View>
        <Text style={[styles.filterHint, { textAlign: alignStart, marginTop: SPACE.xxs }]}>
          {lang === 'fa' ? 'کاتالوگ کانژه' : 'Kanzhe catalogue'}
        </Text>
        <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: SPACE.xs }}>
          {catalogueTabs.map((t) => (
            <Chip key={t.key} label={t.label} active={sub === t.key} onPress={() => setSub(t.key)} icon="library-outline" />
          ))}
        </View>
      </View>

      {offlineOnly && (
        <View style={[styles.offlineBanner, { flexDirection: rowDir }]}>
          <Ionicons name="cloud-offline-outline" size={16} color={theme.accent} />
          <Text style={[styles.offlineText, { textAlign: alignStart }]}>
            {lang === 'fa' ? 'حالت فقط آفلاین فعال است' : 'Offline-Only Mode is active'}
          </Text>
        </View>
      )}

      {sub === 'albums' && (
        <View style={styles.group}>
          {albumsLoading ? (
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
          ) : albums.length === 0 ? (
            <EmptyState
              icon="albums-outline"
              title={lang === 'fa' ? 'آلبومی ثبت نشده است' : 'No albums yet'}
              hint={lang === 'fa' ? 'آلبوم‌ها از کاتالوگ سرور ساخته می‌شوند.' : 'Albums are built from the server catalogue.'}
            />
          ) : (
            <View style={[styles.albumGrid, { flexDirection: rowDir }]}>
              {albums.map((a) => (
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
                </PressableScale>
              ))}
            </View>
          )}
        </View>
      )}

      {sub === 'playlists' && (
        <View style={styles.group}>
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
                  void onCreatePlaylist(title).then(() => setNewPlaylistName(''));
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
                placeholder={lang === 'fa' ? 'لینک پلی‌لیست Spotify / YouTube / SoundCloud...' : 'Spotify / YouTube / SoundCloud URL...'}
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
                    .then(() => setImportUrl(''))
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

          {playlists.length === 0 ? (
            <EmptyState icon="musical-notes-outline" title={m.emptyPlaylists} hint={m.newPlaylistPh} />
          ) : (
            playlists.map((p) => {
              const collageUris = (p.trackIds ?? [])
                .map((id: string) => trackById.get(id)?.coverUrl)
                .filter((u: string | undefined): u is string => Boolean(u))
                .slice(0, 4);
              return (
                <PressableScale
                  key={p.id}
                  onPress={() => onPlayPlaylist(p)}
                  accessibilityLabel={`${text(p.name)} — Play`}
                >
                  <View style={[styles.row, { flexDirection: rowDir }]}>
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
            })
          )}
        </View>
      )}

      {sub === 'likes' && (
        <View style={styles.group}>
          {likedTracks.length === 0 ? (
            <EmptyState icon="heart-outline" title={m.emptyLikes} hint={m.subLikes} />
          ) : (
            likedTracks.map((t) => {
              const cover = absoluteUrl(t.coverUrl);
              return (
                <PressableScale
                  key={t.id}
                  onPress={() => onPlayTrack(t, likedTracks)}
                  accessibilityLabel={`${text(t.title)} — ${text(t.artistName)}`}
                >
                  <View style={[styles.row, { flexDirection: rowDir }]}>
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
            })
          )}
        </View>
      )}

      {sub === 'offline' && (
        <View style={styles.group}>
          {(pending.length > 0 || conflicts.length > 0 || deferredCount > 0) && (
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
          {pinnedTracks.length === 0 ? (
            <EmptyState icon="cloud-offline-outline" title={m.emptyOffline} hint={m.subOffline} />
          ) : (
            pinnedTracks.map((t) => {
              const cover = absoluteUrl(t.coverUrl);
              return (
                <PressableScale
                  key={t.id}
                  onPress={() => onPlayTrack(t, pinnedTracks)}
                  accessibilityLabel={`${text(t.title)} — ${text(t.artistName)}`}
                >
                  <View style={[styles.row, { flexDirection: rowDir }]}>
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
            })
          )}
        </View>
      )}

      {sub === 'downloads' && (
        <View style={styles.group}>
          {directFiles.length > 0 && (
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
          {directFiles.length === 0 ? (
            <EmptyState icon="download-outline" title={m.emptyDownloads} hint={m.subDownloads} />
          ) : (
            directFiles.map((f) => {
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
                  key={f.uri}
                  onPress={() => onPlayTrack(offlineTrack, [offlineTrack])}
                  accessibilityLabel={f.filename}
                >
                  <View style={[styles.row, { flexDirection: rowDir }]}>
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
            })
          )}
        </View>
      )}

      {sub === 'queue' && (
        <View style={styles.group}>
          {queue.length === 0 ? (
            <EmptyState icon="list-outline" title={m.emptyQueue} hint={m.subQueue} />
          ) : (
            queue.map((item, idx) => {
              const full = trackById.get(item.id);
              const cover = full?.coverUrl ? absoluteUrl(full.coverUrl) : undefined;
              const active = idx === queueIndex;
              return (
                <PressableScale
                  key={`${item.id}-${idx}`}
                  onPress={() => onPlayQueueIndex(idx)}
                  accessibilityLabel={`${text(full?.title ?? item.id)} — Play`}
                  accessibilityState={{ selected: active }}
                >
                  <View style={[styles.row, { flexDirection: rowDir }, active && styles.rowActive]}>
                    <CoverArt uri={cover} size={ART} radius={RADIUS.sm} />
                    <View style={styles.rowBody}>
                      <Text
                        numberOfLines={1}
                        style={[styles.rowTitle, { textAlign: alignStart, color: active ? theme.accent : theme.fg }]}
                      >
                        {text(full?.title ?? item.id)}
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
                      <Text style={[styles.rowMeta, { textAlign: alignStart }]}>{num(idx + 1)}</Text>
                    )}
                  </View>
                </PressableScale>
              );
            })
          )}
        </View>
      )}
    </ScrollView>
  );
}
