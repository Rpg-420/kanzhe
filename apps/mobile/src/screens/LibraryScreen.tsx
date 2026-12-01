import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Dimensions, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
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
import { useAppTheme, type Theme } from '../theme';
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
  onCreateBlend?: () => void;
  onCreatePlaylist?: (name: string) => Promise<void>;
  onImportPlaylistUrl?: (url: string) => Promise<void>;
  onDownloadPlaylist?: (playlist: Playlist) => void;
}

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
  const albumTile = Math.floor((Dimensions.get('window').width - 32 - 12) / 2);
  const [newPlaylistName, setNewPlaylistName] = useState('');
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

  const tabs: Array<{ key: LibrarySubTab; label: string }> = [
    { key: 'playlists', label: `${m.subPlaylists} (${num(playlists.length)})` },
    { key: 'albums', label: `${lang === 'fa' ? 'آلبوم‌ها' : 'Albums'} (${num(albumTotal || albums.length)})` },
    { key: 'likes', label: `${m.subLikes} (${num(likedTracks.length)})` },
    { key: 'offline', label: `${m.subOffline} (${num(pinnedTracks.length)})` },
    { key: 'downloads', label: `${m.subDownloads} (${num(directFiles.length)})` },
    { key: 'queue', label: `${m.subQueue} (${num(queue.length)})` },
  ];

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <Text style={[styles.heading, { textAlign: alignStart }]}>{m.libraryHeading}</Text>

      {getAppSettings().offlineOnly && (
        <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 8, backgroundColor: theme.accentSoft, padding: 10, borderRadius: 10 }}>
          <Ionicons name="cloud-offline-outline" size={16} color={theme.accent} />
          <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }}>
            {lang === 'fa' ? 'حالت فقط آفلاین فعال است' : 'Offline-Only Mode is active'}
          </Text>
        </View>
      )}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pills}>
        {tabs.map((t) => {
          const active = sub === t.key;
          return (
            <Pressable
              key={t.key}
              onPress={() => setSub(t.key)}
              style={[styles.pill, active && styles.pillActive]}
            >
              <Text style={[styles.pillText, active && styles.pillTextActive]}>{t.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {sub === 'albums' && (
        albumsLoading ? (
          <ActivityIndicator color={theme.accent} style={{ marginTop: 20 }} />
        ) : albums.length === 0 ? (
          <View style={{ alignItems: 'center', paddingVertical: 28, gap: 6 }}>
            <Ionicons name="albums-outline" size={28} color={theme.muted} />
            <Text style={{ color: theme.muted, fontSize: 12.5 }}>
              {lang === 'fa' ? 'آلبومی ثبت نشده است' : 'No albums yet'}
            </Text>
          </View>
        ) : (
          <View style={{ flexDirection: rowDir, flexWrap: 'wrap', gap: 12 }}>
            {albums.map((a) => (
              <Pressable
                key={`${a.artistName}|${a.albumTitle}`}
                onPress={() => onOpenAlbum?.(a.artistName, a.albumTitle)}
                style={{ width: albumTile, gap: 6 }}
              >
                <CoverArt uri={a.coverUrl ? absoluteUrl(a.coverUrl) : undefined} size={albumTile} radius={14} />
                <Text numberOfLines={1} style={{ color: theme.fg, fontSize: 13, fontWeight: '700', textAlign: alignStart }}>
                  {text(a.albumTitle)}
                </Text>
                <Text numberOfLines={1} style={{ color: theme.muted, fontSize: 11, textAlign: alignStart }}>
                  {text(a.artistName)} · {num(a.trackCount)}
                </Text>
              </Pressable>
            ))}
          </View>
        )
      )}

      {sub === 'playlists' && (
        <View style={{ gap: 8 }}>
          {onCreatePlaylist && (
            <View style={{ flexDirection: rowDir, gap: 8, alignItems: 'center' }}>
              <TextInput
                style={{
                  flex: 1,
                  backgroundColor: theme.card,
                  borderWidth: 1,
                  borderColor: theme.border,
                  borderRadius: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 9,
                  color: theme.fg,
                  fontSize: 13,
                  textAlign: alignStart,
                }}
                placeholder={m.newPlaylistPh}
                placeholderTextColor={theme.placeholder}
                value={newPlaylistName}
                onChangeText={setNewPlaylistName}
              />
              <Pressable
                onPress={() => {
                  const title = newPlaylistName.trim();
                  if (!title) return;
                  void onCreatePlaylist(title).then(() => setNewPlaylistName(''));
                }}
                style={{ backgroundColor: theme.accent, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 10 }}
              >
                <Text style={{ color: theme.onAccent, fontSize: 12, fontWeight: '800' }}>{m.createBtn}</Text>
              </Pressable>
            </View>
          )}
          {onImportPlaylistUrl && (
            <View style={{ flexDirection: rowDir, gap: 8, alignItems: 'center' }}>
              <TextInput
                style={{
                  flex: 1,
                  backgroundColor: theme.card,
                  borderWidth: 1,
                  borderColor: theme.border,
                  borderRadius: 10,
                  paddingHorizontal: 12,
                  paddingVertical: 9,
                  color: theme.fg,
                  fontSize: 13,
                  textAlign: alignStart,
                }}
                placeholder={lang === 'fa' ? 'لینک پلی‌لیست Spotify / YouTube / SoundCloud...' : 'Spotify / YouTube / SoundCloud URL...'}
                placeholderTextColor={theme.placeholder}
                autoCapitalize="none"
                value={importUrl}
                onChangeText={setImportUrl}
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
                style={{ backgroundColor: theme.card, borderWidth: 1, borderColor: theme.accent, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10 }}
              >
                <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '800' }}>
                  {importingUrl ? '...' : (lang === 'fa' ? 'ایمپورت' : 'Import')}
                </Text>
              </Pressable>
            </View>
          )}
          {onCreateBlend && (
            <Pressable onPress={onCreateBlend} style={[styles.cardRow, { flexDirection: rowDir }]}>
              <View style={[styles.playlistBadge, { backgroundColor: theme.accentSoft }]}>
                <Ionicons name="sparkles" size={20} color={theme.accent} />
              </View>
              <View style={{ flex: 1 }}>
                <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }]}>{m.blendTitle}</Text>
                <Text style={[styles.subText, { textAlign: alignStart }]}>{m.blendSub}</Text>
              </View>
              <Ionicons name="add-circle-outline" size={24} color={theme.accent} />
            </Pressable>
          )}
          {(curated?.length ?? 0) > 0 && (
            <View style={{ marginBottom: 18 }}>
              <Text style={[styles.heading, { textAlign: alignStart, marginBottom: 8 }]}>
                {lang === 'fa' ? 'پیشنهاد جامیو' : 'Made for you'}
              </Text>
              {curated!.slice(0, 12).map((p) => (
                <Pressable
                  key={p.id}
                  onPress={() => onPlayPlaylist({ id: p.id, name: p.title } as Playlist)}
                  style={[styles.cardRow, { flexDirection: rowDir }]}
                >
                  {p.coverUrl ? (
                    <CoverArt uri={absoluteUrl(p.coverUrl)} size={42} radius={10} />
                  ) : (
                    <View style={styles.playlistBadge}>
                      <Ionicons name="sparkles" size={20} color={theme.accent} />
                    </View>
                  )}
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }]}>{text(p.title)}</Text>
                    <Text style={[styles.subText, { textAlign: alignStart }]}>
                      {p.trackCount} {lang === 'fa' ? 'قطعه' : 'tracks'}
                    </Text>
                  </View>
                  <Ionicons name="play-circle-outline" size={24} color={theme.accent} />
                </Pressable>
              ))}
            </View>
          )}
          {playlists.length === 0 ? (
            <Text style={[styles.empty, { textAlign: alignStart }]}>{m.emptyPlaylists}</Text>
          ) : (
            playlists.map((p) => {
              const collageUris = (p.trackIds ?? [])
                .map((id: string) => trackById.get(id)?.coverUrl)
                .filter((u: string | undefined): u is string => Boolean(u))
                .slice(0, 4);
              return (
              <Pressable key={p.id} onPress={() => onPlayPlaylist(p)} style={[styles.cardRow, { flexDirection: rowDir }]}>
                {collageUris.length >= 4 ? (
                  <View style={{ width: 42, height: 42, borderRadius: 10, overflow: 'hidden', flexDirection: 'row', flexWrap: 'wrap' }}>
                    {collageUris.map((u: string, idx: number) => (
                      <CoverArt key={idx} uri={absoluteUrl(u)} size={21} radius={0} />
                    ))}
                  </View>
                ) : collageUris[0] ? (
                  <CoverArt uri={absoluteUrl(collageUris[0])} size={42} radius={10} />
                ) : (
                  <View style={styles.playlistBadge}>
                    <Ionicons name="musical-notes" size={20} color={theme.accent} />
                  </View>
                )}
                <View style={{ flex: 1 }}>
                  <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }]}>{text(p.name)}</Text>
                  <Text style={[styles.subText, { textAlign: alignStart }]}>{m.playlistTag}</Text>
                </View>
                {onDownloadPlaylist && (
                  <Pressable
                    onPress={(e) => {
                      e.stopPropagation();
                      onDownloadPlaylist(p);
                    }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    style={{ padding: 6 }}
                  >
                    <Ionicons name="cloud-download-outline" size={20} color={theme.muted} />
                  </Pressable>
                )}
                <Ionicons name="play-circle" size={26} color={theme.accent} />
              </Pressable>
              );
            })
          )}
        </View>
      )}

      {sub === 'likes' && (
        <View style={{ gap: 4 }}>
          {likedTracks.length === 0 ? (
            <Text style={[styles.empty, { textAlign: alignStart }]}>{m.emptyLikes}</Text>
          ) : (
            likedTracks.map((t) => {
              const cover = absoluteUrl(t.coverUrl);
              return (
                <Pressable key={t.id} onPress={() => onPlayTrack(t, likedTracks)} style={[styles.trackRow, { flexDirection: rowDir }]}>
                  <CoverArt uri={cover} size={46} radius={8} />
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }]}>{text(t.title)}</Text>
                    <Text numberOfLines={1} style={[styles.subText, { textAlign: alignStart }]}>{text(t.artistName)}</Text>
                  </View>
                  <Pressable onPress={() => onTogglePin(t)} style={styles.pinBtn}>
                    <Ionicons
                      name={pinIds.has(t.id) ? 'cloud-done' : 'cloud-download-outline'}
                      size={16}
                      color={pinIds.has(t.id) ? theme.accent : theme.muted}
                    />
                  </Pressable>
                </Pressable>
              );
            })
          )}
        </View>
      )}

      {sub === 'offline' && (
        <View style={{ gap: 10 }}>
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
            <Text style={[styles.empty, { textAlign: alignStart }]}>{m.emptyOffline}</Text>
          ) : (
            pinnedTracks.map((t) => {
              const cover = absoluteUrl(t.coverUrl);
              return (
                <Pressable key={t.id} onPress={() => onPlayTrack(t, pinnedTracks)} style={[styles.trackRow, { flexDirection: rowDir }]}>
                  <CoverArt uri={cover} size={46} radius={8} />
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }]}>{text(t.title)}</Text>
                    <Text numberOfLines={1} style={[styles.subText, { textAlign: alignStart }]}>{text(t.artistName)}</Text>
                  </View>
                  <Pressable onPress={() => onTogglePin(t)} style={styles.pinBtn}>
                    <Ionicons name="trash-outline" size={16} color={theme.danger} />
                  </Pressable>
                </Pressable>
              );
            })
          )}
        </View>
      )}

      {sub === 'downloads' && (
        <View style={{ gap: 6 }}>
          {directFiles.length > 0 && (
            <View style={{ flexDirection: rowDir, justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <Text style={[styles.subText, { textAlign: alignStart }]}>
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
                style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, borderWidth: 1, borderColor: theme.danger }}
              >
                <Text style={{ color: theme.danger, fontSize: 11, fontWeight: '700' }}>
                  {lang === 'fa' ? 'پاک کردن همه' : 'Clear all'}
                </Text>
              </Pressable>
            </View>
          )}
          {directFiles.length === 0 ? (
            <Text style={[styles.empty, { textAlign: alignStart }]}>{m.emptyDownloads}</Text>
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
                <Pressable
                  key={f.uri}
                  onPress={() => onPlayTrack(offlineTrack, [offlineTrack])}
                  style={[styles.trackRow, { flexDirection: rowDir }]}
                >
                  <Ionicons name="play-circle" size={24} color={theme.accent} />
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }]}>{f.filename}</Text>
                    <Text style={[styles.subText, { textAlign: alignStart }]}>
                      {num((f.sizeBytes / (1024 * 1024)).toFixed(1))} {lang === 'fa' ? 'مگابایت' : 'MB'}
                    </Text>
                  </View>
                  <Pressable onPress={() => void shareDirectDownload(f.uri, f.filename)} style={styles.pinBtn}>
                    <Ionicons name="share-outline" size={17} color={theme.accent} />
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      void deleteDirectDownload(f.uri).then(() => listDirectDownloads().then(setDirectFiles));
                    }}
                    style={styles.pinBtn}
                  >
                    <Ionicons name="trash-outline" size={17} color={theme.danger} />
                  </Pressable>
                </Pressable>
              );
            })
          )}
        </View>
      )}

      {sub === 'queue' && (
        <View style={{ gap: 4 }}>
          {queue.length === 0 ? (
            <Text style={[styles.empty, { textAlign: alignStart }]}>{m.emptyQueue}</Text>
          ) : (
            queue.map((item, idx) => {
              const full = trackById.get(item.id);
              const cover = full?.coverUrl ? absoluteUrl(full.coverUrl) : undefined;
              const active = idx === queueIndex;
              return (
                <Pressable key={`${item.id}-${idx}`} onPress={() => onPlayQueueIndex(idx)} style={[styles.trackRow, { flexDirection: rowDir }]}>
                  <CoverArt uri={cover} size={46} radius={8} />
                  <View style={{ flex: 1 }}>
                    <Text numberOfLines={1} style={[styles.title, { textAlign: alignStart }, active && { color: theme.accent }]}>
                      {text(full?.title ?? item.id)}
                    </Text>
                    <Text numberOfLines={1} style={[styles.subText, { textAlign: alignStart }]}>
                      {text(full?.artistName ?? '')}
                    </Text>
                  </View>
                  {active && <Ionicons name="volume-high" size={18} color={theme.accent} />}
                </Pressable>
              );
            })
          )}
        </View>
      )}
    </ScrollView>
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  scroll: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 24, gap: 14 },
  heading: { color: theme.fg, fontSize: 24, fontWeight: '800' },
  pills: { gap: 8, paddingVertical: 2 },
  pill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.card,
  },
  pillActive: {
    backgroundColor: theme.accent,
    borderColor: theme.accent,
  },
  pillText: { color: theme.fg, fontSize: 12, fontWeight: '600' },
  pillTextActive: { color: theme.onAccent, fontWeight: '800' },
  empty: { color: theme.muted, fontSize: 13, paddingVertical: 16 },
  cardRow: {
    alignItems: 'center',
    gap: 12,
    padding: 10,
    borderRadius: 12,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  playlistBadge: {
    width: 44,
    height: 44,
    borderRadius: 10,
    backgroundColor: theme.surfaceElevated,
    alignItems: 'center',
    justifyContent: 'center',
  },
  trackRow: {
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: theme.border,
  },
  title: { color: theme.fg, fontSize: 14, fontWeight: '700' },
  subText: { color: theme.muted, fontSize: 12, marginTop: 2 },
  pinBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: 1,
    borderColor: theme.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
