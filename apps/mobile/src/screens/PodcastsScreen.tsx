/**
 * Podcasts screen — browse shows and episodes from /api/v1/podcasts.
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Dimensions,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as FileSystem from 'expo-file-system';
import type { Track } from '@jamiomusic/core';
import { absoluteUrl, apiUrl } from '../config';
import { CoverArt } from '../CoverArt';
import { useAppLang } from '../i18n';
import { getAllPodcastResumeMs } from '../podcast-resume';
import { useAppTheme, type Theme } from '../theme';

/**
 * The API (`apps/api/src/podcasts.ts`) speaks `episodeCount` / `streamUrl` /
 * `duration` and wraps the show list in `{ shows }`. This screen used to read
 * `_count.episodes` / `audioUrl` / `durationSeconds` and `{ podcasts }` — every
 * one of those misses, so the tab rendered as an empty list. Both spellings are
 * accepted here so the screen keeps working if the API grows the aliases.
 */
interface PodcastShow {
  id: string;
  title: string;
  author?: string | null;
  description?: string | null;
  coverUrl?: string | null;
  episodeCount?: number;
  _count?: { episodes?: number };
}

interface PodcastEpisode {
  id: string;
  title: string;
  /** Relative proxy path handed out by the API; null when the episode failed its probe. */
  streamPath?: string | null;
  playable?: boolean;
  duration?: number | null;
  durationSeconds?: number | null;
  publishedAt?: string | null;
}

export function PodcastsScreen({
  currentTrackId,
  onPlayEpisode,
}: {
  currentTrackId?: string;
  onPlayEpisode: (track: Track, list: Track[]) => void;
}) {
  const { lang, isRTL, rowDir, alignStart, m, num, text } = useAppLang();
  // 47% of the content width, measured: a fixed 140 overflowed on wide phones and
  // left a ragged right-hand column on narrow ones.
  const showTile = Math.floor(((Dimensions.get('window').width - 32) * 0.47) / 1) - 16;
  const { theme } = useAppTheme();
  const styles = useMemo(() => createStyles(theme, rowDir), [theme, rowDir]);
  const [shows, setShows] = useState<PodcastShow[]>([]);
  const [selectedShow, setSelectedShow] = useState<PodcastShow | null>(null);
  const [episodes, setEpisodes] = useState<PodcastEpisode[]>([]);
  const [resumeMap, setResumeMap] = useState<Record<string, number>>({});
  const [bookmarks, setBookmarks] = useState<Array<{ id: string; title: string; atMs: number }>>([]);
  const [loading, setLoading] = useState(true);

  const BOOKMARKS_FILE = `${FileSystem.documentDirectory ?? FileSystem.cacheDirectory ?? ''}podcast_bookmarks.json`;

  useEffect(() => {
    void FileSystem.getInfoAsync(BOOKMARKS_FILE)
      .then((info) => (info.exists ? FileSystem.readAsStringAsync(BOOKMARKS_FILE) : '[]'))
      .then((raw) => {
        const parsed = JSON.parse(raw) as Array<{ id: string; title: string; atMs: number }>;
        if (Array.isArray(parsed)) setBookmarks(parsed);
      })
      .catch(() => {});
  }, [BOOKMARKS_FILE]);

  function toggleBookmark(ep: PodcastEpisode) {
    const id = `pod-${ep.id}`;
    const atMs = resumeMap[id] ?? 0;
    const exists = bookmarks.some((b) => b.id === id);
    const next = exists
      ? bookmarks.filter((b) => b.id !== id)
      : [{ id, title: ep.title, atMs }, ...bookmarks].slice(0, 30);
    setBookmarks(next);
    void FileSystem.writeAsStringAsync(BOOKMARKS_FILE, JSON.stringify(next)).catch(() => {});
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    void fetch(apiUrl('/api/v1/podcasts'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { shows?: PodcastShow[]; podcasts?: PodcastShow[] } | PodcastShow[] | null) => {
        if (!active || !d) return;
        // `{ shows }` is what the server sends; `{ podcasts }` and a bare array
        // are kept for older payloads.
        const list = Array.isArray(d) ? d : (d.shows ?? d.podcasts ?? []);
        setShows(list);
      })
      .catch(() => {})
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  async function openShow(show: PodcastShow) {
    setSelectedShow(show);
    setLoading(true);
    try {
      const [res, saved] = await Promise.all([
        fetch(apiUrl(`/api/v1/podcasts/${encodeURIComponent(show.id)}`)),
        getAllPodcastResumeMs(),
      ]);
      setResumeMap(saved);
      if (res.ok) {
        const d = (await res.json()) as { podcast?: { episodes?: PodcastEpisode[] }; episodes?: PodcastEpisode[] };
        setEpisodes(d.podcast?.episodes ?? d.episodes ?? []);
      }
    } catch { /* ignore */ } finally {
      setLoading(false);
    }
  }

  /** The API sends `duration` (seconds); `durationSeconds` was the old field name. */
  function episodeSeconds(ep: PodcastEpisode): number {
    return ep.duration ?? ep.durationSeconds ?? 0;
  }

  function toTrack(ep: PodcastEpisode, show: PodcastShow): Track {
    return {
      id: `pod-${ep.id}`,
      slug: `pod-${ep.id}`,
      title: ep.title,
      artistName: show.author || show.title,
      albumTitle: show.title,
      coverUrl: show.coverUrl ?? '',
      // Play through this server, never straight at the source host: the file
      // lives on Radio Javan's media domain, which a listener's network may not
      // reach at all (the same reason their artwork would not load). The API
      // proxies the bytes and forwards Range, so seeking still works.
      // The API hands out the proxy path; the app never sees the upstream host.
      streamUrl: ep.streamPath
        ? absoluteUrl(ep.streamPath)
        : ep.playable === false
          ? ''
          : absoluteUrl(`/api/v1/podcasts/${encodeURIComponent(show.id)}/episodes/${encodeURIComponent(ep.id)}/stream`),
      duration: ep.duration ?? ep.durationSeconds ?? 0,
      qualityBitrate: 128,
      source: 'LOCAL',
      hasMeasuredStream: false,
    };
  }

  const playableEpisodes = selectedShow
    ? episodes.map((ep) => toTrack(ep, selectedShow))
    : [];

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <View style={[styles.headerRow, { flexDirection: rowDir }]}>
        {selectedShow ? (
          <Pressable onPress={() => { setSelectedShow(null); setEpisodes([]); }} style={[styles.backBtn, { flexDirection: rowDir }]}>
            <Ionicons name={isRTL ? 'arrow-forward' : 'arrow-back'} size={18} color={theme.fg} />
            <Text style={styles.backText}>{m.allPodcasts}</Text>
          </Pressable>
        ) : (
          <Text style={[styles.heading, { textAlign: alignStart }]}>{m.podcastsHeading}</Text>
        )}
      </View>

      {loading && <ActivityIndicator size="small" color={theme.accent} style={{ marginVertical: 16 }} />}

      {selectedShow ? (
        <View style={{ gap: 12 }}>
          <View style={[styles.showHero, { flexDirection: rowDir }]}>
            <CoverArt uri={selectedShow.coverUrl ? absoluteUrl(selectedShow.coverUrl) : undefined} size={90} radius={14} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.showTitle, { textAlign: alignStart }]}>{text(selectedShow.title)}</Text>
              {selectedShow.author ? (
                <Text style={[styles.showAuthor, { textAlign: alignStart }]}>{text(selectedShow.author)}</Text>
              ) : null}
              <Text style={[styles.showMeta, { textAlign: alignStart }]}>{num(episodes.length)} {m.episodesUnit}</Text>
            </View>
          </View>

          {episodes.map((ep, idx) => {
            const trk = playableEpisodes[idx]!;
            const isCurrent = currentTrackId === trk.id;
            return (
              <Pressable
                key={ep.id}
                onPress={() => onPlayEpisode(trk, playableEpisodes)}
                style={[styles.epRow, { flexDirection: rowDir }, isCurrent && styles.epRowActive]}
              >
                <Ionicons
                  name={isCurrent ? 'pause-circle' : 'play-circle'}
                  size={28}
                  color={isCurrent ? theme.accent : theme.fg}
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={2} style={[styles.epTitle, { textAlign: alignStart }, isCurrent && { color: theme.accent }]}>
                    {text(ep.title)}
                  </Text>
                  {(episodeSeconds(ep) > 0 || resumeMap[`pod-${ep.id}`]) ? (
                    <Text style={[styles.epMeta, { textAlign: alignStart }]}>
                      {episodeSeconds(ep) > 0 ? `${num(Math.max(1, Math.round(episodeSeconds(ep) / 60)))} ${m.minutesUnit}` : ''}
                      {resumeMap[`pod-${ep.id}`]
                        ? ` · ${lang === 'fa' ? 'ادامه از دقیقه' : 'Resume at'} ${num(Math.floor(resumeMap[`pod-${ep.id}`]! / 60000))}:${num(String(Math.floor((resumeMap[`pod-${ep.id}`]! % 60000) / 1000)).padStart(2, '0'))}`
                        : ''}
                    </Text>
                  ) : null}
                </View>
                <Pressable onPress={() => toggleBookmark(ep)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                  <Ionicons
                    name={bookmarks.some((b) => b.id === `pod-${ep.id}`) ? 'bookmark' : 'bookmark-outline'}
                    size={20}
                    color={bookmarks.some((b) => b.id === `pod-${ep.id}`) ? theme.accent : theme.muted}
                  />
                </Pressable>
              </Pressable>
            );
          })}
        </View>
      ) : shows.length === 0 && !loading ? (
        <View style={styles.emptyBox}>
          <Ionicons name="mic-outline" size={34} color={theme.muted} />
          <Text style={styles.emptyText}>{m.emptyPodcasts}</Text>
        </View>
      ) : (
        <View style={[styles.grid, { flexDirection: rowDir }]}>
          {shows.map((show) => (
            <Pressable key={show.id} onPress={() => void openShow(show)} style={styles.showCard}>
              <CoverArt uri={show.coverUrl ? absoluteUrl(show.coverUrl) : undefined} size={showTile} radius={14} />
              <View style={{ gap: 3, paddingHorizontal: 2 }}>
                <Text numberOfLines={1} style={[styles.cardTitle, { textAlign: alignStart }]}>
                  {text(show.title)}
                </Text>
                <Text numberOfLines={1} style={[styles.cardSub, { textAlign: alignStart }]}>
                  {show.episodeCount ? `${num(show.episodeCount)} ${m.episodesUnit}` : text(show.author || '')}
                </Text>
              </View>
            </Pressable>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

const createStyles = (theme: Theme, rowDir: 'row' | 'row-reverse') => StyleSheet.create({
  scroll: { flex: 1 },
  // The mini player floats above the list; reserve its height so the last
  // row is not hidden underneath it.
  content: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 152, gap: 14 },
  headerRow: { alignItems: 'center' },
  heading: { color: theme.fg, fontSize: 24, fontWeight: '800' },
  backBtn: {
    flexDirection: rowDir,
    alignItems: 'center',
    gap: 6,
    backgroundColor: theme.card,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.border,
  },
  backText: { color: theme.fg, fontSize: 13, fontWeight: '700' },
  grid: {
    flexWrap: 'wrap',
    gap: 12,
  },
  showCard: {
    width: '47%',
    gap: 8,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 14,
    padding: 10,
  },
  cardTitle: { color: theme.fg, fontSize: 13, fontWeight: '700', textAlign: 'center' },
  cardSub: { color: theme.muted, fontSize: 11, textAlign: 'center' },
  showHero: {
    alignItems: 'center',
    gap: 14,
    backgroundColor: theme.card,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.border,
  },
  showTitle: { color: theme.fg, fontSize: 17, fontWeight: '800' },
  showAuthor: { color: theme.accent, fontSize: 13, fontWeight: '600', marginTop: 2 },
  showMeta: { color: theme.muted, fontSize: 12, marginTop: 4 },
  epRow: {
    alignItems: 'center',
    gap: 12,
    backgroundColor: theme.card,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 12,
    padding: 12,
  },
  epRowActive: { borderColor: theme.accent, backgroundColor: theme.surfaceElevated },
  epTitle: { color: theme.fg, fontSize: 14, fontWeight: '700' },
  epMeta: { color: theme.muted, fontSize: 11, marginTop: 3 },
  emptyBox: { alignItems: 'center', paddingVertical: 40, gap: 10 },
  emptyText: { color: theme.muted, fontSize: 13 },
});
