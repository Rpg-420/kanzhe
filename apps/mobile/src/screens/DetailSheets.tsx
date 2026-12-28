/**
 * Full-screen sheet for an artist, an album or a playlist — prototype
 * `scr-album` / `scr-artist` / `scr-playlist` styling.
 *
 * One component, three data sources: an artist comes from `/artists/by-id`, an
 * album from `/albums/detail`, a playlist from `/playlists/:id`. Data fetching,
 * invite, follow, radio and direct-download behaviour are unchanged.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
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
import { Skeleton } from '../ui';
import { FONT, GUTTER, safeBottomInset, safeTopInset } from '../ui/tokens';
import { ActionBtn, ArtistPill, CardBox, Pill, RailItem, RoundBtn, ScreenHead, SecRow } from '../ui/proto';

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
  const { lang, isRTL, alignStart, m, num } = useAppLang();
  const { theme } = useAppTheme();
  const fa = lang === 'fa';
  const [loading, setLoading] = useState(false);
  const [artistInfo, setArtistInfo] = useState<ArtistInfo | null>(null);
  const [similarArtists, setSimilarArtists] = useState<ArtistInfo[]>([]);
  const [remoteTracks, setRemoteTracks] = useState<Track[] | null>(null);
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

  const styles = useMemo(
    () =>
      StyleSheet.create({
        root: { flex: 1, backgroundColor: theme.bg },
        body: {
          paddingHorizontal: GUTTER,
          paddingTop: safeTopInset(8),
          paddingBottom: safeBottomInset(28),
          gap: 12,
        },
        hero: { flexDirection: 'row', alignItems: 'flex-end', gap: 13, paddingTop: 2 },
        heroInfo: { flex: 1, minWidth: 0, gap: 4 },
        kind: { color: theme.accentText, fontFamily: FONT.bold, fontSize: 10, textAlign: alignStart },
        heroTitle: { color: theme.fg, fontFamily: FONT.black, fontSize: 19, lineHeight: 25, textAlign: alignStart },
        heroSub: { color: theme.muted, fontFamily: FONT.regular, fontSize: 11, textAlign: alignStart },
        heroBio: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10.5, lineHeight: 17, textAlign: alignStart },
        artistHero: { alignItems: 'center', gap: 7, paddingTop: 4 },
        artistAva: {
          width: 96,
          height: 96,
          borderRadius: 999,
          padding: 3,
          borderWidth: 2,
          borderColor: theme.accent,
          alignItems: 'center',
          justifyContent: 'center',
        },
        artistName: { color: theme.fg, fontFamily: FONT.black, fontSize: 20, textAlign: 'center' },
        artistSub: { color: theme.muted, fontFamily: FONT.regular, fontSize: 11, textAlign: 'center' },
        actions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
        inviteChip: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
          alignSelf: 'flex-start',
          paddingHorizontal: 10,
          paddingVertical: 4,
          borderRadius: 999,
          backgroundColor: theme.accentSoft,
          borderWidth: 1,
          borderColor: theme.accent,
        },
        inviteText: { color: theme.accentText, fontFamily: FONT.semi, fontSize: 10 },
        notice: {
          color: theme.accentText,
          fontFamily: FONT.semi,
          fontSize: 11,
          lineHeight: 18,
          backgroundColor: theme.accentSoft,
          paddingHorizontal: 12,
          paddingVertical: 9,
          borderRadius: 11,
          textAlign: alignStart,
        },
        trackCard: { paddingHorizontal: 12, paddingVertical: 5 },
        trackItem: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 10 },
        trackRow: {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 9,
          paddingVertical: 8,
          paddingHorizontal: 4,
          borderRadius: 10,
          minHeight: 52,
        },
        trackNum: { width: 22, textAlign: 'center', color: theme.muted, fontFamily: FONT.regular, fontSize: 11 },
        trackTitle: { color: theme.fg, fontFamily: FONT.semi, fontSize: 12.5, textAlign: alignStart },
        trackSub: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10, textAlign: alignStart, marginTop: 1 },
        trackDur: { color: theme.muted, fontFamily: FONT.regular, fontSize: 10.5, fontVariant: ['tabular-nums'] },
        empty: { alignItems: 'center', paddingVertical: 36, gap: 6 },
        emptyText: { color: theme.muted, fontFamily: FONT.regular, fontSize: 11 },
        skeletonList: { paddingHorizontal: 12, gap: 8 },
        secWrap: { marginHorizontal: -GUTTER },
        railContent: { gap: 10, paddingHorizontal: GUTTER, paddingVertical: 2 },
        about: {
          padding: 12,
          borderRadius: 13,
          backgroundColor: theme.card,
          borderWidth: 1,
          borderColor: theme.border,
          gap: 3,
        },
        aboutTitle: { color: theme.fg, fontFamily: FONT.bold, fontSize: 12, textAlign: alignStart },
        aboutText: { color: theme.muted, fontFamily: FONT.regular, fontSize: 11.5, lineHeight: 20, textAlign: alignStart },
      }),
    [theme, alignStart],
  );

  const isArtist = target?.kind === 'artist';
  const canPlay = list.length > 0;

  return (
    <Modal visible={Boolean(target)} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <View style={[styles.root, directionStyle(isRTL)]}>
        <FlatList
          style={{ flex: 1 }}
          contentContainerStyle={styles.body}
          data={loading ? [] : list}
          keyExtractor={(item, idx) => `${item.id}-${idx}`}
          showsVerticalScrollIndicator={false}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={7}
          removeClippedSubviews
          renderItem={({ item, index: idx }) => {
            const active = item.id === currentTrackId;
            return (
              <Pressable
                onPress={() => onPlayTrack(item, list)}
                style={({ pressed }) => [
                  styles.trackRow,
                  styles.trackItem,
                  { backgroundColor: theme.card, borderColor: theme.border },
                  active && { backgroundColor: theme.accentSoft, borderColor: theme.accent },
                  pressed && !active && { backgroundColor: theme.surfaceElevated },
                ]}
              >
                {active ? (
                  <View style={{ width: 22, alignItems: 'center' }}>
                    <Ionicons name="volume-medium" size={14} color={theme.accentText} />
                  </View>
                ) : (
                  <Text style={styles.trackNum}>{num(idx + 1)}</Text>
                )}
                <CoverArt uri={absoluteUrl(item.coverUrl)} size={40} radius={8} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={[styles.trackTitle, active && { color: theme.accentText }]}>
                    {normalizePersian(item.title)}
                  </Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
                    {splitCreditLine(item.artistName).map((name, creditIndex, all) => (
                      <React.Fragment key={`${item.id}-credit-${creditIndex}`}>
                        <Pressable hitSlop={8} onPress={() => onOpenTarget({ kind: 'artist', artistName: name })}>
                          <Text numberOfLines={1} style={styles.trackSub}>
                            {normalizePersian(name)}
                          </Text>
                        </Pressable>
                        {creditIndex < all.length - 1 ? (
                          <Text style={styles.trackSub}>{m.creditSeparator}</Text>
                        ) : null}
                      </React.Fragment>
                    ))}
                  </View>
                </View>
                <Text style={styles.trackDur}>{clock(item.duration, fa)}</Text>
              </Pressable>
            );
          }}
          ListHeaderComponent={
            <>
          <ScreenHead
            title={kindLabel}
            onBack={onClose}
            actions={
              target?.kind === 'playlist' && token ? (
                <RoundBtn
                  name="person-add-outline"
                  onPress={() => void shareInvite()}
                  accessibilityLabel={m.inviteCode}
                />
              ) : undefined
            }
          />

          {isArtist ? (
            <View style={styles.artistHero}>
              <View style={styles.artistAva}>
                <CoverArt uri={coverUri} size={86} radius={43} />
              </View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                <Text style={styles.artistName} numberOfLines={2}>{headerTitle}</Text>
                {artistInfo?.verified ? (
                  <Ionicons name="checkmark-circle" size={16} color={theme.accentText} />
                ) : null}
              </View>
              <Text style={styles.artistSub}>{headerSubtitle}</Text>
              <View style={[styles.actions, { justifyContent: 'center' }]}>
                <ActionBtn
                  variant="primary"
                  icon="play"
                  label={m.playAction}
                  disabled={!canPlay}
                  onPress={() => {
                    if (list.length > 0) { onPlayTrack(list[0]!, list); onClose(); }
                  }}
                />
                {artistInfo?.id && token ? (
                  <RoundBtn
                    name={following ? 'checkmark' : 'person-add-outline'}
                    active={following}
                    onPress={() => void toggleFollow()}
                    accessibilityLabel={following ? m.followingState : m.followAction}
                  />
                ) : null}
                {canPlay ? (
                  <RoundBtn
                    name="radio-outline"
                    onPress={() => void startArtistRadio()}
                    accessibilityLabel={m.radioAction}
                  />
                ) : null}
              </View>
              {inviteCode ? (
                <View style={styles.inviteChip}>
                  <Ionicons name="key-outline" size={12} color={theme.accentText} />
                  <Text style={styles.inviteText}>
                    {m.inviteCodeLabel} <Text style={{ fontFamily: FONT.bold }}>{inviteCode}</Text>
                  </Text>
                </View>
              ) : null}
            </View>
          ) : (
            <View style={styles.hero}>
              <View style={{ borderRadius: 16, borderWidth: 1, borderColor: theme.border, overflow: 'hidden' }}>
                <CoverArt uri={coverUri} size={112} radius={15} />
              </View>
              <View style={styles.heroInfo}>
                <Text style={styles.kind}>{kindLabel}</Text>
                <Text numberOfLines={2} style={styles.heroTitle}>{headerTitle}</Text>
                <Text style={styles.heroSub}>{headerSubtitle}</Text>
                {artistInfo?.bio ? (
                  <Text numberOfLines={2} style={styles.heroBio}>{normalizePersian(artistInfo.bio)}</Text>
                ) : null}
                {target?.kind === 'playlist' ? (
                  <Pill label={m.kindPlaylist} icon="heart-outline" />
                ) : null}
                {inviteCode ? (
                  <View style={styles.inviteChip}>
                    <Ionicons name="key-outline" size={12} color={theme.accentText} />
                    <Text style={styles.inviteText}>
                      {m.inviteCodeLabel} <Text style={{ fontFamily: FONT.bold }}>{inviteCode}</Text>
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>
          )}

          {!isArtist ? (
            <View style={styles.actions}>
              <Pressable
                onPress={() => {
                  if (list.length > 0) { onPlayTrack(list[0]!, list); onClose(); }
                }}
                disabled={!canPlay}
                accessibilityRole="button"
                accessibilityLabel={m.playAction}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 7,
                  minHeight: 44,
                  paddingHorizontal: 18,
                  borderRadius: 999,
                  backgroundColor: theme.fg,
                  opacity: canPlay ? (pressed ? 0.82 : 1) : 0.42,
                })}
              >
                <Ionicons name="play" size={15} color={theme.bg} />
                <Text style={{ color: theme.bg, fontFamily: FONT.black, fontSize: 12 }}>{m.playAction}</Text>
              </Pressable>
              <RoundBtn
                name="shuffle"
                onPress={() => { if (list.length > 0) { onPlayShuffle(list); onClose(); } }}
                accessibilityLabel={m.shuffleAction}
                disabled={!canPlay}
              />
              {canPlay ? (
                <RoundBtn
                  name="radio-outline"
                  onPress={() => void startArtistRadio()}
                  accessibilityLabel={m.radioAction}
                />
              ) : null}
              <RoundBtn
                name={dlProgress ? 'cloud-download' : 'cloud-download-outline'}
                onPress={() => void downloadAll()}
                accessibilityLabel={m.offline}
                disabled={!canPlay || dlProgress !== null}
              />
            </View>
          ) : null}

          {dlProgress || dlNote ? (
            <Text style={styles.notice}>
              {dlProgress ? formatAppString(m.downloading, { progress: dlProgress }) : dlNote}
            </Text>
          ) : null}

          {/* Discography — the shelf that makes an artist look like an artist */}
          {artistAlbums.length > 0 ? (
            <View style={{ gap: 6 }}>
              <SecRow title={m.albums} trailing={num(artistAlbums.length)} />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.secWrap}
                contentContainerStyle={styles.railContent}
              >
                {artistAlbums.map((album) => (
                  <RailItem
                    key={album.title}
                    uri={album.coverUrl ? absoluteUrl(album.coverUrl) : undefined}
                    width={112}
                    title={normalizePersian(album.title)}
                    sub={`${num(album.trackCount)} ${m.tracksUnit}`}
                    onPress={() => onOpenTarget({ kind: 'album', artistName: album.artistName, albumTitle: album.title })}
                  />
                ))}
              </ScrollView>
            </View>
          ) : null}

          {artistInfo?.bio && isArtist ? (
            <View style={styles.about}>
              <Text style={styles.aboutTitle}>{m.kindArtist}</Text>
              <Text style={styles.aboutText}>{normalizePersian(artistInfo.bio)}</Text>
            </View>
          ) : null}

          {loading ? (
            <CardBox style={styles.trackCard}>
              <View style={{ gap: 6 }}>
                {[0, 1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} height={44} width="100%" radius={10} />
                ))}
              </View>
            </CardBox>
          ) : list.length === 0 ? (
            <View style={styles.empty}>
              <Ionicons name="disc-outline" size={30} color={theme.muted} />
              <Text style={styles.emptyText}>{m.noTracksFound}</Text>
            </View>
          ) : null}
            </>
          }
          ListFooterComponent={
            <>
          {/* Similar artists */}
          {similarArtists.length > 0 ? (
            <View style={{ gap: 6 }}>
              <SecRow title={m.similarArtists} trailing={num(similarArtists.length)} />
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                style={styles.secWrap}
                contentContainerStyle={styles.railContent}
              >
                {similarArtists.map((sim) => (
                  <ArtistPill
                    key={sim.id}
                    uri={sim.avatarUrl ? absoluteUrl(sim.avatarUrl) : undefined}
                    name={normalizePersian(sim.name)}
                    sub={m.kindArtist}
                    onPress={() => onOpenTarget({ kind: 'artist', artistName: sim.name, artistId: sim.id })}
                  />
                ))}
              </ScrollView>
            </View>
          ) : null}
            </>
          }
        />
      </View>
    </Modal>
  );
}
