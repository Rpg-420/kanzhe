/**
 * Full-screen detail sheets for Artist, Album, and Playlist views.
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
import { Ionicons } from '@expo/vector-icons';
import type { Track } from '@jamiomusic/core';
import { absoluteUrl, apiUrl } from '../config';
import { CoverArt } from '../CoverArt';
import { downloadTrackDirect } from '../direct-downloads';
import { useAppLang } from '../i18n';
import { normalizePersian, toPersianDigits } from '../persian';
import { useAppTheme, type Theme } from '../theme';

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
  const { rowDir, alignStart } = useAppLang();
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme, rowDir, alignStart), [theme, rowDir, alignStart]);
  const [loading, setLoading] = useState(false);
  const [artistInfo, setArtistInfo] = useState<ArtistInfo | null>(null);
  const [similarArtists, setSimilarArtists] = useState<ArtistInfo[]>([]);
  const [remoteTracks, setRemoteTracks] = useState<Track[] | null>(null);
  const [radioBusy, setRadioBusy] = useState(false);
  const [following, setFollowing] = useState(false);
  const [dlProgress, setDlProgress] = useState<string | null>(null);
  const [inviteCode, setInviteCode] = useState<string | null>(null);

  useEffect(() => {
    if (!artistInfo?.id || !token) { setFollowing(false); return; }
    void fetch(apiUrl('/api/v1/follows'), { headers: { authorization: `Bearer ${token}` } })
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
        headers: { authorization: `Bearer ${token}` },
      });
      if (!res.ok) setFollowing(following);
    } catch {
      setFollowing(following);
    }
  }

  useEffect(() => {
    if (!target) {
      setArtistInfo(null);
      setSimilarArtists([]);
      setRemoteTracks(null);
      return;
    }

    let active = true;
    if (target.kind === 'artist' && target.artistId) {
      setLoading(true);
      void fetch(apiUrl(`/api/v1/artists/by-id/${encodeURIComponent(target.artistId)}`))
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { artist?: ArtistInfo; tracks?: Track[]; similarArtists?: ArtistInfo[] } | null) => {
          if (!active || !d) return;
          setArtistInfo(d.artist ?? null);
          setRemoteTracks(Array.isArray(d.tracks) ? d.tracks : null);
          setSimilarArtists(Array.isArray(d.similarArtists) ? d.similarArtists : []);
        })
        .catch(() => {})
        .finally(() => { if (active) setLoading(false); });
    } else if (target.kind === 'playlist') {
      setLoading(true);
      const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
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
    }

    return () => { active = false; };
  }, [target, token]);

  const list = useMemo(() => {
    if (!target) return [];
    if (remoteTracks) return remoteTracks;
    if (target.kind === 'album') {
      return tracks.filter(
        (t) => t.albumTitle === target.albumTitle && t.artistName === target.artistName,
      );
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

  const headerSubtitle = useMemo(() => {
    if (!target) return '';
    if (target.kind === 'artist') {
      const count = artistInfo?.totalTracks ?? list.length;
      return `${toPersianDigits(count)} قطعه منتشرشده`;
    }
    if (target.kind === 'album') {
      return `${normalizePersian(target.artistName)} · ${toPersianDigits(list.length)} قطعه`;
    }
    return `${toPersianDigits(list.length)} قطعه`;
  }, [artistInfo?.totalTracks, list.length, target]);

  const coverUri = useMemo(() => {
    if (target?.kind === 'artist' && artistInfo?.avatarUrl) {
      return absoluteUrl(artistInfo.avatarUrl);
    }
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

  return (
    <Modal visible={Boolean(target)} animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <LinearGradient colors={[theme.accentSoft, theme.bg, theme.bg]} style={styles.root}>
        {/* Top Header */}
        <View style={styles.topBar}>
          <Pressable
            onPress={onClose}
            hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            style={styles.closeBtn}
            accessibilityLabel="بستن"
          >
            <Ionicons name="chevron-down" size={22} color={theme.fg} />
          </Pressable>
          <Text style={styles.topKind}>
            {target?.kind === 'artist' ? 'هنرمند' : target?.kind === 'album' ? 'آلبوم' : 'پلی‌لیست'}
          </Text>
          <View style={{ width: 38 }} />
        </View>

        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          <View style={styles.hero}>
            <CoverArt
              uri={coverUri}
              size={180}
              radius={target?.kind === 'artist' ? 90 : 18}
            />
            <View style={styles.titleRow}>
              <Text style={styles.title}>{headerTitle}</Text>
              {artistInfo?.verified && (
                <Ionicons name="checkmark-circle" size={20} color={theme.accent} />
              )}
              {target?.kind === 'playlist' && token && (
                <Pressable
                  onPress={() => {
                    void fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(target.playlistId)}/invite`), {
                      method: 'POST',
                      headers: { authorization: `Bearer ${token}` },
                    })
                      .then((r) => (r.ok ? r.json() : null))
                      .then((d: { code?: string; joinCode?: string } | null) => {
                        const c = d?.code ?? d?.joinCode ?? null;
                        if (c) setInviteCode(c);
                      })
                      .catch(() => {});
                  }}
                  style={styles.ghostBtn}
                >
                  <Ionicons name="people-outline" size={18} color={theme.accent} />
                  <Text style={[styles.ghostText, { color: theme.accent }]}>
                    {inviteCode ? `کد: ${inviteCode}` : 'کد دعوت'}
                  </Text>
                </Pressable>
              )}
            </View>
            <Text style={styles.sub}>{headerSubtitle}</Text>
            {artistInfo?.bio ? (
              <Text style={styles.bio} numberOfLines={3}>
                {normalizePersian(artistInfo.bio)}
              </Text>
            ) : null}

            {/* Primary Actions */}
            <View style={styles.ctaRow}>
              <Pressable
                onPress={() => {
                  if (list.length > 0) {
                    onPlayTrack(list[0]!, list);
                    onClose();
                  }
                }}
                style={styles.playAllBtn}
              >
                <Ionicons name="play" size={18} color={theme.onAccent} />
                <Text style={styles.playAllText}>پخش همه</Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  if (list.length > 0) {
                    onPlayShuffle(list);
                    onClose();
                  }
                }}
                style={styles.ghostBtn}
              >
                <Ionicons name="shuffle" size={18} color={theme.fg} />
                <Text style={styles.ghostText}>تصادفی</Text>
              </Pressable>

              {target?.kind === 'artist' && artistInfo?.id && token && (
                <Pressable
                  onPress={() => void toggleFollow()}
                  style={[styles.ghostBtn, following && { borderColor: theme.accent, backgroundColor: theme.accentSoft }]}
                >
                  <Ionicons
                    name={following ? 'person-remove-outline' : 'person-add-outline'}
                    size={17}
                    color={following ? theme.accent : theme.fg}
                  />
                  <Text style={[styles.ghostText, following && { color: theme.accent }]}>
                    {following ? 'دنبال‌شده' : 'دنبال کردن'}
                  </Text>
                </Pressable>
              )}

              {target?.kind === 'artist' && list.length > 0 && (
                <Pressable onPress={() => void startArtistRadio()} style={styles.ghostBtn}>
                  {radioBusy ? (
                    <ActivityIndicator size="small" color={theme.accent} />
                  ) : (
                    <>
                      <Ionicons name="radio-outline" size={18} color={theme.accent} />
                      <Text style={[styles.ghostText, { color: theme.accent }]}>رادیو</Text>
                    </>
                  )}
                </Pressable>
              )}

              {list.length > 1 && (
                <Pressable
                  onPress={() => {
                    const shuffled = [...list].sort(() => Math.random() - 0.5);
                    if (shuffled[0]) onPlayTrack(shuffled[0], shuffled);
                  }}
                  style={styles.ghostBtn}
                >
                  <Ionicons name="shuffle-outline" size={18} color={theme.accent} />
                  <Text style={[styles.ghostText, { color: theme.accent }]}>پخش تصادفی</Text>
                </Pressable>
              )}

              {list.length > 0 && (
                <Pressable
                  disabled={dlProgress !== null}
                  onPress={() => {
                    void (async () => {
                      const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
                      for (let i = 0; i < list.length; i += 1) {
                        setDlProgress(`${toPersianDigits(i + 1)}/${toPersianDigits(list.length)}`);
                        await downloadTrackDirect(list[i]!, headers).catch(() => {});
                      }
                      setDlProgress(null);
                    })();
                  }}
                  style={styles.ghostBtn}
                >
                  <Ionicons name="cloud-download-outline" size={18} color={theme.accent} />
                  <Text style={[styles.ghostText, { color: theme.accent }]}>
                    {dlProgress ? `دانلود ${dlProgress}` : 'دانلود آفلاین'}
                  </Text>
                </Pressable>
              )}
              {target?.kind === 'playlist' && token && (
                <Pressable
                  onPress={() => {
                    void fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(target.playlistId)}/invite`), {
                      method: 'POST',
                      headers: { authorization: `Bearer ${token}` },
                    })
                      .then((r) => (r.ok ? r.json() : null))
                      .then((d: { code?: string; joinCode?: string } | null) => {
                        const c = d?.code ?? d?.joinCode ?? null;
                        if (c) setInviteCode(c);
                      })
                      .catch(() => {});
                  }}
                  style={styles.ghostBtn}
                >
                  <Ionicons name="people-outline" size={18} color={theme.accent} />
                  <Text style={[styles.ghostText, { color: theme.accent }]}>
                    {inviteCode ? `کد: ${inviteCode}` : 'کد دعوت'}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>

          {loading ? (
            <ActivityIndicator size="small" color={theme.accent} style={{ marginVertical: 20 }} />
          ) : list.length === 0 ? (
            <Text style={styles.empty}>قطعه‌ای یافت نشد</Text>
          ) : (
            <View style={styles.trackList}>
              {list.map((item, idx) => {
                const active = item.id === currentTrackId;
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => onPlayTrack(item, list)}
                    style={[styles.row, active && styles.rowActive]}
                  >
                    <Text style={styles.index}>{toPersianDigits(idx + 1)}</Text>
                    <CoverArt uri={absoluteUrl(item.coverUrl)} size={46} radius={8} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text numberOfLines={1} style={[styles.rowTitle, active && { color: theme.accent }]}>
                        {normalizePersian(item.title)}
                      </Text>
                      <Text numberOfLines={1} style={styles.rowSub}>
                        {normalizePersian(item.artistName)}
                      </Text>
                      {target?.kind === 'playlist' && token && (
                <Pressable
                  onPress={() => {
                    void fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(target.playlistId)}/invite`), {
                      method: 'POST',
                      headers: { authorization: `Bearer ${token}` },
                    })
                      .then((r) => (r.ok ? r.json() : null))
                      .then((d: { code?: string; joinCode?: string } | null) => {
                        const c = d?.code ?? d?.joinCode ?? null;
                        if (c) setInviteCode(c);
                      })
                      .catch(() => {});
                  }}
                  style={styles.ghostBtn}
                >
                  <Ionicons name="people-outline" size={18} color={theme.accent} />
                  <Text style={[styles.ghostText, { color: theme.accent }]}>
                    {inviteCode ? `کد: ${inviteCode}` : 'کد دعوت'}
                  </Text>
                </Pressable>
              )}
            </View>
                    <Ionicons
                      name={active ? 'volume-high' : 'play-circle-outline'}
                      size={22}
                      color={active ? theme.accent : theme.muted}
                    />
                  </Pressable>
                );
              })}
              {target?.kind === 'playlist' && token && (
                <Pressable
                  onPress={() => {
                    void fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(target.playlistId)}/invite`), {
                      method: 'POST',
                      headers: { authorization: `Bearer ${token}` },
                    })
                      .then((r) => (r.ok ? r.json() : null))
                      .then((d: { code?: string; joinCode?: string } | null) => {
                        const c = d?.code ?? d?.joinCode ?? null;
                        if (c) setInviteCode(c);
                      })
                      .catch(() => {});
                  }}
                  style={styles.ghostBtn}
                >
                  <Ionicons name="people-outline" size={18} color={theme.accent} />
                  <Text style={[styles.ghostText, { color: theme.accent }]}>
                    {inviteCode ? `کد: ${inviteCode}` : 'کد دعوت'}
                  </Text>
                </Pressable>
              )}
            </View>
          )}

          {/* Similar Artists */}
          {similarArtists.length > 0 && (
            <View style={styles.similarSection}>
              <Text style={styles.sectionTitle}>هنرمندان مشابه</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12 }}>
                {similarArtists.map((sim) => (
                  <Pressable
                    key={sim.id}
                    onPress={() => onOpenTarget({ kind: 'artist', artistName: sim.name, artistId: sim.id })}
                    style={styles.similarCard}
                  >
                    <CoverArt uri={sim.avatarUrl ? absoluteUrl(sim.avatarUrl) : undefined} size={78} radius={39} />
                    <Text numberOfLines={1} style={styles.similarName}>{normalizePersian(sim.name)}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              {target?.kind === 'playlist' && token && (
                <Pressable
                  onPress={() => {
                    void fetch(apiUrl(`/api/v1/playlists/${encodeURIComponent(target.playlistId)}/invite`), {
                      method: 'POST',
                      headers: { authorization: `Bearer ${token}` },
                    })
                      .then((r) => (r.ok ? r.json() : null))
                      .then((d: { code?: string; joinCode?: string } | null) => {
                        const c = d?.code ?? d?.joinCode ?? null;
                        if (c) setInviteCode(c);
                      })
                      .catch(() => {});
                  }}
                  style={styles.ghostBtn}
                >
                  <Ionicons name="people-outline" size={18} color={theme.accent} />
                  <Text style={[styles.ghostText, { color: theme.accent }]}>
                    {inviteCode ? `کد: ${inviteCode}` : 'کد دعوت'}
                  </Text>
                </Pressable>
              )}
            </View>
          )}
        </ScrollView>
      </LinearGradient>
    </Modal>
  );
}

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse', alignStart: 'left' | 'right') => StyleSheet.create({
  root: { flex: 1, paddingTop: 42 },
  topBar: {
    flexDirection: rowDir,
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    marginBottom: 8,
  },
  closeBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: theme.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topKind: { color: theme.muted, fontSize: 13, fontWeight: '700' },
  scrollContent: { paddingHorizontal: 16, paddingBottom: 40, gap: 18 },
  hero: { alignItems: 'center', gap: 10, paddingTop: 6 },
  titleRow: { flexDirection: rowDir, alignItems: 'center', gap: 6, marginTop: 4 },
  title: { color: theme.fg, fontSize: 22, fontWeight: '800', textAlign: 'center' },
  sub: { color: theme.muted, fontSize: 13 },
  bio: { color: theme.muted, fontSize: 12, textAlign: 'center', lineHeight: 19, paddingHorizontal: 12 },
  ctaRow: {
    flexDirection: rowDir,
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 10,
    marginTop: 6,
  },
  playAllBtn: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 6,
    backgroundColor: theme.accent,
    paddingHorizontal: 20,
    paddingVertical: 11,
    borderRadius: 999,
  },
  playAllText: { color: theme.onAccent, fontSize: 14, fontWeight: '800' },
  ghostBtn: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 6,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 999,
  },
  ghostText: { color: theme.fg, fontSize: 13, fontWeight: '700' },
  trackList: { gap: 8 },
  row: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 12,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
  },
  rowActive: { borderColor: theme.accent, backgroundColor: theme.surfaceElevated },
  index: { color: theme.muted, width: 22, textAlign: 'center', fontSize: 12, fontWeight: '700' },
  rowTitle: { color: theme.fg, fontSize: 14, fontWeight: '700', textAlign: alignStart },
  rowSub: { color: theme.muted, fontSize: 12, textAlign: alignStart, marginTop: 2 },
  empty: { color: theme.muted, textAlign: 'center', paddingVertical: 24 },
  similarSection: { gap: 10, marginTop: 8 },
  sectionTitle: { color: theme.fg, fontSize: 16, fontWeight: '800', textAlign: alignStart },
  similarCard: { width: 88, alignItems: 'center', gap: 6 },
  similarName: { color: theme.fg, fontSize: 12, fontWeight: '600', textAlign: 'center' },
});
