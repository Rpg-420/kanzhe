/**
 * Full-screen sheet for an artist, an album or a playlist.
 *
 * One component, three data sources: an artist comes from `/artists/by-id`, an
 * album from `/albums/detail` (the archive groups by album title — filtering the
 * catalogue in the client showed only the handful of rows the app happened to have
 * loaded), a playlist from `/playlists/:id`.
 *
 * The previous version rendered the "invite" button inside the track loop, so a
 * playlist of forty songs showed forty invite buttons between the rows. Invite is a
 * single action in the header now, and the list is just rows.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '../ui/Icon';
import type { Track } from '@kanzhe/core';
import { absoluteUrl, apiUrl } from '../config';
import { CoverArt } from '../CoverArt';
import { downloadTrackDirect } from '../direct-downloads';
import { directionStyle, formatAppString, useAppLang } from '../i18n';
import { normalizePersian, toPersianDigits } from '../persian';
import { splitCreditLine } from '../credits';
import { useAppTheme } from '../theme';
import { authHeader } from '../api';
import { IconButton, SectionHeader } from '../ui';
import { FONT, GUTTER, RADIUS, SPACE, TYPE, safeTopInset, safeBottomInset, typeStyle } from '../ui/tokens';

export type DetailTarget =
  | { kind: 'artist'; artistName: string; artistId?: string | null }
  | { kind: 'album'; artistName: string; albumTitle: string }
  | { kind: 'playlist'; playlistId: string; playlistName: string };

interface ArtistInfo {
  id: string;
  name: string;
  bio?: string | null;
  avatarUrl?: string | null;
  verified?: boolean;
  totalTracks?: number;
}

export interface DetailSheetModalProps {
  target: DetailTarget | null;
  tracks: Track[];
  currentTrackId?: string;
  token: string | null;
  onClose: () => void;
  onPlayTrack: (track: Track, list: Track[]) => void;
  onPlayShuffle: (list: Track[]) => void;
  onOpenTarget: (next: DetailTarget) => void;
}

const clock = (seconds: number, fa = true): string => {
  if (!seconds || seconds <= 0) return '';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  const text = `${m}:${String(s).padStart(2, '0')}`;
  return fa ? toPersianDigits(text) : text;
};

export function DetailSheetModal({
  target,
  tracks,
  currentTrackId,
  token,
  onClose,
  onPlayTrack,
  onPlayShuffle,
  onOpenTarget,
}: DetailSheetModalProps) {
  const { lang, isRTL, rowDir, alignStart, m, num } = useAppLang();
  const { theme } = useAppTheme();
  const [loading, setLoading] = useState(false);
  const [artistInfo, setArtistInfo] = useState<ArtistInfo | null>(null);
  const [similarArtists, setSimilarArtists] = useState<ArtistInfo[]>([]);
  const [remoteTracks, setRemoteTracks] = useState<Track[] | null>(null);
  const [radioBusy, setRadioBusy] = useState(false);
  const [following, setFollowing] = useState(false);
  const [dlProgress, setDlProgress] = useState<string | null>(null);
  const [dlNote, setDlNote] = useState('');
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [albumMeta, setAlbumMeta] = useState<{ releaseYear?: number | null; totalDuration?: number } | null>(null);
  /** The artist's own albums — a discography shelf, not a filter over loaded tracks. */
  const [artistAlbums, setArtistAlbums] = useState<
    Array<{ title: string; trackCount: number; coverUrl: string | null; artistName: string }>
  >([]);

  useEffect(() => {
    if (!artistInfo?.id || !token) { setFollowing(false); return; }
    void fetch(apiUrl('/api/v1/follows'), { headers: { ...authHeader(token) } })
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { artists?: Array<{ id: string }> } | null) => {
        if (Array.isArray(d?.artists)) setFollowing(d.artists.some((a) => a.id === artistInfo.id));
      })
      .catch(() => {});
  }, [artistInfo?.id, token]);

  async function toggleFollow() {
    if (!artistInfo?.id || !token) return;
    const method = following ? 'DELETE' : 'POST';
    setFollowing(!following);
    try {
      const res = await fetch(apiUrl(`/api/v1/artists/${encodeURIComponent(artistInfo.id)}/follow`), {
        method,
        headers: { ...authHeader(token) },
      });
      if (!res.ok) setFollowing(following);
    } catch {
      setFollowing(following);
    }
  }

  /** One invite per sheet, not one per row. */
  async function shareInvite() {
    if (!token || target?.kind !== 'playlist') return;
    try {
      const res = await fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(target.playlistId)}/invite`), {
        method: 'POST',
        headers: { ...authHeader(token) },
      });
      const d = (res.ok ? await res.json() : null) as { code?: string; joinCode?: string } | null;
      const code = d?.code ?? d?.joinCode ?? null;
      if (code) setInviteCode(code);
    } catch {
      /* offline: the chip simply stays hidden */
    }
  }

  useEffect(() => {
    if (!target) {
      setArtistInfo(null);
      setSimilarArtists([]);
      setRemoteTracks(null);
      setAlbumMeta(null);
      setArtistAlbums([]);
      setInviteCode(null);
      return;
    }
    let active = true;
    setInviteCode(null);

    if (target.kind === 'artist' && !target.artistId) {
      // A credit line tapped from a track row has a name but no id; the server
      // resolves a name to its own artist row, so each name lands on its page.
      setLoading(true);
      void fetch(apiUrl(`/api/v1/artists/by-slug/${encodeURIComponent(target.artistName)}?limit=60`))
        .then((r) => (r.ok ? r.json() : null))
        .then((d: {
          artist?: ArtistInfo;
          tracks?: Track[];
          similarArtists?: ArtistInfo[];
          albums?: Array<{ title: string; trackCount: number; coverUrl: string | null; artistName: string }>;
        } | null) => {
          if (!active || !d?.artist) return;
          setArtistInfo(d.artist);
          setRemoteTracks(Array.isArray(d.tracks) ? d.tracks : null);
          setSimilarArtists(Array.isArray(d.similarArtists) ? d.similarArtists : []);
          setArtistAlbums(Array.isArray(d.albums) ? d.albums : []);
        })
        .catch(() => {})
        .finally(() => { if (active) setLoading(false); });
    } else if (target.kind === 'artist' && target.artistId) {
      setLoading(true);
      void fetch(apiUrl(`/api/v1/artists/by-id/${encodeURIComponent(target.artistId)}`))
        .then((r) => (r.ok ? r.json() : null))
        .then((d: {
          artist?: ArtistInfo;
          tracks?: Track[];
          similarArtists?: ArtistInfo[];
          albums?: Array<{ title: string; trackCount: number; coverUrl: string | null; artistName: string }>;
        } | null) => {
          if (!active || !d) return;
          setArtistInfo(d.artist ?? null);
          setRemoteTracks(Array.isArray(d.tracks) ? d.tracks : null);
          setSimilarArtists(Array.isArray(d.similarArtists) ? d.similarArtists : []);
          setArtistAlbums(Array.isArray(d.albums) ? d.albums : []);
        })
        .catch(() => {})
        .finally(() => { if (active) setLoading(false); });
    } else if (target.kind === 'album') {
      setLoading(true);
      const qs = new URLSearchParams({ title: target.albumTitle, artist: target.artistName });
      void fetch(apiUrl(`/api/v1/albums/detail?${qs.toString()}`))
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { album?: { releaseYear?: number | null; totalDuration?: number }; tracks?: Track[] } | null) => {
          if (!active) return;
          setRemoteTracks(Array.isArray(d?.tracks) ? d.tracks : []);
          setAlbumMeta(d?.album ? { releaseYear: d.album.releaseYear, totalDuration: d.album.totalDuration } : null);
        })
        .catch(() => {})
        .finally(() => { if (active) setLoading(false); });
    } else if (target.kind === 'playlist') {
      setLoading(true);
      const headers: Record<string, string> = token ? { ...authHeader(token) } : {};
      void fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(target.playlistId)}`), { headers })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { playlist?: { items?: Array<{ track?: Track }> } } | null) => {
          if (!active) return;
          const items = (d?.playlist?.items ?? []).map((it) => it.track).filter(Boolean) as Track[];
          setRemoteTracks(items);
        })
        .catch(() => {})
        .finally(() => { if (active) setLoading(false); });
    } else {
      setArtistInfo(null);
      setSimilarArtists([]);
      setRemoteTracks(null);
      setAlbumMeta(null);
    }

    return () => { active = false; };
  }, [target, token]);

  const list = useMemo(() => {
    if (!target) return [];
    if (remoteTracks) return remoteTracks;
    if (target.kind === 'album') {
      return tracks.filter((t) => t.albumTitle === target.albumTitle && t.artistName === target.artistName);
    }
    if (target.kind === 'artist') {
      return tracks.filter((t) => t.artistName === target.artistName);
    }
    return [];
  }, [remoteTracks, target, tracks]);

  const headerTitle = useMemo(() => {
    if (!target) return '';
    if (target.kind === 'artist') return normalizePersian(artistInfo?.name ?? target.artistName);
    if (target.kind === 'album') return normalizePersian(target.albumTitle);
    return normalizePersian(target.playlistName);
  }, [artistInfo?.name, target]);

  const kindLabel = target?.kind === 'artist' ? m.kindArtist : target?.kind === 'album' ? m.kindAlbum : m.kindPlaylist;

  const headerSubtitle = useMemo(() => {
    if (!target) return '';
    const count = target.kind === 'artist' ? artistInfo?.totalTracks ?? list.length : list.length;
    const minutes = Math.round((albumMeta?.totalDuration ?? list.reduce((sum, t) => sum + (t.duration || 0), 0)) / 60);
    const bits = [`${num(count)} ${m.tracksUnit}`];
    if (minutes > 0) bits.push(`${num(minutes)} ${m.minutesUnit}`);
    if (albumMeta?.releaseYear) bits.push(num(albumMeta.releaseYear));
    if (target.kind === 'album') bits.push(normalizePersian(target.artistName));
    return bits.join(' · ');
  }, [albumMeta, artistInfo?.totalTracks, list, target, m, num]);

  const coverUri = useMemo(() => {
    if (target?.kind === 'artist' && artistInfo?.avatarUrl) return absoluteUrl(artistInfo.avatarUrl);
    const firstWithCover = list.find((t) => Boolean(t.coverUrl));
    return firstWithCover ? absoluteUrl(firstWithCover.coverUrl) : undefined;
  }, [artistInfo?.avatarUrl, list, target?.kind]);

  async function startArtistRadio() {
    const seed = list[0];
    if (!seed) return;
    setRadioBusy(true);
    try {
      const res = await fetch(apiUrl(`/api/v1/tracks/${encodeURIComponent(seed.id)}/radio`));
      if (res.ok) {
        const d = (await res.json()) as { tracks?: Track[] };
        if (d.tracks?.length) {
          onPlayTrack(d.tracks[0]!, d.tracks);
          onClose();
          return;
        }
      }
      onPlayShuffle(list);
    } catch {
      onPlayShuffle(list);
    } finally {
      setRadioBusy(false);
    }
  }

  async function downloadAll() {
    if (dlProgress !== null || list.length === 0) return;
    const headers: Record<string, string> = token ? { ...authHeader(token) } : {};
    let done = 0;
    let failed = 0;
    setDlNote('');
    for (let i = 0; i < list.length; i += 1) {
      setDlProgress(`${num(i + 1)}/${num(list.length)}`);
      try {
        await downloadTrackDirect(list[i]!, headers);
        done += 1;
      } catch {
        failed += 1;
      }
    }
    setDlProgress(null);
    setDlNote(failed === 0
      ? formatAppString(m.savedAll, { n: num(done) })
      : formatAppString(m.savedPartial, { done: num(done), total: num(list.length), failed: num(failed) }));
    setTimeout(() => setDlNote(''), 5000);
  }

  return (
    <Modal visible={Boolean(target)} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[{ flex: 1, backgroundColor: theme.bg }, directionStyle(isRTL)]}>
        <LinearGradient colors={[theme.accentSoft, theme.bg]} style={StyleSheet.absoluteFill} />

        {/* Header */}
        <View style={{ flexDirection: rowDir, alignItems: 'center', paddingHorizontal: SPACE.sm, paddingTop: safeTopInset(6), paddingBottom: SPACE.xs }}>
          <IconButton name={isRTL ? 'chevron-forward' : 'chevron-back'} size={48} iconSize={22} tone="ghost" onPress={onClose} accessibilityLabel={m.close} />
          <Text style={{ flex: 1, textAlign: alignStart, color: theme.fg, fontSize: 15, fontFamily: FONT.bold }}>
            {kindLabel}
          </Text>
          {target?.kind === 'playlist' && token ? (
            <IconButton name="person-add-outline" size={48} iconSize={19} tone="ghost" onPress={() => void shareInvite()} accessibilityLabel={m.inviteCode} />
          ) : (
            <View style={{ width: 48 }} />
          )}
        </View>

        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: safeBottomInset(24) }} showsVerticalScrollIndicator={false}>
          {/* Hero: cover and metadata side by side, like the rest of the app. */}
          <View style={{ flexDirection: rowDir, alignItems: 'center', paddingHorizontal: GUTTER, paddingTop: SPACE.xs, gap: 14 }}>
            <CoverArt uri={coverUri} size={132} radius={target?.kind === 'artist' ? 66 : 16} />
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <Text style={{ color: theme.accentText, fontSize: 10.5, fontFamily: FONT.semi, textAlign: alignStart }}>
                {kindLabel}
              </Text>
              <Text numberOfLines={2} style={{ color: theme.fg, fontSize: 19, fontFamily: FONT.black, lineHeight: 26, textAlign: alignStart }}>
                {headerTitle}
              </Text>
              <Text style={{ color: theme.muted, fontSize: 11.5, fontFamily: FONT.regular, textAlign: alignStart }}>{headerSubtitle}</Text>
              {artistInfo?.bio ? (
                <Text numberOfLines={2} style={{ color: theme.muted, fontSize: 11, fontFamily: FONT.regular, textAlign: alignStart, opacity: 0.9 }}>
                  {normalizePersian(artistInfo.bio)}
                </Text>
              ) : null}
              {inviteCode ? (
                <View style={{ flexDirection: rowDir, alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 4, borderRadius: RADIUS.pill, backgroundColor: theme.accentSoft, alignSelf: 'flex-start' }}>
                  <Ionicons name="key-outline" size={13} color={theme.accent} />
                  <Text style={{ ...typeStyle(TYPE.micro), color: theme.accent, fontFamily: FONT.semi }}>
                    {m.inviteCodeLabel}<Text style={{ fontFamily: FONT.bold }}>{inviteCode}</Text>
                  </Text>
                </View>
              ) : null}
            </View>
          </View>

          <View style={{ paddingHorizontal: GUTTER, paddingTop: SPACE.md, gap: SPACE.sm }}>
            {/* Primary actions */}
            <View style={{ flexDirection: rowDir, alignItems: 'center', gap: SPACE.sm }}>
              <Pressable
                onPress={() => {
                  if (list.length > 0) { onPlayTrack(list[0]!, list); onClose(); }
                }}
                style={{
                  flexDirection: rowDir,
                  alignItems: 'center',
                  gap: 8,
                  paddingHorizontal: SPACE.xl,
                  paddingVertical: 12,
                  borderRadius: RADIUS.pill,
                  backgroundColor: theme.accent,
                }}
              >
                <Ionicons name="play" size={17} color={theme.onAccent} />
                <Text style={{ ...typeStyle(TYPE.bodyStrong), color: theme.onAccent }}>{m.playAction}</Text>
              </Pressable>
              <Pressable
                onPress={() => { if (list.length > 0) { onPlayShuffle(list); onClose(); } }}
                style={[styles.ghostPill, { borderColor: theme.border }]}
              >
                <Ionicons name="shuffle" size={17} color={theme.fg} />
                <Text style={{ ...typeStyle(TYPE.caption), color: theme.fg }}>{m.shuffleAction}</Text>
              </Pressable>
            </View>

            {/* Secondary actions */}
            <View style={{ flexDirection: rowDir, alignItems: 'center', gap: SPACE.sm, flexWrap: 'wrap', justifyContent: 'flex-start' }}>
              {target?.kind === 'artist' && artistInfo?.id && token ? (
                <Pressable
                  onPress={() => void toggleFollow()}
                  style={[styles.ghostPill, { borderColor: following ? theme.accent : theme.border }]}
                >
                  <Ionicons name={following ? 'person-remove-outline' : 'person-add-outline'} size={15} color={following ? theme.accent : theme.fg} />
                  <Text style={{ ...typeStyle(TYPE.micro), color: following ? theme.accent : theme.fg }}>
                    {following ? m.followingState : m.followAction}
                  </Text>
                </Pressable>
              ) : null}
              {/* A station is not just for artists: an album is a mood too, and the
                  radio engine seeds from any track. */}
              {list.length > 0 ? (
                <Pressable onPress={() => void startArtistRadio()} style={[styles.ghostPill, { borderColor: theme.border }]}>
                  {radioBusy ? <ActivityIndicator size="small" color={theme.accent} /> : <Ionicons name="radio-outline" size={15} color={theme.accent} />}
                  <Text style={{ ...typeStyle(TYPE.micro), color: theme.accent }}>{m.radioAction}</Text>
                </Pressable>
              ) : null}
              {list.length > 0 ? (
                <Pressable onPress={() => void downloadAll()} style={[styles.ghostPill, { borderColor: theme.border }]}>
                  <Ionicons name="cloud-download-outline" size={15} color={theme.muted} />
                  <Text style={{ ...typeStyle(TYPE.micro), color: theme.muted }}>
                    {dlProgress ? formatAppString(m.downloading, { progress: dlProgress }) : (dlNote || m.offline)}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>

          {/* Discography — the shelf that makes an artist look like an artist */}
          {artistAlbums.length > 0 ? (
            <View style={{ marginBottom: SPACE.md }}>
              <SectionHeader title={m.albums} icon="disc-outline" />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: SPACE.md, paddingHorizontal: SPACE.lg, paddingTop: SPACE.sm }}
              >
                {artistAlbums.map((album) => (
                  <Pressable
                    key={album.title}
                    onPress={() => onOpenTarget({ kind: 'album', artistName: album.artistName, albumTitle: album.title })}
                    style={styles.discItem}
                    accessibilityLabel={normalizePersian(album.title)}
                  >
                    <CoverArt uri={album.coverUrl ? absoluteUrl(album.coverUrl) : undefined} size={112} radius={RADIUS.md} />
                    <Text numberOfLines={1} style={{ ...typeStyle(TYPE.caption), color: theme.fg, textAlign: alignStart }}>
                      {normalizePersian(album.title)}
                    </Text>
                    <Text style={{ ...typeStyle(TYPE.micro), color: theme.muted, textAlign: alignStart }}>
                      {num(album.trackCount)} {m.tracksUnit}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ) : null}

          {/* Rows */}
          {loading ? (
            <ActivityIndicator color={theme.accent} style={{ marginTop: SPACE.xxl }} />
          ) : list.length === 0 ? (
            <View style={{ alignItems: 'center', paddingTop: SPACE.xxl, gap: 6 }}>
              <Ionicons name="disc-outline" size={30} color={theme.muted} />
              <Text style={{ ...typeStyle(TYPE.caption), color: theme.muted }}>{m.noTracksFound}</Text>
            </View>
          ) : (
            <View style={styles.rowList}>
              {list.map((item, idx) => {
                const active = item.id === currentTrackId;
                return (
                  <Pressable
                    key={`${item.id}-${idx}`}
                    onPress={() => onPlayTrack(item, list)}
                    style={({ pressed }) => [
                      styles.trackRow,
                      { flexDirection: rowDir },
                      active && { backgroundColor: theme.accentSoft },
                      pressed && !active && { backgroundColor: theme.surfaceElevated },
                    ]}
                  >
                    {/* A `▶` glyph is clipped by its own advance width in the number
                        column and reads as a smudge; a real icon sits where it should. */}
                    {active ? (
                      <View style={{ width: 20, alignItems: 'center' }}>
                        <Ionicons name="volume-medium" size={15} color={theme.accent} />
                      </View>
                    ) : (
                      <Text style={{ width: 20, ...typeStyle(TYPE.micro), color: theme.muted, textAlign: 'center' }}>
                        {num(idx + 1)}
                      </Text>
                    )}
                    <CoverArt uri={absoluteUrl(item.coverUrl)} size={44} radius={RADIUS.xs} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={{ ...typeStyle(TYPE.bodyStrong), color: active ? theme.accent : theme.fg, textAlign: alignStart }}>
                        {normalizePersian(item.title)}
                      </Text>
                      <View style={{ flexDirection: rowDir, flexWrap: 'wrap', alignItems: 'center', marginTop: 1 }}>
                        {splitCreditLine(item.artistName).map((name, creditIndex, all) => (
                          <React.Fragment key={`${item.id}-credit-${creditIndex}`}>
                            <Pressable hitSlop={8} onPress={() => onOpenTarget({ kind: 'artist', artistName: name })}>
                              <Text numberOfLines={1} style={{ ...typeStyle(TYPE.micro), color: theme.muted }}>
                                {normalizePersian(name)}
                              </Text>
                            </Pressable>
                            {creditIndex < all.length - 1 ? (
                              <Text style={{ ...typeStyle(TYPE.micro), color: theme.muted }}>{m.creditSeparator}</Text>
                            ) : null}
                          </React.Fragment>
                        ))}
                      </View>
                    </View>
                    <Text style={{ ...typeStyle(TYPE.micro), color: theme.muted }}>{clock(item.duration, lang === 'fa')}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {/* Similar artists */}
          {similarArtists.length > 0 ? (
            <View style={{ marginTop: SPACE.xl }}>
              <SectionHeader title={m.similarArtists} icon="people-outline" />
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: SPACE.md, paddingHorizontal: SPACE.lg, paddingTop: SPACE.sm }}>
                {similarArtists.map((sim) => (
                  <Pressable
                    key={sim.id}
                    onPress={() => onOpenTarget({ kind: 'artist', artistName: sim.name, artistId: sim.id })}
                    style={styles.simItem}
                    accessibilityLabel={normalizePersian(sim.name)}
                  >
                    <CoverArt uri={sim.avatarUrl ? absoluteUrl(sim.avatarUrl) : undefined} size={78} radius={39} />
                    <Text numberOfLines={1} style={{ ...typeStyle(TYPE.micro), color: theme.fg, textAlign: 'center' }}>
                      {normalizePersian(sim.name)}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            </View>
          ) : null}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  discItem: { width: 112, gap: SPACE.xs },
  simItem: { alignItems: 'center', width: 84, gap: SPACE.xs },
  rowList: {
    paddingHorizontal: SPACE.sm,
    paddingTop: SPACE.lg,
    gap: 0,
  },
  trackRow: {
    alignItems: 'center',
    gap: SPACE.md,
    paddingVertical: SPACE.sm,
    paddingHorizontal: SPACE.sm,
    borderRadius: RADIUS.sm,
    minHeight: 52,
  },
  ghostPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: SPACE.md,
    paddingVertical: 8,
    borderRadius: RADIUS.pill,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
